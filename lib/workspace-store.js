/** A workspace owns a directory by immutable ID. Only a unique, verified
 * primary path may bridge a pre-ID store into that namespace, exactly once. */
import { join, resolve } from 'node:path';
import {
	checkDirectory, publishNewDirectory, publishText, statIfPresent, syncDirectory, withDirectoryLock,
} from './filesystem.js';
import {
	bindingKey, canonicalProjectPath, directoryLocation, matchesLegacy, mayResolve, projectIdentities, resolveProjectLocation,
} from './paths.js';
import { IDENTITY_BYTES, IDENTITY_FILE, legacyIdentity, pathIdentity, readIdentity, workspaceKey, workspaceSlugs } from './identity.js';
import { localPath, resolveLocal, workspaceSnapshot } from './workspace.js';
import { invalid } from './transactions.js';

// Directory timestamps alone cannot describe in-place identity changes.
let bindingEpoch = 0;

function bound(projects, row, ownerKey) {
	if (bindingKey(row.record, row.slug) !== ownerKey) invalid('migration-owner');
	return { ...directoryLocation(projects, row.slug), ownerKey, identity: row.identity };
}

async function lookup(projects, ownerKey, signal, cache) {
	// A hint is useful only to the read-only badge. Even a cache hit must
	// prove ownership. Never allocate or change a binding using a cached miss.
	let stamp;
	if (cache) {
		const dir = await statIfPresent(projects, { bigint: true });
		if (!dir?.isDirectory()) invalid();
		stamp = [dir.dev, dir.ino, dir.mtimeNs, dir.ctimeNs, bindingEpoch].join('/');
		const hit = cache.get(ownerKey);
		if (hit?.stamp === stamp && performance.now() < hit.until) {
			if (!hit.slug) return {};
			const current = await readIdentity(join(projects, hit.slug), signal);
			if (current && bindingKey(current.record, hit.slug) === ownerKey)
				return { location: bound(projects, { ...current, slug: hit.slug }, ownerKey) };
		}
		cache.delete(ownerKey);
	}
	const rows = await projectIdentities(projects, signal);
	const matches = rows.filter(row => workspaceKey(row.record?.workspaceId) === ownerKey);
	if (matches.length > 1) invalid('migration-owner');
	const location = matches.length ? bound(projects, matches[0], ownerKey) : undefined;
	// An unreadable identity might be the one we need under its old name.
	// It cannot authorize creating another library, nor hide a verified one.
	if (!location && rows.some(row => row.error)) invalid('migration-owner');
	// Another Host may bind a legacy folder without changing its name.
	if (cache && (location || !rows.some(row => legacyIdentity(row.record)))) {
		if (cache.size >= 32) cache.delete(cache.keys().next().value);
		cache.set(ownerKey, { stamp, until: performance.now() + 12000, slug: location?.slug });
	}
	return { location, rows };
}

async function original(rows, workspace, signal, paths) {
	if (!workspace.unique || !rows.some(row => legacyIdentity(row.record))) return;
	const main = await resolveLocal(workspace.main, true);
	if (!main) invalid('migration-owner');
	let found;
	for (const row of rows) {
		signal?.throwIfAborted();
		if (!(await matchesLegacy(row, main, paths))) continue;
		if (found) invalid('migration-owner');
		found = row;
	}
	return found;
}

function metadata(workspace, slug, legacy) {
	const { id: workspaceId, title, main, directories } = workspace;
	const record = {
		version: 2, kind: 'workspace', workspaceId, dirName: slug.normalize('NFC'),
		title: typeof title === 'string' ? title : '', main, directories, legacy,
		createdAt: legacy?.createdAt ?? new Date().toISOString(),
	};
	const raw = JSON.stringify(record, null, 2) + '\n';
	if (Buffer.byteLength(raw) > IDENTITY_BYTES) invalid('migration-owner');
	return raw;
}

function validateClaim(ctx, workspace, { ownerKey, beforeClaim, signal }) {
	return async candidate => {
		signal?.throwIfAborted();
		await beforeClaim?.({ ...candidate, ownerKey });
		const current = workspaceSnapshot(ctx, ownerKey);
		if (current?.main !== workspace.main || current.unique !== workspace.unique) invalid();
		signal?.throwIfAborted();
	};
}

// Called under the registry lock. Do not replay a journal or touch Markdown
// before ownership is known. The current owner may still be using CLI mode.
async function bind(projects, workspace, legacy, validate, { ownerKey, signal }) {
	const candidate = directoryLocation(projects, legacy.slug);
	const raw = metadata(workspace, legacy.slug, legacy.record);
	await validate(candidate);
	await withDirectoryLock(candidate.projectDir, async () => {
		await publishText(candidate.projectFile, raw, {
			durable: true, signal,
			async verify() {
				if (!(await resolveLocal(workspace.main, true)) || !(await matchesLegacy(legacy, workspace.main))) invalid();
				await validate(candidate);
				const prior = await readIdentity(candidate.projectDir, signal);
				if (prior?.identity !== legacy.identity) invalid();
			},
		});
		bindingEpoch++;
		await syncDirectory(candidate.projectDir);
	}, signal);
	return bound(projects, { ...await readIdentity(candidate.projectDir), slug: candidate.slug }, ownerKey);
}

/** Called only outside backup/project locks. */
async function allocate(ctx, projects, snapshot, options) {
	const { ownerKey, signal, create } = options;
	return withDirectoryLock(projects, async () => {
		const { location, rows } = await lookup(projects, ownerKey, signal);
		if (location) return location;
		const workspace = snapshot();
		const legacy = await original(rows, workspace, signal);
		const validate = validateClaim(ctx, workspace, options);
		if (legacy) return bind(projects, workspace, legacy, validate, options);
		if (!create) return { slug: workspaceSlugs(workspace)[0], ownerKey };
		for (const slug of workspaceSlugs(workspace)) {
			const candidate = directoryLocation(projects, slug);
			if (await statIfPresent(candidate.projectDir)) continue;
			const raw = metadata(workspace, slug);
			await validate(candidate);
			await publishNewDirectory(candidate.projectDir, IDENTITY_FILE, raw, {
				signal, verify: () => validate(candidate),
			});
			bindingEpoch++;
			// The volume may return decomposed Unicode. Always pin the same
			// on-disk spelling as subsequent reads, backups and undo records.
			const saved = (await lookup(projects, ownerKey, signal)).location;
			if (saved?.slug.normalize('NFC') !== slug) invalid('migration-owner');
			return saved;
		}
		invalid('migration-owner');
	}, signal);
}

/** verifyOnly is used by every in-lock check. It may verify an existing
 * mapping but can never acquire the registry lock, bind or allocate. */
export async function ownerLocation(ctx, options) {
	const { dshHome, ownerKey, create = false, pollCache, verifyOnly, signal } = options;
	signal?.throwIfAborted();
	if (typeof dshHome !== 'string' || !dshHome.trim()) invalid();
	if (create && (verifyOnly || pollCache)) invalid();
	if (localPath(ownerKey)) {
		const location = await resolveProjectLocation({ ...options, projectRoot: ownerKey, create, preview: true });
		if (!location.projectDir) return { ...location, ownerKey };
		const info = await readIdentity(location.projectDir, signal);
		if (location.projectRoot !== ownerKey || !pathIdentity(info?.record) || !localPath(info.record.path) ||
			(info.record.path !== ownerKey && (!mayResolve(info.record.path, [ownerKey]) ||
				await canonicalProjectPath(info.record.path) !== ownerKey))) invalid();
		return { ...location, ownerKey, identity: info.identity };
	}
	if (!ownerKey?.startsWith('ws:')) invalid();
	const snapshot = () => {
		const value = workspaceSnapshot(ctx, ownerKey);
		if (!value || workspaceKey(value.id) !== ownerKey) invalid('migration-owner');
		return value;
	};
	const home = resolve(dshHome);
	const projects = join(home, 'projects');
	if (await checkDirectory(home, create) && await checkDirectory(projects, create)) {
		const { location, rows } = await lookup(projects, ownerKey, signal, pollCache);
		if (location) return location;
		if (create || (!verifyOnly && !pollCache && await original(rows, snapshot(), signal)))
			return allocate(ctx, projects, snapshot, options);
	}
	// A passive full panel still renders a context estimate. A display-only
	// slug does not grant ownership, claim legacy data or allocate a library.
	if (pollCache || (verifyOnly && !options.preview)) return { ownerKey };
	return { slug: workspaceSlugs(snapshot())[0], ownerKey };
}

/** Bind known old stores even if their sessions are not open. Only visit
 * local volumes already eligible for the normal startup inventory. */
export async function bindLegacyWorkspaces(ctx, home, { current, roots }, inventory, signal) {
	const paths = new Set([...inventory.values()].filter(r => r.legacy && r.verified && !r.unresolvedVolume)
		.map(row => row.projectRoot));
	if (!paths.size) return false;
	const projects = join(resolve(home), 'projects');
	const pending = [...roots].filter(key => key.startsWith('ws:'));
	let changed = false;
	// Share a fresh inventory under the registry lock for a small batch.
	// Yield the lock between batches so that foreground claims get a turn.
	let offset = 0;
	while (offset < pending.length) {
		const end = Math.min(pending.length, offset + 16);
		await withDirectoryLock(projects, async () => {
			const rows = await projectIdentities(projects, signal);
			if (rows.some(row => row.error)) {
				offset = pending.length;
				return;
			}
			const owned = new Set(rows.map(row => workspaceKey(row.record?.workspaceId)));
			const aliases = new Map();
			const until = performance.now() + 450;
			while (offset < end && performance.now() < until) {
				const ownerKey = pending[offset++];
				signal.throwIfAborted();
				if (owned.has(ownerKey)) continue;
				try {
					const workspace = workspaceSnapshot(ctx, ownerKey);
					if (!workspace?.unique || !paths.has(workspace.main) ||
						!mayResolve(workspace.main, current ? [home, current] : [home])) continue;
					const legacy = await original(rows, workspace, signal, aliases);
					if (!legacy || legacy.identity !== inventory.get(legacy.projectDir)?.identity) continue;
					// A foreground writer can hold the project lock. Release
					// the registry promptly and defer that store to first use.
					const wait = Math.max(1, Math.min(250, Math.ceil(until - performance.now())));
					const options = { ownerKey, signal: AbortSignal.any([signal, AbortSignal.timeout(wait)]) };
					await bind(projects, workspace, legacy, validateClaim(ctx, workspace, options), options);
					rows.splice(rows.indexOf(legacy), 1);
					changed = true;
				} catch {
					signal.throwIfAborted();
					// Skip a busy, ambiguous or edited library. A later access can retry.
				}
			}
		}, signal);
	}
	return changed;
}
