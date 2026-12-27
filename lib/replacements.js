/** Replacement undo is a short-lived owner capability, separate from the
 * general last-write journal and from durable deletion requests. */
import { randomBytes } from 'node:crypto';
import { readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { backupDirectory } from './backup.js';
import { protectVersion, revokeDream } from './dream-state.js';
import {
	checkDirectory, publishText, readRegularBytes, retryWindows, statIfPresent, syncDirectory,
} from './filesystem.js';
import { decodeRecord, INDEX, link, parseLinks } from './records.js';
import {
	change, checkMemorySize, commit, digest, hash, invalid, MEMORY_FILE_BYTES, STATE,
} from './transactions.js';

const pattern = /^([1-9]\d{0,9})-([a-f0-9]{24})-([a-f0-9]{64})\.md$/u;
async function directory(root, create = false) {
	const base = await backupDirectory(root, create);
	if (!base) return;
	const dir = join(base, 'replacements');
	if (!(await checkDirectory(dir))) {
		if (!create) return;
		await checkDirectory(dir, true);
		await syncDirectory(base);
	}
	return dir;
}

// Generated names and a matching digest are both required. In particular
// cleanup never follows a link, removes a foreign edit or opens a ZIP.
async function backup(entry, remove = false) {
	const dir = await directory(entry.root);
	if (!dir) return;
	const path = join(dir, entry.name);
	const before = await statIfPresent(path, { bigint: true });
	if (!before) return;
	if (!before.isFile() || before.nlink !== 1n || before.size > MEMORY_FILE_BYTES) invalid('backup-invalid');
	const raw = await readRegularBytes(path, MEMORY_FILE_BYTES);
	if (hash(raw) !== entry.version) invalid('backup-invalid');
	if (!remove) return raw.toString();
	const current = await statIfPresent(path, { bigint: true });
	if (current?.ino !== before.ino || current.dev !== before.dev || current.ctimeNs !== before.ctimeNs)
		invalid('backup-invalid');
	await unlink(path);
	await syncDirectory(dir);
}

const discard = entry => retryWindows(() => backup(entry, true));

async function sweep(root) {
	const dir = await directory(root);
	if (!dir) return;
	for (const file of await readdir(dir, { withFileTypes: true })) {
		const match = file.isFile() && pattern.exec(file.name);
		if (!match || Number(match[1]) > 2147483647) continue;
		try {
			process.kill(Number(match[1]), 0);
		} catch (error) {
			// No permission, a reused pid, or any uncertainty means keep it.
			if (error.code === 'ESRCH')
				await discard({ root, name: file.name, version: match[3] }).catch(() => {});
		}
	}
}

/** Called with the project lock. Backups are outside the transaction path
 * allowlist. The transaction can publish only after every original is durable. */
export async function commitReplacements(root, book, files, { updates, source, registry }, signal, verify) {
	const rows = parseLinks(book.index);
	const order = book.items.map(item => [item.id, item.version]);
	const entries = [];
	let prepared = false, published = false;
	try {
		const dir = await directory(root, true);
		for (const { old, next } of updates) {
			signal?.throwIfAborted();
			const [row, duplicate] = rows.filter(r => r.path === old.path);
			if (!row || duplicate || row.protectedBlock || row.text !== old.text) invalid('protected');
			const name = process.pid + '-' + randomBytes(12).toString('hex') + '-' + old.version + '.md';
			const entry = {
				id: randomBytes(32).toString('hex'), root, name, version: old.version,
				protected: book.state.dream?.noExport?.[old.id] === old.version,
				sessionId: source.sessionId, scope: source.scope,
				target: old.id, path: old.path, after: next.version, afterPath: next.path,
				key: next.key, previous: old.text, current: next.text,
				previousKey: old.key !== next.key ? old.key : undefined,
				previousType: old.type !== next.type ? old.type : undefined, type: next.type,
				detailChanged: old.detail !== next.detail,
				line: book.index.slice(row.start, row.end), order,
				tailLength: book.index.length - row.end, tailHash: hash(book.index.slice(row.end)),
			};
			await publishText(join(dir, name), old.raw, { exclusive: true, durable: true, signal });
			entries.push(entry);
		}
		await syncDirectory(dir);
		prepared = true;
		await commit(root, files, signal, {
			onPublished() { published = true; },
			async verify() {
				for (const entry of entries) if ((await backup(entry)) === undefined) invalid('replacement-backup');
				await verify?.();
			},
		});
	} catch (error) {
		if (!published) signal?.throwIfAborted();
		if (!prepared && error.message !== 'protected') invalid('replacement-backup');
		throw error;
	} finally {
		if (published && registry) await registry.register(entries);
		else await Promise.allSettled(entries.map(discard));
	}
}

// Remove only the exact new link. An unchanged suffix preserves even comments,
// blank lines and the last missing newline. If siblings changed, use the next
// surviving original in the old order, leaving later additions at the front.
function restoredIndex(book, entry, current) {
	const rows = parseLinks(book.index);
	const [row, duplicate] = rows.filter(r => r.path === current.path);
	if (!row || duplicate || row.protectedBlock || row.text !== current.text) invalid();
	const line = book.index.slice(row.start, row.end);
	if (line.replace(/\r?\n$/u, '') !== link(current)) invalid();
	const rest = book.index.slice(0, row.start) + book.index.slice(row.end);
	const links = parseLinks(rest);
	if (links.some(i => i.path === entry.path)) invalid();
	let offset = rest.length - entry.tailLength;
	if (offset < 0 || hash(rest.slice(offset)) !== entry.tailHash) {
		const active = new Map(book.items.map(i => [i.id, i]));
		const position = entry.order.findIndex(([id]) => id === entry.target);
		const next = entry.order.slice(position + 1).find(([id, version]) => active.get(id)?.version === version);
		offset = next ? links.find(i => i.path === active.get(next[0]).path)?.start : links.at(-1)?.end ?? rest.length;
		if (offset === undefined) invalid();
	}
	const nl = rest.includes('\r\n') ? '\r\n' : '\n';
	const before = rest.slice(0, offset);
	const after = rest.slice(offset);
	const prefix = before && before !== '\uFEFF' && !before.endsWith('\n') ? nl : '';
	const suffix = after && !entry.line.endsWith('\n') ? nl : '';
	const index = before + prefix + entry.line + suffix + after;
	checkMemorySize(INDEX, Buffer.byteLength(index), { writing: true });
	const result = parseLinks(index);
	const restored = result.find(i => i.path === entry.path);
	if (restored?.text !== entry.previous || restored.protectedBlock ||
		result.length !== rows.length || result.some(i => i.duplicate)) invalid();
	return { index, order: result.map(i => i.path) };
}

async function originals(entry, book) {
	if (book.issues.length || book.migration?.preview) invalid();
	const current = book.items.find(i => i.id === entry.target);
	if (!current || current.protectedBlock || current.version !== entry.after || current.path !== entry.afterPath) invalid();
	const raw = await backup(entry);
	const old = raw && decodeRecord(entry.path, raw);
	if (!old || old.id !== entry.target) invalid('backup-invalid');
	return { current, old };
}

async function restore(entry, book, signal, verify, onPublished) {
	const { current, old } = await originals(entry, book);
	const { index, order } = restoredIndex(book, entry, current);
	const state = structuredClone(book.state);
	revokeDream(state, current);
	if (entry.protected) protectVersion(state, old);
	state.order = order;
	state.store_revision++;
	state.closed[entry.target] = { at: Date.now(), reason: 'undone' };
	const same = entry.path === current.path;
	const changes = [change('memory/' + entry.path, same ? current.raw : null, old.raw)];
	if (!same) changes.push(change('memory/' + current.path, current.raw, null));
	changes.push(change(INDEX, book.index, index), change(STATE, book.stateRaw, JSON.stringify(state)));
	await commit(entry.root, changes, signal, { verify, onPublished });
}

export function createReplacements(notifications) {
	const active = new Map();
	const pending = new Set();
	const swept = new Set();
	let sequence = 0;
	let closed = false;
	function track(work) {
		const done = () => pending.delete(work);
		pending.add(work);
		work.then(done, done);
		return work;
	}
	function expire(match, finishDecision = false) {
		for (const [id, entry] of active) {
			if (!match(entry)) continue;
			active.delete(id);
			if (!closed) notifications?.memory();
			// A click already claimed under the project lock is a decision.
			// A following user turn must not silently override that click.
			if (entry.busy) entry.cancelled = !finishDecision;
			else track(discard(entry));
		}
	}
	function invalidate(root, targets) {
		expire(e => e.root === root && (!targets || targets.has(e.target)));
	}
	const owns = (entry, root, sessionId, ownerKey) =>
		entry && entry.root === root && entry.sessionId === sessionId && entry.scope === digest(ownerKey);
	async function decide(root, sessionId, ownerKey, op, book, signal, verify) {
		const entry = active.get(op.id);
		if (!owns(entry, root, sessionId, ownerKey) || entry.busy) invalid();
		const undo = op.action === 'undo-replacement';
		entry.busy = true;
		let removed = false;
		async function verifyActive() {
			await verify();
			if (closed || entry.cancelled) invalid();
		}
		try {
			await verifyActive();
			if (undo) {
				// Recheck the capability immediately before publication. Recovery
				// owns the undo once its intent has been published.
				await restore(entry, book, signal, verifyActive, () => active.delete(entry.id));
			}
			try {
				await discard(entry);
				removed = true;
			} catch (error) {
				// An external edit no longer belongs to us. Accept the current
				// memory without removing a file we cannot authenticate.
				if (error.message === 'backup-invalid') removed = true;
				else if (!undo) throw error;
			}
			active.delete(entry.id);
			return { changed: undo };
		} finally {
			entry.busy = false;
			if (!removed && !active.has(entry.id)) track(discard(entry));
		}
	}
	return {
		invalidate,
		protectedTargets: root => [...active.values()].filter(entry => entry.root === root).map(entry => entry.target),
		sweep(root) {
			if (!root || closed || swept.has(root)) return;
			swept.add(root);
			track(sweep(root));
		},
		register(entries) {
			if (closed) return Promise.allSettled(entries.map(discard));
			for (const entry of entries) {
				invalidate(entry.root, new Set([entry.target]));
				entry.sequence = ++sequence;
				active.set(entry.id, entry);
			}
		},
		get sequence() { return sequence; },
		nextTurn(sessionId, through = sequence) {
			// Only expire commits already visible at the start of the turn.
			// Never return the cleanup promise to the conversation loop.
			expire(entry => entry.sessionId === sessionId && entry.sequence <= through, true);
		},
		list(root, sessionId, ownerKey) {
			return [...active.values()].filter(e => owns(e, root, sessionId, ownerKey))
				.map(({ id, key, previous, current, previousKey, previousType, type, detailChanged }) =>
					({ id, key, previous, current, previousKey, previousType, type, detailChanged }));
		},
		async details(root, sessionId, ownerKey, id, book, verify) {
			const entry = active.get(id);
			if (!owns(entry, root, sessionId, ownerKey) || !entry.detailChanged) invalid();
			const { old, current } = await originals(entry, book);
			await verify();
			if (!active.has(id)) invalid();
			return { previous: old.detail ?? '', current: current.detail ?? '' };
		},
		decide(...args) {
			return track(decide(...args));
		},
		async close() {
			closed = true;
			expire(() => true);
			// A cancelled decision can schedule one last cleanup in finally.
			while (pending.size) await Promise.allSettled(pending);
		},
	};
}
