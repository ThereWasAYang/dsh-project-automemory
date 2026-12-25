/** Only hashes, cutoffs and bounded receipts belong in schema 8.
 * A damaged optional section disables Dream, never the ordinary reader. */
import { canonical, INDEX, parseLinks, reviseIndex } from './records.js';
import { digest, hash, invalid } from './transactions.js';

export const GROUP_TTL = 30 * 86400000;
export const REASONS = ['duplicate', 'superseded', 'ruleConflict', 'factConflict', 'expired'];
export const opaqueId = value => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(value);
export const fingerprint = item => digest([item.type, canonical(item.text)]);
const safeHash = s => typeof s === 'string' && /^[a-f0-9]{64}$/u.test(s);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const statuses = new Set(['active', 'restored', 'revoked', 'expired']);

export function dreamState(state, create = false) {
	if (!object(state.closed)) invalid('dream-state');
	if (!Object.hasOwn(state, 'dream')) {
		const initial = { v: 1, receipts: {}, holds: {}, noExport: {}, chain: [] };
		if (create) state.dream = initial;
		return initial;
	}
	const d = state.dream;
	if (d?.v !== 1 || !object(d.receipts) || !object(d.holds) || !object(d.noExport) || !Array.isArray(d.chain)
		|| d.disabled || d.chain.length > 64 || Object.keys(d.receipts).length > 128
		|| Buffer.byteLength(JSON.stringify(d.receipts)) > 49152) invalid('dream-state');
	for (const bag of [d.holds, d.noExport]) {
		if (Object.keys(bag).length > 1024 || !Object.values(bag).every(safeHash)) invalid('dream-state');
	}
	if (d.lastPublished && (!opaqueId(d.lastPublished.runId) || d.lastPublished.format !== 'formal-v1'
		|| !safeHash(d.lastPublished.afterDigest) || !Number.isSafeInteger(d.lastPublished.afterRevision))) invalid('dream-state');
	if (d.outcomes !== undefined && (!object(d.outcomes) || Object.keys(d.outcomes).length > 384 ||
		Object.entries(d.outcomes).some(([id, status]) => !opaqueId(id) || status === 'active' || !statuses.has(status))))
		invalid('dream-state');
	for (const op of d.chain) {
		if (!Number.isSafeInteger(op?.revision) || !safeHash(op.from) || !safeHash(op.to)
			|| !Array.isArray(op.retired) || !Array.isArray(op.restored)
			|| ![...op.retired, ...op.restored].every(safeHash)) invalid('dream-state');
	}
	for (const [id, r] of Object.entries(d.receipts)) {
		if (!opaqueId(id) || !opaqueId(r?.runId) || !opaqueId(r.archiveId) || !safeHash(r.archiveHash)
			|| !safeHash(r.retiredTextHash) || !statuses.has(r.status) || !REASONS.includes(r.reasonCode)
			|| !Number.isSafeInteger(r.publishedAt) || r.publishedAt + GROUP_TTL !== r.expiresAt
			|| typeof r.retiredId !== 'string' || (r.survivorId !== undefined && typeof r.survivorId !== 'string')
			|| (r.cleaned !== undefined && (r.cleaned !== true || r.status === 'active'))) invalid('dream-state');
	}
	return d;
}

export function protectVersion(state, item) {
	if (state.dream && !object(state.dream)) return;
	try {
		const d = dreamState(state, true);
		// Refuse an unmarked version before persistence. Do not turn a full
		// protection map into an unreadable Dream namespace.
		if (!Object.hasOwn(d.noExport, item.id) && Object.keys(d.noExport).length >= 1024) invalid('capacity');
		d.noExport[item.id] = item.version;
	} catch (error) {
		if (error.message === 'capacity') throw error;
		if (object(state.dream)) state.dream.disabled = true;
	}
}

export function revokeDream(state, item) {
	if (!item || !state.dream) return;
	let d;
	try { d = dreamState(state); }
	catch { if (object(state.dream)) state.dream.disabled = true; return; }
	const key = fingerprint(item);
	for (const receipt of Object.values(d.receipts)) {
		if (receipt.status === 'active' && (receipt.retiredId === item.id || receipt.survivorId === item.id ||
			receipt.retiredTextHash === key)) receipt.status = 'revoked';
	}
}

// A user deletion is final. Do not drop protections merely because a
// different version is visible (a foreground undo can reinstate that version).
export function forgetProtection(state, item) {
	if (!state.dream || !item) return;
	for (const bag of [state.dream.holds, state.dream.noExport]) if (object(bag)) delete bag[item.id];
}

export function archivedSince(state, note, time) {
	if (!state.dream) return false;
	const key = fingerprint(note);
	return Object.values(state.closed).some(entry => entry?.reason === 'dream-archived'
		&& entry.at >= Date.parse(time) && entry.fingerprint === key
		&& (!note.target_id || entry.id === note.target_id));
}

export function formalDigest(index, items) {
	const files = [[INDEX, index], ...items.map(item => ['memory/' + item.path, item.raw])];
	const rows = files.map(([name, raw]) => [name, Buffer.byteLength(raw), hash(raw)]);
	rows.sort((a, b) => Buffer.compare(Buffer.from(a[0]), Buffer.from(b[0])));
	return digest(['formal-v1', rows]);
}

export function recordTransition(state, before, after, retired, restored = []) {
	const d = dreamState(state, true);
	d.chain.push({ revision: state.store_revision, from: hash(before), to: hash(after),
		retired: retired.map(i => hash(i.path)), restored: restored.map(i => hash(i.path)) });
	d.chain = d.chain.slice(-64);
}

// Accept only an unbroken chain of Dream-only index changes after the exact
// post-image of this journal. External edits or intervening user actions fail.
function intervening(journal, state) {
	if (!journal || state.store_revision < journal.revision) return;
	if (journal.revision === state.store_revision) return [];
	if (!journal.targets || !Array.isArray(journal.paths) || journal.pendingRevision !== state.pending_revision) return;
	const ops = state.dream?.chain;
	if (!Array.isArray(ops)) return;
	const chain = ops.filter(step => step?.revision > journal.revision);
	if (chain.length !== state.store_revision - journal.revision) return;
	let prior = journal.files.find(op => op.path === INDEX)?.afterHash;
	for (const [n, step] of chain.entries()) {
		if (step.revision !== journal.revision + n + 1 || !prior || step.from !== prior || !safeHash(step.to)
			|| !Array.isArray(step.retired) || !Array.isArray(step.restored)
			|| [...step.retired, ...step.restored].some(id => !safeHash(id) || journal.paths.includes(id))) return;
		prior = step.to;
	}
	return chain;
}

export function journalApplies(journal, state) {
	return !!intervening(journal, state);
}

export function undoIndex(journal, book, op) {
	const chain = intervening(journal, book.state);
	if (!chain || (chain.at(-1)?.to ?? op.afterHash) !== hash(book.index)) invalid();
	if (!chain.length) return op.before;
	// A restore may have originated *before* this ordinary journal. Treat it
	// as an independent insertion, never discard it by restoring a snapshot.
	const retired = new Set(), restored = new Set();
	for (const step of chain) {
		for (const id of step.retired) if (!restored.delete(id)) retired.add(id);
		for (const id of step.restored) if (!retired.delete(id)) restored.add(id);
	}
	const paths = parseLinks(op.before ?? '').map(row => row.path).filter(path => retired.has(hash(path)));
	if (paths.length !== retired.size) invalid();
	const original = reviseIndex(op.before, new Set(paths), []);
	if (!restored.size) return original;

	// Strip only the journal's post-image rows from the current index. The
	// old rows and independently restored rows must reduce to the very same
	// byte sequence (including BOM, comments, line endings and blank lines).
	const targeted = new Set(journal.paths);
	const current = reviseIndex(book.index, new Set(parseLinks(book.index)
		.filter(row => targeted.has(hash(row.path))).map(row => row.path)), []);
	const inserts = [];
	function common(index, keys) {
		let offset = 0, result = '';
		for (const row of parseLinks(index)) {
			if (!keys.has(hash(row.path))) continue;
			if (row.protectedBlock || row.duplicate) invalid();
			result += index.slice(offset, row.start);
			inserts.push({ at: result.length, line: index.slice(row.start, row.end), path: row.path });
			offset = row.end;
		}
		return result + index.slice(offset);
	}
	const base = common(original, targeted);
	const old = inserts.length;
	if (base !== common(current, restored) || inserts.length !== old + restored.size) invalid();
	let offset = 0, merged = '';
	for (const { at, line } of inserts.sort((a, b) => a.at - b.at)) {
		merged += base.slice(offset, at) + line;
		offset = at;
	}
	merged += base.slice(offset);
	const links = parseLinks(merged);
	if (links.length !== parseLinks(original).length + restored.size ||
		inserts.some(item => !links.some(row => row.path === item.path && !row.duplicate && !row.protectedBlock))) invalid();
	return merged;
}
