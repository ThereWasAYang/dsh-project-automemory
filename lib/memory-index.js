/** Shared Markdown projection. Only complete note ranges may be removed. */
import { isUtf8 } from 'node:buffer';
import { AUTO_FILE, containsCredential } from './auto-memory.js';
import { checkDirectory, readRegularBytes, statIfPresent } from './filesystem.js';
import { resolveMemoryPath, sha1Hex } from './paths.js';
import { truncateUtf8 } from './render.js';

/** Offsets address the original string, including its exact line endings and BOM. */
export function indexNotes(markdown, file, insertion) {
	const items = [];
	let heading = '';
	let lines = [];
	let start, end, fence, comment, protectedBlock;
	function flush() {
		if (!lines.length) return;
		const body = lines.join(' ').trim();
		lines = [];
		const named = /^\*\*([^*]{1,128})\*\*\s*[:：]\s*(.+)$/u.exec(body);
		const key = named?.[1].trim() || heading || file;
		const text = named?.[2] ?? body;
		if (!text || containsCredential(key + ': ' + text) || containsCredential(heading)) return;
		items.push({ key, text, heading, start, end, protectedBlock });
	}

	const bom = markdown.startsWith('\uFEFF') ? 1 : 0;
	const content = markdown.slice(bom).replace(/^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)(?:\r?\n|$)/u, '');
	let offset = markdown.length - content.length;
	for (const raw of content.match(/[^\r\n]+(?:\r\n?|\n)?|\r\n?|\n/gu) ?? []) {
		const position = offset;
		offset += raw.length;
		const line = raw.trim();
		if (comment) {
			if (line.includes('-->')) comment = false;
			continue;
		}
		if (fence) {
			if (line.startsWith(fence) && [...line].every(c => c === fence[0])) fence = undefined;
			continue;
		}
		const marker = /^(\x60{3,}|~~~+)/u.exec(line);
		if (marker || line.includes('<!--')) {
			flush();
			fence = marker?.[1];
			comment = !marker && !line.includes('-->');
			continue;
		}
		const title = /^#{1,6}\s+(.+)$/u.exec(line);
		const bullet = /^(?:[-*+]|\d+[.)])\s+(.+)$/u.exec(line);
		const separator = !line || /^(?:-{3,}|\*{3,}|_{3,})$/u.test(line);
		const nested = bullet && /^\s/u.test(raw);
		if (nested && lines.length) protectedBlock = true;
		// An explicit line insertion is its own note even without a Markdown bullet.
		const boundary = insertion && (position === insertion.start || position === insertion.start + insertion.length + 1);
		if (title || bullet || separator || boundary) flush();
		if (title) heading = truncateUtf8(title[1], 192);
		else if (!separator) {
			if (!lines.length) {
				start = position;
				protectedBlock = Boolean(nested);
			}
			// Tables, indented code, HTML and block quotes are not safe edit units.
			if (/^(?: {4}|\t)|^\s*(?:[>|<]|\[[^\]]+\]:)|\|.*\|/u.test(raw)) protectedBlock = true;
			lines.push(bullet?.[1] ?? line);
			end = offset;
		}
	}
	flush();
	return items.reverse();
}

export async function readIndex(memoryDir, { indexFile, maxSourceBytes }, edit) {
	if (!/\.md$/iu.test(indexFile) || indexFile.toLowerCase() === AUTO_FILE.toLowerCase()) return;
	if (!await checkDirectory(memoryDir)) return;
	const path = resolveMemoryPath(memoryDir, indexFile);
	const stat = await statIfPresent(path);
	if (!stat) return;
	if (!stat.isFile() || stat.size > maxSourceBytes) throw new Error('Invalid memory index');
	const bytes = await readRegularBytes(path, maxSourceBytes);
	if (bytes.length > maxSourceBytes || !isUtf8(bytes)) throw new Error('Invalid memory index');
	const content = bytes.toString('utf8');
	const insertion = edit?.insert && edit.after === content ? edit : undefined;
	return { path, content, mode: stat.mode & 0o777, mtimeMs: stat.mtimeMs, items: indexNotes(content, indexFile, insertion) };
}

/** Remove by verified snapshot offsets only. Never accept generated Markdown or line numbers. */
export function removeNotes(content, items) {
	let result = '';
	let offset = 0;
	for (const { start, end, protectedBlock } of [...items].sort((a, b) => a.start - b.start)) {
		if (protectedBlock || start < offset || end <= start || end > content.length) throw new Error('Invalid note range');
		result += content.slice(offset, start);
		offset = end;
	}
	return result + content.slice(offset);
}

/** Fingerprints track edit order only. They never determine semantic relationships.
 * Keep the changed flags until a successful review, including across back-to-back
 * writes whose earlier model responses must be discarded. No note text is cached.
 */
export function createIndexHistory(indexFile) {
	const projects = new Map();
	function observe(directory, content = '', edit, items) {
		const previous = projects.get(directory);
		const digest = sha1Hex(content);
		if (previous?.digest === digest && !edit && (!items || previous.order.length === items.length)) return previous;
		const ranks = new Map();
		const generation = (previous?.generation ?? 0) + 1;
		const notes = items ?? indexNotes(content, indexFile, edit?.insert ? edit : undefined);
		const order = notes.map(({ heading, key, text, start, end }) => {
			const id = sha1Hex(JSON.stringify([heading, key, text]));
			const touched = edit && start < edit.start + edit.length && end > edit.start;
			const rank = touched || (previous && !previous.ranks.has(id)) ? generation : previous?.ranks.get(id) ?? 0;
			ranks.set(id, Math.max(rank, ranks.get(id) ?? 0));
			return rank;
		});
		const state = { digest, generation, ranks, order, reviewed: previous?.reviewed ?? 0 };
		projects.delete(directory);
		projects.set(directory, state);
		if (projects.size > 64) projects.delete(projects.keys().next().value);
		return state;
	}
	return observe;
}
