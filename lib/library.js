/** One projection for the reminder, structured tools, and owner panel.
 * All functions ending in Locked run without any model calls. */
import { join } from 'node:path';
import { readdir } from 'node:fs/promises';
import { checkDirectory, statIfPresent } from './filesystem.js';
import { STORED_TYPES } from './paths.js';
import { PanelError } from './memory-write.js';
import { archivedSince, fingerprint, forgetProtection, journalApplies, protectVersion, revokeDream, undoIndex } from './dream-state.js';
import { commitReplacements } from './replacements.js';
import { ownerHistory, emptyState, migrationSummary, planMigration } from './migration.js';
import {
	canonical,
	decodeRecord,
	encodeRecord,
	INDEX,
	link,
	parseLinks,
	reviseIndex,
	TEMP_INDEX,
	TYPES,
	isDailyProposal,
	SLOTS,
} from './records.js';
import {
	change,
	checkMemorySize,
	commit,
	digest,
	guarded,
	hash,
	indexText,
	invalid,
	MEMORY_FILE_BYTES,
	readText,
	STATE,
	withProject,
} from './transactions.js';

export const serialize = (state) => JSON.stringify(state);
export const formalPath = (item) => 'memory/' + item.path;
export const pendingPath = (item) => 'TEMP_MEMORY/' + item.path;
const removalKey = (root, text) => 'removed/' + digest([root, canonical(text)]);
const cache = new Map();
const limits = new Set(['index-limit', 'index-full', 'source-limit']);

// A migration with an unreadable source or oversized output has no
// trustworthy preview. A normal full index remains readable after a failed edit.
export function blockedLibrary(book) {
	if (book.indexStamp) return 'index-limit';
	if (limits.has(book.migration?.issue)) return book.migration.issue;
}

export function emptyBook() {
	return {
		state: emptyState(),
		index: null,
		tempIndex: null,
		stateRaw: null,
		items: [],
		pending: [],
		issues: [],
		revision: digest([0, null, []]),
	};
}

function cached(root, revision) {
	const previous = cache.get(root);
	// A restore or a write from a peer can reuse a filename, size and a
	// coarse filesystem timestamp. Never use a record from another revision.
	if (previous?.revision === revision) return previous.records;
	if (!previous && cache.size >= 6) cache.delete(cache.keys().next().value);
	const records = new Map();
	cache.set(root, { revision, records });
	return records;
}

async function loadRecord(root, path, temporary, records) {
	const full = (temporary ? 'TEMP_MEMORY/' : 'memory/') + path;
	const file = await guarded(root, full);
	const meta = file && (await statIfPresent(file, { bigint: true }));
	if (!meta?.isFile() || meta.nlink !== 1n) invalid('record-invalid');
	checkMemorySize(full, meta.size);
	const signature = [meta.dev, meta.ino, meta.size, meta.mtimeNs, meta.ctimeNs].join('/');
	const previous = records?.get(full);
	if (previous?.signature === signature) return previous.item;
	const raw = await readText(root, full, MEMORY_FILE_BYTES);
	const item = decodeRecord(path, raw, temporary);
	if (records && records.size < 5000) records.set(full, { signature, item });
	return item;
}

async function hydrate(root, rows, temporary, issues, signal, records) {
	const items = [];
	const seen = new Map();
	for (let i = 0; i < rows.length; i += 24) {
		signal?.throwIfAborted();
		const batch = rows.slice(i, i + 24);
		const loaded = await Promise.allSettled(batch.map((row) => loadRecord(root, row.path, temporary, records)));
		for (const [j, { value: item, reason }] of loaded.entries()) {
			if (!item) {
				if (reason?.message === 'source-limit') issues.add('source-limit');
				issues.add(
					temporary ? 'queue-invalid' : reason?.message === 'source-limit' ? 'source-limit' : 'record-invalid'
				);
				continue;
			}
			const row = batch[j];
			const identity = temporary ? item.target_id : item.id;
			if (seen.has(identity)) {
				if (seen.get(identity) !== item.path) issues.add('duplicate-id');
				continue;
			}
			seen.set(identity, item.path);
			if (row.text !== undefined && item.text !== row.text) issues.add('index-mismatch');
			items.push({ ...item, protectedBlock: row.protectedBlock ?? false, line: row.line });
		}
	}
	return items;
}

export function readState(raw) {
	if (raw == null) return emptyState();
	let state;
	try {
		state = JSON.parse(raw);
	} catch {
		invalid('recovery');
	}
	if (
		state?.schema !== 8 ||
		!Number.isSafeInteger(state.store_revision) ||
		!Number.isSafeInteger(state.pending_revision) ||
		!Array.isArray(state.pending) ||
		!Array.isArray(state.order) ||
		!Array.isArray(state.processed) ||
		!state.closed
	)
		invalid('recovery');
	return state;
}

function lines(index) {
	let line = 1,
		offset = 0;
	return parseLinks(index).map((row) => {
		while (offset < row.start) if (index[offset++] === '\n') line++;
		return { ...row, line };
	});
}

export function previewBook(plan, status = {}, book = emptyBook()) {
	book.migration = { ...(plan ? migrationSummary(plan) : { preview: true }), ...status };
	book.items = (plan?.imported ?? []).map((item, i) => {
		const raw = encodeRecord(item);
		return { ...item, raw, version: hash(raw), line: i + 1, protectedBlock: true };
	});
	book.revision = book.migration.id ?? digest(status);
	return book;
}

export async function readLocked(root, config, signal, { owner = false, report, readOnly = false, repair = true } = {}) {
	const book = emptyBook();
	book.stateRaw = await readText(root, STATE, readOnly ? 4194304 : Infinity);
	book.state = readState(book.stateRaw);
	const { state } = book;
	if (!book.stateRaw || state.migration?.rolledBack) {
		if (readOnly) invalid('migration-required');
		let plan, issue;
		try {
			plan = await planMigration(root, config, signal);
			if (!plan && state.migration?.rolledBack) issue = 'migration-index';
		} catch (error) {
			signal?.throwIfAborted();
			if (!state.migration?.rolledBack) throw error;
			// A damaged legacy file must not hide the independent ZIP.
			issue =
				error instanceof PanelError && (error.message.startsWith('migration-') || limits.has(error.message))
					? error.message
					: 'migration-unsafe';
		}
		if (plan || state.migration?.rolledBack) {
			return previewBook(
				plan,
				{
					id: plan && digest([plan.id, hash(book.stateRaw)]),
					rolledBack: !!state.migration?.rolledBack,
					issue,
					zip: state.migration?.zip,
					preservedZip: state.migration?.preservedZip,
					backup: state.migration?.backup,
				},
				book
			);
		}
	}
	const issues = new Set();
	try {
		book.index = await indexText(root, INDEX);
	} catch (error) {
		if (!(error instanceof PanelError) || error.message !== 'index-limit') throw error;
		// An oversized index is not an empty library. Do not use it to
		// retire pending deletions, repair the queue or rewrite any links.
		issues.add('index-limit');
		const meta = await statIfPresent(await guarded(root, INDEX), { bigint: true });
		if (!meta) invalid();
		book.indexStamp = [meta.dev, meta.ino, meta.ctimeNs, meta.size].join('/');
	}
	const rows = lines(book.index);
	book.items = await hydrate(root, rows, false, issues, signal, readOnly ? undefined : cached(root, state.store_revision));
	const indexed = new Set(rows.map((row) => row.path));
	if (!book.indexStamp && state.order.some((path) => !indexed.has(path))) issues.add('index-missing');
	try {
		book.tempIndex = await indexText(root, TEMP_INDEX);
	} catch (error) {
		signal?.throwIfAborted();
		if (error.message === 'source-limit') issues.add('source-limit');
		issues.add('queue-invalid');
	}
	// The durable list of active paths prevents a left-over file from
	// bringing back a rejected or evicted proposal after a crash.
	const active = state.pending.map((path) => ({ path }));
	book.pending = await hydrate(root, active, true, issues, signal);
	if (issues.has('queue-invalid') || book.pending.length !== active.length || book.pending.length > SLOTS)
		issues.add('queue-invalid');
	else if (!book.indexStamp && !issues.has('source-limit')) {
		// A pre-release multi-choice card, a protected target or a deletion
		// that has already happened has no actionable binary decision.
		// Withdraw only these drafts, leaving the formal files untouched.
		const old = [];
		for (const item of book.pending) {
			const target = book.items.find((row) => row.id === item.target_id);
			if (!isDailyProposal(item) || target?.protectedBlock) old.push(item);
			else if (!target && item.op === 'delete') {
				// A broken link or temporarily invalid header can hide a live
				// target. Retire a deletion only if the file is actually gone.
				try {
					const path = await guarded(root, 'memory/' + item.target_path);
					if (!path || !(await statIfPresent(path))) old.push(item);
				} catch {
					// An inaccessible original is not evidence of deletion.
				}
			}
		}
		if (old.length) {
			if (readOnly) invalid('queue-invalid');
			if (repair) {
				const edit = new Edition(root, book);
				for (const item of old) edit.abstain(item, item.source_time);
				await edit.save(signal, { undo: false });
				return readLocked(root, config, signal, { owner, report });
			}
			issues.add('queue-invalid');
		}
		const expected = book.pending.map((x) => link(x) + '\n').join('') || null;
		if (expected !== book.tempIndex) {
			if (readOnly || !repair || !book.stateRaw) issues.add('queue-invalid');
			else {
				await commit(root, [change(TEMP_INDEX, book.tempIndex, expected)], signal);
				book.tempIndex = expected;
			}
		}
	}
	if (state.migration && !state.migration.rolledBack) {
		// Older 0.8 development snapshots may contain an inbox. It is never
		// a pending queue. Read old origins only for an explicit owner report.
		const m = state.migration;
		book.migration = {
			preview: false,
			backup: m.backup,
			zip: m.zip,
			count: m.count,
			imported: m.imported,
			merged: m.merged,
			archived: m.archived ?? m.initialReview ?? Math.max(0, m.count - m.imported - m.merged),
			indexFile: m.indexFile,
			previousLimit: m.previousLimit,
		};
		if (owner && report && !book.indexStamp) {
			try {
				book.migrationRows = await ownerHistory(root, book, report);
			} catch (error) {
				signal?.throwIfAborted();
				if (!(error instanceof PanelError) || error.message !== 'rollback-changed') throw error;
				book.migration.historyUnavailable = true;
			}
		}
	}
	book.issues = [...issues];
	book.revision = digest([state.store_revision, book.indexStamp ?? hash(book.index), book.items.map((i) => [i.id, i.version])]);
	book.pendingRevision = digest([state.pending_revision, book.pending.map((i) => [i.id, i.version])]);
	return book;
}

export async function library(location, config, signal, options) {
	if (!location?.projectDir) return emptyBook();
	if (config.autoDream?.enabled && options?.passive) {
		// Existing upgrades and recovery failures still have a preview. A
		// browser opening the panel must never start a new maintenance write.
		const preview = await config.upgrades?.preview?.(location, signal);
		if (preview) return preview;
		return withProject(location, signal, root => readLocked(root, config, signal, { ...options, repair: false }),
			undefined, { recoverIntent: false });
	}
	const preview = await config.upgrades?.before(location, signal, options);
	if (preview) return preview;
	return withProject(location, signal, (root) => readLocked(root, config, signal, options));
}

/** Owner-requested repair only. Preserve hand-written blocks, the last
 * known order, and copies of the input. Never scan the pending directory. */
export async function rebuildLocked(root, book, config, signal, verify) {
	if (book.indexStamp) invalid('index-limit');
	if (book.migration?.preview || book.issues.includes('duplicate-id')) invalid('protected');
	const rows = parseLinks(book.index);
	const original = book.index ?? '';
	const files = new Map(book.items.map((item) => [item.path, item]));
	const seen = new Set(book.items.map((i) => i.id));
	let skipped = 0;
	if (!(await checkDirectory(join(root, 'memory')))) invalid('record-invalid');
	for (const type of STORED_TYPES) {
		const dir = join(root, 'memory', type);
		if (!(await checkDirectory(dir))) continue;
		for (const entry of await readdir(dir, { withFileTypes: true })) {
			signal?.throwIfAborted();
			const path = type + '/' + entry.name;
			if (!entry.isFile() || !entry.name.endsWith('.md') || entry.name.startsWith('.') || files.has(path))
				continue;
			let item;
			try {
				item = await loadRecord(root, path, false);
			} catch (error) {
				// An unreadable file must not prevent recovery of its siblings.
				// Leave its bytes intact and allow a future scan to recover it.
				if (
					!(error instanceof PanelError) ||
					!['record-invalid', 'source-limit', 'unreadable', 'invalid-path'].includes(error.message)
				)
					throw error;
				skipped++;
				continue;
			}
			if (seen.has(item.id)) invalid('duplicate-id');
			files.set(path, item);
			seen.add(item.id);
		}
	}
	let offset = 0,
		index = '';
	for (const row of rows) {
		const current = files.get(row.path);
		if (current && current.text === row.text) continue;
		if (row.protectedBlock) invalid('protected');
		index += original.slice(offset, row.start);
		if (current) index += link(current) + (original.slice(row.start, row.end).match(/\r?\n$/u)?.[0] ?? '');
		offset = row.end;
	}
	index += original.slice(offset);
	const indexed = new Set(rows.map((i) => i.path));
	const order = new Map(book.state.order.map((p, i) => [p, i]));
	const missing = [...files.values()]
		.filter((i) => !indexed.has(i.path))
		.sort(
			(a, b) =>
				(order.get(a.path) ?? Infinity) - (order.get(b.path) ?? Infinity) ||
				(b.updated_at ?? '').localeCompare(a.updated_at ?? '') ||
				a.id.localeCompare(b.id)
		);
	const newline = index.includes('\r\n') ? '\r\n' : '\n';
	if (missing.length) {
		if (index && !index.endsWith('\n')) index += newline;
		index += missing.map((item) => link(item) + newline).join('');
	}
	checkMemorySize(INDEX, Buffer.byteLength(index), { writing: true });
	const next = [...new Set(parseLinks(index).map((row) => row.path))];
	if (next.length !== files.size) invalid('index-format');
	const state = { ...book.state, order: next, skipped, store_revision: book.state.store_revision + 1 };
	const changes = [change(INDEX, book.index, index), change(STATE, book.stateRaw, serialize(state))];
	if (book.index) {
		const backup = '.memory-state/migration/index-' + hash(book.index) + '.json';
		if ((await readText(root, backup)) === null) changes.unshift(change(backup, null, serialize({ original })));
	}
	await commit(root, changes, signal, { verify });
	cache.delete(root);
}

// Tool reads must see each successful save immediately. For undo, represent a
// refinement as one insertion of the final file, never as an edit of its draft.
function insertionUndo(book, original, item, index, base) {
	const [row, extra] = parseLinks(book.index).filter(r => r.path === original.path);
	const line = row && book.index.slice(row.start, row.end).replace(/\r?\n$/u, '');
	if (!row || extra || row.protectedBlock || line !== link(original)) invalid('protected');
	let before = book.index.slice(0, row.start) + book.index.slice(row.end);
	// Inserting the first link can create the index or terminate its heading.
	// Only undo those changes if the exact pre-insertion bytes still match.
	if (!before && base === null) before = null;
	else if (before.endsWith('\n') && hash(before.replace(/\r?\n$/u, '')) === base)
		before = before.replace(/\r?\n$/u, '');
	return [change(formalPath(item), null, item.raw), change(INDEX, before, index)];
}

/** Describe a complete edit against one verified snapshot. */
export class Edition {
	constructor(root, book) {
		this.root = root;
		this.book = book;
		this.state = structuredClone(book.state);
		this.pending = new Map(book.pending.map((item) => [item.target_id, item]));
		this.items = new Map(book.items.map((item) => [item.id, item]));
		this.insert = new Map();
		this.edited = new Set();
		this.queueChanged = false;
		this.removed = new Set();
		this.changes = new Set();
		this.keys = new Set();
	}
	close(item, reason) {
		if (!item) return;
		this.pending.delete(item.target_id);
		this.queueChanged = true;
		// Remember the source, not the content. A new source can propose the
		// same fact. The project clock protects against delayed older work.
		this.state.closed[item.target_id] = { at: Date.now(), event: item.event_id, reason };
	}
	abstain(item, sourceTime) {
		this.close(item, 'ambiguous');
		// Source time, not completion time: a later correction must still work.
		this.state.closed[item.target_id].at = Date.parse(sourceTime);
	}
	removedSince(note, time) {
		const receipt = this.state.closed[removalKey(this.root, note.text)];
		return (receipt && Date.parse(time) < receipt.at) || archivedSince(this.state, note, time);
	}
	set(item, original, noExport = false) {
		if (original?.protectedBlock) invalid('protected');
		if (original) {
			this.removed.add(original.path);
			revokeDream(this.state, original);
		}
		const raw = encodeRecord(item);
		checkMemorySize(formalPath(item), Buffer.byteLength(raw));
		const next = decodeRecord(item.path, raw);
		if (noExport || (original && this.state.dream?.noExport?.[original.id] === original.version))
			protectVersion(this.state, next);
		this.items.set(item.id, next);
		this.insert.set(item.id, next);
		this.edited.add(item.id);
		this.keys.add(item.key);
		this.changes.add(original ? 'updated' : 'added');
	}
	archiveForDream(item, groupId, at) {
		if (item.protectedBlock || item.confirmed_at || this.pending.has(item.id)
			|| this.items.get(item.id)?.version !== item.version) invalid('protected');
		this.items.delete(item.id);
		this.removed.add(item.path);
		this.edited.add(item.id);
		this.state.closed[item.id] = { at, id: item.id, groupId, reason: 'dream-archived', fingerprint: fingerprint(item) };
	}
	remove(item) {
		revokeDream(this.state, item);
		forgetProtection(this.state, item);
		if (item.protectedBlock) invalid('protected');
		// A review queued before deletion may not have read the old record.
		// A project-local fingerprint and cutoff suffice, never a copy of
		// the deleted body, session metadata or an undo journal.
		this.state.closed[removalKey(this.root, item.text)] = { at: Date.now(), reason: 'deleted' };
		this.items.delete(item.id);
		this.insert.delete(item.id);
		this.edited.add(item.id);
		this.removed.add(item.path);
		this.keys.add(item.key);
		this.changes.add('removed');
	}
	async save(signal, { undo = true, verify, replace, refinement, onPublished, dream = false } = {}) {
		const { book, state, root } = this;
		if (book.indexStamp) invalid('index-limit');
		if (book.migration?.preview) invalid('migration-required');
		const formal = [];
		let undoFiles = formal;
		if (this.edited.size) {
			const index = reviseIndex(book.index, this.removed, [...this.insert.values()].reverse());
			checkMemorySize(INDEX, Buffer.byteLength(index), { writing: true });
			const nextLinks = parseLinks(index);
			for (const item of this.insert.values()) {
				if (!nextLinks.some((row) => row.path === item.path && row.text === item.text)) invalid('index-format');
			}
			const remaining = nextLinks.map((row) => row.path);
			const previous = new Map(book.items.map((item) => [item.id, item]));
			for (const id of this.edited) {
				const old = previous.get(id);
				const updated = this.items.get(id);
				if (updated)
					formal.push(change(formalPath(updated), old?.path === updated.path ? old.raw : null, updated.raw));
				if (old && old.path !== updated?.path && !remaining.includes(old.path))
					formal.push(change(formalPath(old), old.raw, null));
			}
			formal.push(change(INDEX, book.index, index));
			if (refinement) {
				const [item] = this.insert.values();
				undoFiles = insertionUndo(book, previous.get(item.id), item, index, refinement.base);
				this.changes.delete('updated');
				this.changes.add('added');
			}
			state.order = [...new Set(remaining)];
			state.store_revision++;
		}
		const files = [...formal];
		if (this.queueChanged) {
			if (book.issues.includes('queue-invalid')) invalid('queue-invalid');
			const before = new Map(book.pending.map((i) => [i.path, i.raw]));
			const after = [...this.pending.values()].sort(comparePending).reverse();
			for (const extra of after.slice(SLOTS)) this.close(extra, 'evicted');
			const retained = after.slice(0, SLOTS);
			for (const item of retained) {
				files.push(change(pendingPath(item), before.get(item.path), item.raw));
				before.delete(item.path);
			}
			files.push(change(TEMP_INDEX, book.tempIndex, retained.map((i) => link(i) + '\n').join('') || null));
			for (const [path, raw] of before) files.push(change('TEMP_MEMORY/' + path, raw, null));
			state.pending = retained.map((i) => i.path);
			state.binary_queue = true;
			state.pending_revision++;
		}
		if (serialize(state) !== serialize(book.state) || files.length)
			files.push(change(STATE, book.stateRaw, serialize(state)));
		if (files.length) {
			if (!dream) for (const prefix of [
				this.edited.size && 'memory',
				this.pending.size && this.queueChanged && 'TEMP_MEMORY',
			].filter(Boolean)) {
				await checkDirectory(join(root, prefix), true);
				for (const type of TYPES) await checkDirectory(join(root, prefix, type), true);
			}
			if (replace) {
				await commitReplacements(root, book, files, replace, signal, verify);
				this.changes.delete('updated');
				this.changes.add('replaced');
			} else await commit(root, files, signal, { verify, onPublished });
			cache.delete(root);
		}
		const journal =
			undo && !replace && formal.length
				? {
						id: digest([
							root,
							state.store_revision,
							state.pending_revision,
							undoFiles.map((f) => hash(f.after)),
						]),
						memoryDir: join(root, 'memory'),
						revision: state.store_revision,
						pendingRevision: state.pending_revision,
						targets: [...this.edited],
						paths: undoFiles.filter(f => f.path !== INDEX).map(f => hash(f.path.slice(7))),
						files: undoFiles.map((f) => ({ path: f.path, before: f.before, afterHash: hash(f.after) })),
						order: refinement ? book.state.order.filter(path => path !== refinement.path) : book.state.order,
						bytes: undoFiles.reduce((sum, f) => sum + Buffer.byteLength(f.before ?? ''), 0)
							+ [...this.edited].reduce((n, id) => n + Buffer.byteLength(id), 0) + (undoFiles.length - 1) * 64,
					}
				: undefined;
		return {
			changes: [...this.changes],
			keys: [...this.keys],
			keyCount: this.keys.size,
			edited: this.edited,
			journal,
			changed: files.length > 0,
		};
	}
}

export function pendingRank(item) {
	return item.rank ?? [item.source_time, item.session_id ?? '', item.source_seq, item.target_id, item.content_id];
}

export function comparePending(a, b) {
	const left = pendingRank(a),
		right = pendingRank(b);
	for (let i = 0; i < left.length; i++) {
		if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
	}
	return 0;
}

export async function restoreLocked(root, book, journal, signal, verify) {
	if (!journalApplies(journal, book.state) || journal.memoryDir !== join(root, 'memory')) invalid();
	const files = [], state = structuredClone(book.state);
	for (const op of journal.files) {
		const current = await readText(root, op.path, MEMORY_FILE_BYTES);
		if (op.path === INDEX) {
			if (current !== book.index) invalid();
			const index = undoIndex(journal, book, op);
			state.order = state.store_revision === journal.revision ? journal.order : parseLinks(index).map(link => link.path);
			files.push(change(INDEX, current, index));
			continue;
		}
		if (hash(current) !== op.afterHash) invalid();
		if (op.before) {
			const original = decodeRecord(op.path.slice(7), op.before);
			if (state.dream?.noExport?.[original.id]) protectVersion(state, original);
		}
		if (current) {
			const item = book.items.find(item => formalPath(item) === op.path);
			revokeDream(state, item);
			if (item && !op.before && !journal.files.some(row => row.before && row.path.endsWith('/' + item.id + '.md')))
				forgetProtection(state, item);
		}
		files.push(change(op.path, current, op.before));
	}
	state.store_revision++;
	await commit(root, [...files, change(STATE, book.stateRaw, serialize(state))], signal, { verify });
	cache.delete(root);
}
