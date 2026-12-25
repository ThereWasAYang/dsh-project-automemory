/** Optimistic Dream snapshot, private per-group archives and targeted recovery. */
import { randomUUID } from 'node:crypto';
import { lstat, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { backupDirectory } from './backup.js';
import { checkLocal } from './decisions.js';
import { restoreAllowed } from './dream-evidence.js';
import { dreamState, fingerprint, formalDigest, GROUP_TTL, opaqueId, recordTransition } from './dream-state.js';
import { checkDirectory, publishText, statIfPresent, syncDirectory } from './filesystem.js';
import { readIdentity } from './identity.js';
import { Edition, formalPath, readLocked, readState } from './library.js';
import { STORED_TYPES } from './paths.js';
import { privateBytes, privateDirectory } from './private.js';
import { decodeRecord, encodeRecord, INDEX, parseLinks, reviseIndex, SLOTS, TEMP_INDEX } from './records.js';
import {
	change, checkMemorySize, commit, digest, guarded, hash, indexText, INTENT, invalid,
	MEMORY_FILE_BYTES, readText, STATE, tryWithProject,
} from './transactions.js';

const MAX_STATE = 4194304;
const MAX_ARCHIVE = 192 * 1024;
const archiveName = id => {
	if (!opaqueId(id)) invalid();
	return id + '.json';
};

async function cleanStore(location, signal) {
	signal?.throwIfAborted();
	const root = location.projectDir;
	if (!root || !location.identity || !location.ownerKey?.startsWith('ws:')) invalid('empty');
	const identity = await readIdentity(root, signal);
	if (identity?.identity !== location.identity || 'ws:' + identity.record.workspaceId !== location.ownerKey) invalid();
	const pending = await guarded(root, INTENT);
	if (pending && await statIfPresent(pending)) invalid('recovery');
}

export async function dreamHeader(location, signal, metadataOnly = false) {
	await cleanStore(location, signal);
	const raw = await readText(location.projectDir, STATE, MAX_STATE);
	if (!raw) invalid('empty');
	const state = readState(raw);
	dreamState(state);
	if (state.migration?.rolledBack || state.pending.length > SLOTS) invalid('unavailable');
	if (!metadataOnly) {
		const index = await indexText(location.projectDir, INDEX);
		if (!index || !parseLinks(index).length) invalid('empty');
	}
	return state;
}

async function inventory(root, signal) {
	const paths = [];
	for (const type of STORED_TYPES) {
		signal.throwIfAborted();
		const dir = await guarded(root, 'memory/' + type);
		if (!dir || !await checkDirectory(dir)) continue;
		for (const entry of await readdir(dir, { withFileTypes: true })) {
			if (entry.name.startsWith('.') || !/\.md$/iu.test(entry.name)) continue;
			if (!entry.isFile() || paths.length > 8192) invalid('record-invalid');
			paths.push(type + '/' + entry.name);
		}
	}
	return paths.sort();
}

const stamp = stat => [stat.dev, stat.ino, stat.size, stat.ctimeNs].join('/');
async function stamps(root, paths, signal) {
	const values = [];
	for (let start = 0; start < paths.length; start += 24) {
		signal.throwIfAborted();
		values.push(...await Promise.all(paths.slice(start, start + 24).map(async path => {
			const file = await guarded(root, 'memory/' + path);
			const info = file && await lstat(file, { bigint: true });
			if (!info?.isFile() || info.nlink !== 1n || info.size > MEMORY_FILE_BYTES) invalid();
			return stamp(info);
		})));
	}
	return digest(values);
}

export async function dreamSnapshot(location, signal) {
	const root = location.projectDir;
	await dreamHeader(location, signal);
	const files = await inventory(root, signal);
	const before = await stamps(root, files, signal);
	const book = await readLocked(root, {}, signal, { readOnly: true });
	await cleanStore(location, signal);
	if (digest(files) !== digest(await inventory(root, signal)) || before !== await stamps(root, files, signal)) invalid();
	const rows = parseLinks(book.index);
	if (book.issues.length || book.migration?.preview || !book.items.length || book.items.length !== rows.length
		|| rows.some(row => row.duplicate || row.protectedBlock)
		|| digest(rows.map(row => row.path)) !== digest(book.state.order)
		|| digest([...book.state.order].sort()) !== digest(files)) invalid('record-invalid');
	dreamState(book.state);
	await verifyBook(location, book, [], signal);
	book.memoryDigest = formalDigest(book.index, book.items);
	book.signature = digest([book.stateRaw, book.revision, book.pendingRevision, before]);
	return book;
}

export async function verifyBook(location, book, involved, signal) {
	const root = location.projectDir;
	await cleanStore(location, signal);
	const checks = [[STATE, book.stateRaw, MAX_STATE], [INDEX, book.index], [TEMP_INDEX, book.tempIndex],
		...involved.map(item => [formalPath(item), item.raw]), ...book.pending.map(item => ['TEMP_MEMORY/' + item.path, item.raw])];
	await Promise.all(checks.map(async ([path, raw, limit]) => {
		if (await readText(root, path, limit ?? MEMORY_FILE_BYTES) !== raw) invalid();
	}));
	signal.throwIfAborted();
}

async function archiveDir(root, create = false) {
	const base = await backupDirectory(root, create);
	if (!base || (!create && !await checkDirectory(join(base, 'dream')))) invalid('backup-invalid');
	return privateDirectory(base, 'dream');
}

function pack(location, book, selected, plan, runId) {
	const { retire: item, survivor: other, evidence = null } = plan;
	const links = parseLinks(book.index);
	const n = links.findIndex(row => row.path === item.path);
	if (n < 0 || item.raw !== encodeRecord(item)) invalid('protected');
	const { start, end } = links[n];
	const anchor = row => row && !selected.has(row.path);
	const prev = links.slice(0, n).findLast(anchor), next = links.slice(n + 1).find(anchor);
	const stamp = row => row && hash(book.index.slice(row.start, row.end));
	const peer = row => ({ id: hash(row.path), line: stamp(row) });
	const strip = new Set(links.slice(0, n).filter(row => !anchor(row)).map(row => row.path));
	const postPrefix = reviseIndex(book.index.slice(0, start), strip, []);
	return {
		v: 1, owner: digest([location.ownerKey, location.identity]), runId,
		path: item.path, raw: item.raw, retiredHash: item.version, survivorHash: other?.version,
		line: book.index.slice(start, end), rank: n,
		prev: prev && hash(prev.path), next: next && hash(next.path),
		prevLine: stamp(prev), nextLine: stamp(next),
		earlier: links.slice(0, n).filter(row => !anchor(row)).map(peer).reverse(),
		later: links.slice(n + 1).filter(row => !anchor(row)).map(peer),
		prefix: hash(book.index.slice(0, start)), offset: start,
		postPrefix: hash(postPrefix), postOffset: postPrefix.length,
		evidence, evidenceDigest: digest(evidence), ruleVersion: plan.ruleVersion,
	};
}

async function readPack(location, receipt) {
	const dir = await archiveDir(location.projectDir);
	const path = join(dir, archiveName(receipt.archiveId));
	const data = await privateBytes(path, MAX_ARCHIVE);
	if (hash(data) !== receipt.archiveHash) invalid('backup-invalid');
	const pack = JSON.parse(data);
	const item = decodeRecord(pack.path, pack.raw);
	const [row] = parseLinks(pack.line);
	if (pack.v !== 1 || pack.runId !== receipt.runId || pack.owner !== digest([location.ownerKey, location.identity])
		|| item.id !== receipt.retiredId || item.version !== pack.retiredHash || item.raw !== encodeRecord(item)
		|| fingerprint(item) !== receipt.retiredTextHash || row?.path !== item.path || row.text !== item.text
		|| row.start !== 0 || row.end !== pack.line.length || pack.evidenceDigest !== digest(pack.evidence))
		invalid('backup-invalid');
	return { path, pack, item };
}

export function receiptStatus(state, id, at) {
	if (!opaqueId(id)) return 'unavailable';
	const d = dreamState(state), r = d.receipts[id];
	if (!r) return d.outcomes?.[id] ?? 'unavailable';
	if (r.status !== 'active') return r.status;
	if (r.expiresAt <= at || r.publishedAt > at) return 'expired';
	const cutoff = state.closed[r.retiredId];
	if (cutoff?.groupId !== id || cutoff.reason !== 'dream-archived' || cutoff.id !== r.retiredId ||
		cutoff.fingerprint !== r.retiredTextHash || cutoff.at !== r.publishedAt) return 'unavailable';
	return 'active';
}

export async function dreamDetail(location, state, id, at, signal, adopted) {
	if (receiptStatus(state, id, at) !== 'active') invalid();
	const receipt = state.dream.receipts[id];
	const { pack, item } = await readPack(location, receipt);
	let retained;
	if (receipt.survivorId) {
		const source = await indexText(location.projectDir, INDEX);
		const link = parseLinks(source).find(row => row.path.endsWith('/' + receipt.survivorId + '.md'));
		if (link && !link.duplicate && !link.protectedBlock) {
			const raw = await readText(location.projectDir, 'memory/' + link.path, MEMORY_FILE_BYTES);
			if (hash(raw) === pack.survivorHash) {
				const other = decodeRecord(link.path, raw);
				if (other.id === receipt.survivorId && link.text === other.text) retained = other.text;
			}
		}
	}
	signal.throwIfAborted();
	const current = await dreamHeader(location, signal, true);
	if (digest(state) !== digest(current)) invalid();
	const ruleChanged = pack.ruleVersion && adopted && pack.ruleVersion !== adopted;
	return { key: item.key, text: item.text, detail: item.detail, reason: receipt.reasonCode, retained,
		evidence: ruleChanged ? { file: 'AGENTS.md', changed: true } : pack.evidence, expiresAt: receipt.expiresAt, groupId: id };
}

/** Archives are durable and verified before we ask for the short project lock.
 * onPublished is the only hand-off. Never roll back a committed intent. */
export async function publishDream(location, book, plans, { runId, at, signal, verify, prepared, onPublished }) {
	if (!plans.length || plans.length > 3 || !opaqueId(runId)) invalid();
	const root = location.projectDir;
	const edit = new Edition(root, book);
	const d = dreamState(edit.state, true), involved = [], rows = [];
	const selected = new Set(plans.map(p => p.retire.path));
	const dir = await archiveDir(root, true);
	let used = 0;
	for (const name of await readdir(dir)) {
		if (!name.endsWith('.json') || !opaqueId(name.slice(0, -5))) continue;
		used += (await statIfPresent(join(dir, name)))?.size ?? 0;
	}
	for (const [id, r] of Object.entries(d.receipts)) {
		if (!r.cleaned || r.status === 'active') continue;
		// The short history retains the terminal label, never the old
		// authorization, filename, plaintext or a reusable archive reference.
		(d.outcomes ??= {})[id] = r.status;
		delete d.receipts[id];
	}
	if (d.outcomes) d.outcomes = Object.fromEntries(Object.entries(d.outcomes).slice(-384));
	if (Object.keys(d.receipts).length + plans.length > 64) invalid('capacity');
	let published = false;
	try {
		for (const plan of plans) {
			signal.throwIfAborted();
			const { retire: item, survivor } = plan;
			for (const target of [item, survivor].filter(Boolean)) {
				if (involved.some(row => row.id === target.id) || edit.items.get(target.id)?.version !== target.version
					|| d.holds[target.id] === target.version || d.noExport[target.id] === target.version
					|| edit.pending.has(target.id)) invalid('protected');
				involved.push(target);
			}
			const archiveId = randomUUID(), id = randomUUID();
			const body = JSON.stringify(pack(location, book, selected, plan, runId));
			const path = join(dir, archiveName(archiveId));
			used += Buffer.byteLength(body);
			if (used > 16 * 1024 * 1024 || Buffer.byteLength(body) > MAX_ARCHIVE) invalid('capacity');
			const receipt = { archiveId, archiveHash: hash(body), runId, retiredId: item.id,
				retiredTextHash: fingerprint(item), survivorId: survivor?.id, reasonCode: plan.relation,
				publishedAt: at, expiresAt: at + GROUP_TTL, status: 'active' };
			await publishText(path, body, { durable: true, exclusive: true, signal });
			rows.push({ id, path, receipt });
			await readPack(location, receipt);
			d.receipts[id] = receipt;
			edit.archiveForDream(item, id, at);
		}
		await syncDirectory(dir);
		const index = reviseIndex(book.index, selected, []);
		const afterDigest = formalDigest(index, [...edit.items.values()]);
		d.lastPublished = { runId, format: 'formal-v1', afterDigest, afterRevision: book.state.store_revision + 1 };
		recordTransition({ ...edit.state, store_revision: d.lastPublished.afterRevision }, book.index, index, plans.map(p => p.retire));
		dreamState(edit.state);
		const groups = rows.map(({ id, receipt }) => ({ groupId: id, reason: receipt.reasonCode }));
		await prepared?.({ ...d.lastPublished, groups });
		await verify();
		const fresh = await dreamSnapshot(location, signal);
		if (fresh.signature !== book.signature) invalid();
		await verify();
		await tryWithProject(location, signal, async () => {
			// commit checks each before-image prior to staging. Recheck the
			// entire read set at each final rename, including on Windows retries.
			// After the rename commit no longer consults either abort signal.
			const short = AbortSignal.any([signal, AbortSignal.timeout(50)]);
			const check = async () => {
				await Promise.all([verifyBook(location, book, involved, short),
					...rows.map(({ receipt }) => readPack(location, receipt))]);
				await verify(true);
				short.throwIfAborted();
			};
			await edit.save(short, { undo: false, verify: check, dream: true, onPublished() {
				published = true;
				onPublished?.();
			} });
		});
		return { groups, afterDigest };
	} finally {
		if (!published) {
			for (const { receipt, path } of rows) {
				try { await readPack(location, receipt); await unlink(path); } catch { /* Never delete an unverified file. */ }
			}
		}
	}
}

function restoreIndex(book, pack) {
	const index = book.index ?? '', rows = parseLinks(index);
	if (rows.some(r => r.path === pack.path || r.duplicate)) invalid();
	const byPath = new Map(rows.map(row => [hash(row.path), row]));
	function find({ id, line }) {
		const row = byPath.get(id);
		if (row && (!line || hash(index.slice(row.start, row.end)) === line)) return row;
	}
	const before = pack.earlier?.map(find).find(Boolean) ?? find({ id: pack.prev, line: pack.prevLine });
	const after = pack.later?.map(find).find(Boolean) ?? find({ id: pack.next, line: pack.nextLine });
	if (before && after && before.end > after.start) invalid();
	let at = pack.offset;
	if (at > index.length || hash(index.slice(0, at)) !== pack.prefix || before?.end > at || after?.start < at) {
		// A single remaining anchor fixes a safe position. Never guess when
		// both have vanished and the original prefix cannot be verified.
		at = after?.start ?? before?.end;
		if (at === undefined && pack.postOffset <= index.length &&
			hash(index.slice(0, pack.postOffset)) === pack.postPrefix) at = pack.postOffset;
		if (at === undefined) invalid();
	}
	const result = index.slice(0, at) + pack.line + index.slice(at);
	checkMemorySize(INDEX, Buffer.byteLength(result), { writing: true });
	const links = parseLinks(result);
	if (links.length !== rows.length + 1 || !links.some(row => row.path === pack.path && !row.protectedBlock)) invalid();
	return { index: result, order: links.map(row => row.path) };
}

export async function restoreDream(location, book, id, rules, signal, verify, now = Date.now) {
	const root = location.projectDir;
	if (book.issues.length || book.migration?.preview || !rules || receiptStatus(book.state, id, now()) !== 'active') invalid();
	const receipt = book.state.dream.receipts[id];
	const { pack, item } = await readPack(location, receipt).catch(() => invalid('backup-invalid'));
	if (book.items.some(row => row.id === item.id || row.path === item.path ||
		(row.id !== receipt.survivorId && fingerprint(row) === receipt.retiredTextHash))
		|| book.pending.some(row => [item.id, receipt.survivorId].includes(row.target_id)
			|| fingerprint(row) === receipt.retiredTextHash)) invalid('target-conflict');
	const survivor = receipt.survivorId && book.items.find(row => row.id === receipt.survivorId);
	if (receipt.survivorId && survivor?.version !== pack.survivorHash) invalid('survivor-changed');
	if (await readText(root, formalPath(item), MEMORY_FILE_BYTES) !== null) invalid('path-occupied');
	// This is a user-authorized, verified original. A shared keyword alone
	// is not evidence of a rule conflict. Explicit prohibitions still win.
	if (!restoreAllowed(item, rules)) invalid('rule-conflict');
	checkLocal(item, rules, book.items.filter(row => row.id !== receipt.survivorId), true, true);
	const { index, order } = restoreIndex(book, pack);
	const state = structuredClone(book.state);
	state.order = order;
	state.store_revision++;
	state.dream.receipts[id].status = 'restored';
	state.dream.holds[item.id] = item.version;
	state.closed[item.id] = { at: now(), reason: 'undone' };
	recordTransition(state, book.index, index, [], [item]);
	dreamState(state);
	await commit(root, [change(formalPath(item), null, item.raw), change(INDEX, book.index, index),
		change(STATE, book.stateRaw, JSON.stringify(state))], signal, {
		async verify() {
			await verify();
			if (now() >= receipt.expiresAt) invalid();
			await verifyBook(location, book, survivor ? [survivor] : [], signal);
			await readPack(location, receipt);
		},
	});
	return { changed: true };
}

/** Check expiry separately from paid work. An unknown archive is never swept. */
export async function cleanArchives(location, signal, verify, at = Date.now(), revokedOnly = false, mark = () => {}) {
	const state = await dreamHeader(location, signal, true);
	if (!state.dream) return;
	const removable = Object.entries(state.dream.receipts).filter(([, r]) => !r.cleaned &&
		(revokedOnly ? r.status === 'revoked' : r.status !== 'active' || r.expiresAt <= at));
	if (!removable.length) return;
	async function update(entries, action) {
		if (!entries.length) return;
		await verify();
		mark(true);
		await tryWithProject(location, signal, async root => {
			const raw = await readText(root, STATE, MAX_STATE);
			const current = readState(raw);
			const { receipts } = dreamState(current);
			await verify();
			for (const [id, prior] of entries) {
				if (digest(receipts[id]) !== digest(prior)) invalid();
				action(receipts[id]);
			}
			dreamState(current);
			await commit(root, [change(STATE, raw, JSON.stringify(current))], signal, { verify });
		}).finally(() => mark(false));
	}
	// Persist the expiry before touching files. A crash between these two
	// short transactions can leave only a dead receipt, never a live one
	// pointing to a file we have already removed.
	const expiring = removable.filter(([, r]) => r.status === 'active');
	await update(expiring, r => { r.status = 'expired'; });
	for (const [, r] of expiring) r.status = 'expired';
	const cleaned = [];
	for (const entry of removable) {
		const [, receipt] = entry;
		signal.throwIfAborted();
		await verify();
		await cleanStore(location, signal);
		try {
			const { path } = await readPack(location, receipt);
			await verify();
			signal.throwIfAborted();
			await unlink(path);
		} catch (error) {
			signal.throwIfAborted();
			if (error.code !== 'ENOENT') continue;
			const dir = await archiveDir(location.projectDir);
			if (await statIfPresent(join(dir, archiveName(receipt.archiveId)))) continue;
		}
		cleaned.push(entry);
	}
	await update(cleaned, r => { r.cleaned = true; });
}
