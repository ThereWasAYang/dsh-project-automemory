/** Version 7 is imported once. Never use the ten review slots as a legacy
 * overflow store. Unknown sources are backed up verbatim outside memory/. */
import { readdir, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
	checkDirectory,
	MIGRATION_WAIT_MS,
	publishText,
	retryWindows,
	statIfPresent,
	syncDirectory,
	withDirectoryLock,
} from './filesystem.js';
import { archiveMemory, scanMemory, sourceRanges, originalTexts, verifyArchive } from './backup.js';
import { decodeRecord, encodeRecord, INDEX, link, parseLinks, sensitive, TEMP_INDEX } from './records.js';
import { STATE, change, checkMemorySize, commit, digest, guarded, hash, INTENT, invalid, readText } from './transactions.js';
import { matchesMemoryFile, STORED_TYPES } from './paths.js';
import { migrationIssue } from './memory-write.js';
export { planMigration } from './legacy.js';

export function emptyState() {
	return { schema: 8, store_revision: 0, pending_revision: 0, pending: [], closed: {}, order: [], processed: [] };
}

export function migrationSummary(plan) {
	const targets = new Set(plan.imported.map((item) => item.id));
	if (targets.size !== plan.imported.length) invalid('migration-changed');
	const anchors = new Set();
	let merged = 0,
		archived = 0;
	for (const { destination, reason } of plan.mapping) {
		if (destination === 'backup') {
			if (reason === 'merged' || reason === 'imported') invalid('migration-changed');
			archived++;
		} else if (!targets.has(destination)) invalid('migration-changed');
		else if (reason === 'merged') merged++;
		else if (reason === 'imported' && !anchors.has(destination)) anchors.add(destination);
		else invalid('migration-changed');
	}
	if (anchors.size !== targets.size || anchors.size + merged + archived !== plan.mapping.length)
		invalid('migration-changed');
	return {
		id: plan.id,
		count: plan.mapping.length,
		imported: plan.imported.length,
		merged,
		archived,
		indexFile: plan.configured,
		previousLimit: plan.previousLimit,
		preview: true,
	};
}
const backupPath = (id) => '.memory-state/migration/' + id + '.json';

// Keep large private snapshots outside the transaction payload. Never
// remove a file referenced by a committed journal, or an external edit.
async function withSnapshot(root, id, data, stateRaw, operation) {
	const relative = backupPath(id);
	const path = await guarded(root, relative, true);
	await publishText(path, data, { exclusive: true, durable: true });
	try {
		await syncDirectory(dirname(path));
		await syncDirectory(dirname(dirname(path)));
		return await operation();
	} catch (error) {
		try {
			const intent = await guarded(root, INTENT);
			if (
				(!intent || !(await statIfPresent(intent))) &&
				(await readText(root, STATE)) === stateRaw &&
				(await readText(root, relative)) === data
			)
				await retryWindows(() => unlink(path));
		} catch {
			/* Preserve uncertain files and the original failure. */
		}
		throw error;
	}
}

async function categoryFiles(root, signal, trackedTypes = STORED_TYPES) {
	const paths = [];
	for (const prefix of ['memory', 'TEMP_MEMORY']) {
		if (!(await checkDirectory(join(root, prefix)))) continue;
		for (const type of STORED_TYPES) {
			if (!trackedTypes.includes(type)) continue;
			signal?.throwIfAborted();
			const dir = join(root, prefix, type);
			if (!(await checkDirectory(dir))) continue;
			for (const entry of await readdir(dir, { withFileTypes: true })) {
				if (entry.isFile() && !entry.name.startsWith('.') && /\.md$/iu.test(entry.name)) {
					paths.push([prefix, type, entry.name].join('/'));
				}
			}
		}
	}
	return paths.sort();
}

/** Caller holds both the backup and project locks. The final source
 * check runs inside the 0.7 writer lock just before journal publication. */
export async function migrate(root, plan, stateRaw, signal, { zip, snapshot, verifyOwner }) {
	if (!zip || !snapshot) invalid('backup-invalid');
	const memory = join(root, 'memory');
	if (!(await checkDirectory(memory))) invalid('migration-changed');
	return withDirectoryLock(
		memory,
		async () => {
			if ((await readText(root, STATE)) !== stateRaw) invalid('migration-changed');
			await verifyOwner();
			// The legacy writer can change either index or an attachment while
			// the ZIP is written. Check again after taking its directory lock.
			const expected = digest(snapshot);
			const scan = () => scanMemory(root, signal, { remigration: stateRaw !== null });
			if (digest(await scan()) !== expected) invalid('migration-changed');
			const hashes = new Map(snapshot.map((file) => [file.path, file.sha256]));
			for (const [file, raw] of plan.files)
				if (hashes.get('memory/' + file) !== hash(raw)) invalid('migration-changed');
			const state = emptyState();
			const backup = randomUUID();
			const files = new Map(plan.files);
			const edits = plan.imported.map((item) => change('memory/' + item.path, null, encodeRecord(item)));
			for (const item of plan.imported) decodeRecord(item.path, encodeRecord(item));
			const nextIndex = plan.imported.map((item) => link(item) + '\n').join('');
			checkMemorySize(INDEX, Buffer.byteLength(nextIndex), { writing: true });
			if (parseLinks(nextIndex).length !== plan.imported.length) invalid('index-format');
			// Keep custom files and topics intact; they fall outside the v8 allowlist.
			if (plan.index && plan.index !== 'MEMORY.md') {
				// A case alias on APFS must not be removed after replacing the same file.
				const before = await readText(root, INDEX);
				if (before === null) edits.push(change('memory/' + plan.index, files.get(plan.index), null));
			}
			edits.push(change(INDEX, await readText(root, INDEX), nextIndex));
			if (plan.auto) edits.push(change('memory/' + plan.auto, files.get(plan.auto), null));
			const info = {
				...migrationSummary(plan),
				preview: false,
				backup,
				zip,
			};
			state.migration = info;
			state.store_revision++;
			state.order = plan.imported.map((i) => i.path);
			const data = JSON.stringify({
				ranges: sourceRanges(snapshot, plan.files),
				zip,
				indexFile: plan.configured,
				previousLimit: plan.previousLimit,
				mapping: plan.mapping,
				trackedTypes: STORED_TYPES,
				preexisting: await categoryFiles(root, signal),
				created: edits.map((op) => [op.path, hash(op.after)]),
			});
			info.backupHash = hash(data);
			const migration = { initialize: true, zip, backup, backupHash: info.backupHash };
			await withSnapshot(root, backup, data, stateRaw, async () => {
				await commit(root, [...edits, change(STATE, stateRaw, JSON.stringify(state))], signal, {
					migration,
					mismatch: 'migration-changed',
					async verify() {
						await verifyOwner();
						if (hash(await readText(root, backupPath(backup))) !== info.backupHash)
							invalid('backup-invalid');
						await verifyArchive(root, zip, signal);
						if (digest(await scan()) !== expected) invalid('migration-changed');
					},
				});
			});
			return info;
		},
		signal,
		MIGRATION_WAIT_MS
	);
}

async function originalBackup(root, m) {
	if (!/^[a-f0-9-]{36}$/u.test(m.backup)) invalid('rollback-changed');
	try {
		const data = await readText(root, backupPath(m.backup));
		if (!data || hash(data) !== m.backupHash) invalid('rollback-changed');
		const saved = JSON.parse(data);
		if (
			!Array.isArray(saved?.mapping) ||
			(!Array.isArray(saved.ranges) && !Array.isArray(saved.files)) ||
			!Array.isArray(saved.created) ||
			!Array.isArray(saved.preexisting)
		)
			invalid('rollback-changed');
		return saved;
	} catch {
		invalid('rollback-changed');
	}
}

/** Only owner pages request these rows. Never include the source body in
 * the mapping, or send mapped paths to the conversation reminder. */
export async function ownerHistory(root, book, { offset, count }) {
	const saved = await originalBackup(root, book.state.migration);
	const current = new Map(book.items.map((i) => [i.id, i]));
	const start = Math.min(offset, Math.floor(Math.max(0, saved.mapping.length - 1) / count) * count);
	const rows = saved.mapping.slice(start, start + count).map(({ id, file, line, destination, reason, relatedId }) => {
		const organized = book.state.migration.destinations?.[id];
		const item = current.get(organized ?? relatedId ?? destination);
		return {
			file: sensitive(file) ? '…' : file,
			line,
			reason: organized
				? 'organized'
				: (reason ?? (['review', 'backup'].includes(destination) ? 'unclassified' : 'imported')),
			target: item?.path,
			text: item?.text,
		};
	});
	return { rows, offset: start, total: saved.mapping.length };
}

/** Rollback is owner-only and bound to a concrete snapshot. Preserve both
 * generations. Never let an interrupted rollback silently remigrate. */
export async function rollback(root, book, signal, verifyWorkspace) {
	const m = book.state.migration;
	if (!m || m.rolledBack) invalid();
	if (book.issues.includes('queue-invalid')) invalid('rollback-changed');
	return withDirectoryLock(
		join(root, 'memory'),
		async () => {
			// Rollback archives the complete original generation; an oversized
			// index must never be mistaken for a missing file in that archive.
			if (book.indexStamp) book = { ...book, index: await readText(root, INDEX, 16 * 1024 * 1024) };
			const backup = await originalBackup(root, m);
			let originals;
			try {
				// Earlier development builds stored the same legacy text in JSON.
				// Never fall back to that copy after a ZIP integrity failure.
				if (backup.zip && digest(backup.zip) !== digest(m.zip)) invalid('rollback-changed');
				if (backup.ranges) originals = await originalTexts(root, m.zip, backup.ranges, signal);
				else {
					if (m.zip) await verifyArchive(root, m.zip, signal);
					originals = backup.files;
				}
			} catch {
				signal?.throwIfAborted();
				invalid('rollback-changed');
			}
			const changes = new Map();
			const preserved = new Map([
				[STATE, book.stateRaw],
				[TEMP_INDEX, book.tempIndex],
			]);
			for (const item of book.pending) preserved.set('TEMP_MEMORY/' + item.path, item.raw);
			for (const item of book.items) preserved.set('memory/' + item.path, item.raw);
			preserved.set(INDEX, book.index);
			// Include new Markdown even when the index or the record header is
			// damaged. An unverified link or unreadable file stops the rollback.
			// Never remove files that belonged to the owner before migration.
			const preexisting = new Set(backup.preexisting);
			// Earlier snapshots never inventoried experience/. Only explicitly
			// indexed records there (already in preserved) are known to be ours.
			const trackedTypes = backup.trackedTypes ?? ['Character', 'feedback', 'project', 'reference'];
			if (!Array.isArray(trackedTypes)) invalid('rollback-changed');
			for (const path of await categoryFiles(root, signal, trackedTypes)) {
				if (preexisting.has(path) || preserved.has(path)) continue;
				try {
					const raw = await readText(root, path);
					if (raw === null) invalid('rollback-changed');
					preserved.set(path, raw);
				} catch {
					invalid('rollback-changed');
				}
			}
			for (const [path, expected] of backup.created) {
				const actual = await readText(root, path);
				if (hash(actual) !== expected && actual !== null && !preserved.has(path)) {
					if (!/^memory\/(?:Character|project|experience|feedback|reference)\//u.test(path)) invalid('rollback-changed');
					preserved.set(path, actual);
				}
				changes.set(path, change(path, actual, null));
			}
			for (const [file, raw] of originals) {
				let path = 'memory/' + file;
				if (file.toLowerCase() === 'memory.md' && (await readText(root, path)) === book.index) path = INDEX;
				const now = await readText(root, path);
				if (!changes.has(path) && now !== raw) preserved.set(path, now);
				changes.set(path, change(path, now, raw));
			}
			for (const [path, raw] of preserved) {
				if (path !== STATE && !preexisting.has(path) && !changes.has(path))
					changes.set(path, change(path, raw, null));
			}
			// First make the complete current library independently recoverable.
			// Never publish a rollback journal if either archive is unavailable.
			const snapshot = await scanMemory(root, signal, { rollback: true });
			const byPath = new Map(snapshot.map((row) => [row.path, row.sha256]));
			for (const [path, raw] of preserved) {
				let actual = byPath.get(path);
				// Replacing an APFS alias does not necessarily change the spelling
				// returned by readdir. Confirm file identity before using that row.
				if (raw !== null && actual === undefined) {
					const alias = snapshot.find((row) => row.path.toLowerCase() === path.toLowerCase());
					if (alias && (await matchesMemoryFile(root, alias.path, path))) actual = alias.sha256;
				}
				if ((actual ?? null) !== hash(raw)) invalid('rollback-changed');
			}
			let preservedZip;
			try {
				preservedZip = await archiveMemory(root, snapshot, 'MEMORY.md', hash(book.stateRaw), signal, {
					rollback: true,
				});
			} catch (error) {
				signal?.throwIfAborted();
				const issue = migrationIssue(error);
				invalid(issue.startsWith('backup-') ? issue : 'rollback-changed');
			}
			const state = { ...emptyState(), migration: { ...m, rolledBack: true, preservedZip } };
			await commit(root, [...changes.values(), change(STATE, book.stateRaw, JSON.stringify(state))], signal, {
				migration: {
					backup: m.backup, backupHash: m.backupHash, zip: preservedZip, sourceZip: m.zip,
					restoreOriginal: true,
				},
				mismatch: 'rollback-changed',
				async verify() {
					await originalBackup(root, m);
					try {
						if (m.zip) await verifyArchive(root, m.zip, signal);
						await verifyArchive(root, preservedZip, signal);
					} catch {
						signal?.throwIfAborted();
						invalid('rollback-changed');
					}
					if (digest(await scanMemory(root, signal, { rollback: true })) !== digest(snapshot))
						invalid('rollback-changed');
					await verifyWorkspace?.();
				},
			});
		},
		signal,
		MIGRATION_WAIT_MS
	);
}
