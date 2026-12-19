/** Read-only projection for the Session panel. Index text never enters the extractor. */
import { isUtf8 } from 'node:buffer';
import { AUTO_FILE, containsCredential, readAutoMemory } from './auto-memory.js';
import { checkDirectory, readRegularBytes, statIfPresent } from './filesystem.js';
import { resolveMemoryPath } from './paths.js';
import { truncateUtf8 } from './render.js';

/** Each list item or paragraph is a note. A heading labels the following notes. */
function indexNotes(markdown, file) {
	const items = [];
	let heading = '';
	let lines = [];
	let fence;
	let comment = false;
	function flush() {
		if (!lines.length) return;
		const body = lines.join(' ').trim();
		lines = [];
		const named = /^\*\*([^*]{1,128})\*\*\s*[:：]\s*(.+)$/u.exec(body);
		const key = named?.[1].trim() || heading || file;
		const text = named?.[2] ?? body;
		if (!text || containsCredential(key + ': ' + text)) return;
		items.push({ key, text, file });
	}

	const content = markdown.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)(?:\r?\n|$)/u, '');
	for (const raw of content.split(/\r\n?|\n/u)) {
		const line = raw.trim();
		if (comment) {
			if (line.includes('-->')) comment = false;
			continue;
		}
		if (fence) {
			if (line.startsWith(fence)) fence = undefined;
			continue;
		}
		if (line.includes('<!--')) {
			flush();
			comment = !line.includes('-->');
			continue;
		}
		const marker = /^(```+|~~~+)/u.exec(line);
		if (marker) {
			flush();
			fence = marker[1];
			continue;
		}
		const title = /^#{1,6}\s+(.+)$/u.exec(line);
		const bullet = /^(?:[-*+]|\d+[.)])\s+(.+)$/u.exec(line);
		const separator = !line || /^(?:-{3,}|\*{3,}|_{3,})$/u.test(line);
		if (title || bullet || separator) flush();
		if (title) heading = truncateUtf8(title[1], 192);
		else if (!separator) lines.push(bullet?.[1] ?? line);
	}
	flush();
	// The index has no per-item timestamps. Prefer newly appended entries.
	return items.reverse();
}

async function readIndex(memoryDir, { indexFile, maxSourceBytes }) {
	// Never reinterpret a damaged or unmanaged automatic file as ordinary Markdown.
	if (!/\.md$/iu.test(indexFile) || indexFile.toLowerCase() === AUTO_FILE.toLowerCase()) return;
	const path = resolveMemoryPath(memoryDir, indexFile);
	const stat = await statIfPresent(path);
	if (!stat) return;
	if (!stat.isFile() || stat.size > maxSourceBytes) throw new Error('Invalid memory index');
	const bytes = await readRegularBytes(path, maxSourceBytes);
	if (bytes.length > maxSourceBytes || !isUtf8(bytes)) throw new Error('Invalid memory index');
	return { mtimeMs: stat.mtimeMs, items: indexNotes(bytes.toString('utf8'), indexFile) };
}

/** Show the most recently modified file first, sharing one limit across both sources. */
export async function readRecentMemories(memoryDir, config, count) {
	if (!memoryDir || !await checkDirectory(memoryDir)) return { items: [] };
	const [auto, index] = await Promise.allSettled([
		readAutoMemory(memoryDir, config.maxAutoMemoryBytes),
		readIndex(memoryDir, config),
	]);
	const automatic = Array.from(auto.value?.notes ?? [], ([key, text]) => ({ key, text }));
	const saved = index.value?.items ?? [];
	const savedFirst = (index.value?.mtimeMs ?? 0) > (auto.value?.mtimeMs ?? 0);
	const ordered = savedFirst ? saved.concat(automatic) : automatic.concat(saved);
	const items = [];
	const seen = new Set();
	for (const item of ordered) {
		// Different topics can legitimately have the same short value.
		const identity = JSON.stringify([item.key, item.text]);
		if (seen.has(identity)) continue;
		seen.add(identity);
		items.push(item);
		if (items.length === count) break;
	}
	if (auto.status === 'rejected' || index.status === 'rejected') {
		if (!items.length) throw new Error('Unable to read project memories');
		return { items, partial: true };
	}
	return { items };
}
