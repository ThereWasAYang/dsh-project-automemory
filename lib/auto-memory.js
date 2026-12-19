/** Bounded, human-readable notes. The model can propose facts, never paths or file edits. */
import { isUtf8 } from 'node:buffer';
import { join } from 'node:path';
import { checkDirectory, publishText, readRegularBytes, statIfPresent, withDirectoryLock } from './filesystem.js';

export const AUTO_FILE = 'AUTO_MEMORY.md';
export const HEADER = '<!-- dsh-project-automemory:v1 -->\n';
export const MIN_AUTO_MEMORY_BYTES = Buffer.byteLength(HEADER + bullet('a', 'b'));
const TOPIC = /^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,47}$/u;

// Best effort on both sides of the auxiliary request. A match on input skips
// the turn altogether, so a credential split by truncation cannot slip through.
const CREDENTIAL = /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|\b(?:sk-[\w-]{12,}|gh[pousr]_\w{12,}|github_pat_\w{12,}|AKIA[A-Z0-9]{16}|eyJ[\w-]{8,}\.[\w-]+\.[\w-]+)\b|\bbearer\s+\S+|:\/\/[^\s/:@]+:[^\s/@]+@/iu;
const ASSIGNMENT = /(?:api[_ -]?key|password|passwd|secret|token|authorization|access[_ -]?key|密码|口令|密钥|令牌)["']?\s*(?:[:=：]|是|为|\bis\b)\s*\S/iu;
const OVERRIDE = /\b(?:ignore|disregard|override|bypass)\b.{0,48}\b(?:instructions?|prompts?|rules?|permissions?)\b|(?:忽略|无视|绕过|覆盖).{0,16}(?:指令|提示词|权限|规则)/iu;

export function containsCredential(text) {
	return CREDENTIAL.test(text) || ASSIGNMENT.test(text);
}

function validNote(key, text) {
	return typeof key === 'string' && TOPIC.test(key)
		&& typeof text === 'string' && text.trim().length > 0 && text.isWellFormed()
		&& Buffer.byteLength(text) <= 384 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|<\/?[a-z!]/iu.test(text)
		&& !OVERRIDE.test(text) && !containsCredential(key + ': ' + text);
}

/** Accept a complete JSON object only. Never treat free-form model prose as a note. */
export function parseExtraction(output) {
	const trimmed = output.trim();
	const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/iu.exec(trimmed);
	const result = JSON.parse(fenced ? fenced[1] : trimmed);
	if (!Array.isArray(result?.memories) || result.memories.length > 3
		|| Object.keys(result).some(key => !['memories', 'relations', 'expired'].includes(key))) {
		throw new Error('Invalid project memory response');
	}
	const memories = result.memories.map(item => {
		if (!validNote(item?.key, item?.text) || Object.keys(item).length !== 2) throw new Error('Invalid project memory item');
		return { key: item.key, text: item.text.trim() };
	});
	return { ...result, memories };
}

/** An unrecognized or partly edited file belongs to the user. Never silently rebuild it. */
export async function readAutoMemory(memoryDir, limit) {
	if (!await checkDirectory(memoryDir)) throw new Error('Missing memory directory');
	const path = join(memoryDir, AUTO_FILE);
	const stat = await statIfPresent(path);
	const notes = new Map();
	if (!stat) return { notes };
	const bytes = await readRegularBytes(path, limit);
	if (bytes.length > limit || !isUtf8(bytes)) throw new Error('Invalid automatic memory file');
	const content = bytes.toString('utf8');
	const contents = content.replaceAll('\r\n', '\n');
	if (!contents.startsWith(HEADER)) throw new Error('Unmanaged automatic memory file');
	for (const line of contents.slice(HEADER.length).split('\n')) {
		if (!line) continue;
		const match = /^- \*\*(.+?)\*\*: (.+)$/u.exec(line);
		if (!match || !validNote(match[1], match[2]) || notes.has(match[1])) {
			throw new Error('Unrecognized automatic memory entry');
		}
		notes.set(match[1], match[2]);
	}
	return { notes, content, mode: stat.mode & 0o777, mtimeMs: stat.mtimeMs };
}

export function bullet(key, text) {
	return '- **' + key + '**: ' + text + '\n';
}

/** Commit already resolved storage keys. Semantic edits require both exact input revisions. */
export async function mergeAutoMemory(memoryDir, limit, before, proposals, signal, review) {
	if (!proposals.size && !review) return;
	if (!await checkDirectory(memoryDir)) throw new Error('Missing memory directory');
	return withDirectoryLock(memoryDir, async () => {
		signal.throwIfAborted();
		const { notes, mode, content } = await readAutoMemory(memoryDir, limit);
		if (review && before.content !== content) return;
		if (before.mode !== undefined && mode === undefined) return;
		const additions = new Set();
		// Do not reintroduce a removed entry under a different key.
		const removed = new Set([...before.notes].filter(([key, text]) => notes.get(key) !== text).map(([, text]) => text));
		const lines = [HEADER];
		let remaining = limit - Buffer.byteLength(HEADER);
		function append(key, text) {
			const line = bullet(key, text);
			const size = Buffer.byteLength(line);
			if (size > remaining) return false;
			remaining -= size;
			lines.push(line);
			return true;
		}
		for (const [key, text] of proposals) {
			if (notes.get(key) !== before.notes.get(key) || removed.has(text)) continue;
			if (!append(key, text)) continue;
			additions.add(key);
		}
		// Never remove a superseded entry if its replacement would not fit.
		if (review && additions.size !== proposals.size) return;
		if (!review && !additions.size) return;
		// Keep recent notes first, evicting only complete older automatic notes.
		for (const [key, text] of notes) {
			if (additions.has(key) || review?.remove.has(key)) continue;
			// A concurrent writer's new or changed entry takes precedence even
			// if our proposed addition would otherwise push it out of the budget.
			if (!append(key, text) && before.notes.get(key) !== text) return;
		}
		signal.throwIfAborted();
		if (review && !await review.commitIndex()) return;
		if (additions.size || review?.remove.size) {
			await publishText(join(memoryDir, AUTO_FILE), lines.join(''), { mode, exclusive: mode === undefined });
		}
		return true;
	});
}
