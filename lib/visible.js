/** Read-only projection for the agent. Do not traverse the project directory. */
import { memoryPathParts } from './paths.js';
import { link, publicBody, TYPES } from './records.js';
import { digest, invalid } from './transactions.js';
import { scanLines, searchRegex } from './search.js';

function select(book, path) {
	const directory = TYPES.includes(path);
	const item = book.items.find((i) => i.path === path);
	if (path && path !== 'MEMORY.md' && !directory && !item) invalid('not-found');
	return { directory, item };
}

export function visibleView(book, requestedPath, cursor) {
	const path = memoryPathParts(requestedPath).join('/');
	const { directory, item } = select(book, path);
	if (!path) return ['Project memory directory:', 'MEMORY.md', ...TYPES.map((type) => type + '/ (directory)')].join('\n');
	if (item) return 'Project memory file: ' + path + '\n\n' + publicBody(item);
	const items = directory ? book.items.filter((i) => i.type === path) : book.items;
	let output = 'Project memory ' + (directory ? 'directory' : 'file') + ': ' + path + '\n\n';
	let bytes = Buffer.byteLength(output);
	const revision = digest([book.revision, path]);
	let n = cursorOffset(cursor, revision);
	for (; n < items.length; n++) {
		const line = directory ? items[n].path : link(items[n]);
		bytes += Buffer.byteLength(line) + 1;
		if (bytes > 65000) break;
		output += line + '\n';
	}
	if (n < items.length) output += '\n[continue with cursor ' + revision + '.' + n + ']';
	return output;
}

function cursorOffset(cursor, revision) {
	if (cursor === undefined) return 0;
	if (
		typeof cursor !== 'string' ||
		!cursor.startsWith(revision + '.') ||
		!/^\d{1,10}$/u.test(cursor.slice(revision.length + 1))
	)
		invalid();
	return Number(cursor.slice(revision.length + 1));
}
export async function visibleSearch(book, args, signal) {
	signal?.throwIfAborted();
	const { query, regex = false, cursor } = args;
	if (
		typeof query !== 'string' ||
		!query.trim() ||
		/[\r\n]/u.test(query) ||
		Buffer.byteLength(query) > 512 ||
		typeof regex !== 'boolean'
	)
		invalid('invalid-query');
	let pattern;
	try {
		pattern = new RegExp(regex ? query : RegExp.escape(query), 'iu');
	} catch {
		invalid('invalid-query');
	}
	const path = memoryPathParts(args.path).join('/');
	const { directory, item } = select(book, path);
	const revision = digest(['search-with-summary', book.revision, path, query, regex]);
	const start = cursorOffset(cursor, revision);
	const rows = [];
	let index = 0,
		bytes = 0,
		partial = false;
	function add(path, line, text) {
		if (index++ < start) return true;
		bytes += Buffer.byteLength(text);
		if (bytes > 16 * 1024 * 1024 || rows.length === 65536) {
			partial = true;
			return false;
		}
		rows.push([path, line, text]);
		return true;
	}
	if (!path || path === 'MEMORY.md') {
		for (const note of book.items) if (!add('MEMORY.md', note.line, link(note))) break;
	}
	if (path !== 'MEMORY.md' && !partial) {
		for (const note of item ? [item] : book.items) {
			if (directory && note.type !== path) continue;
			const body = note.detail || note.text;
			const lines = body.split('\n');
			const rawLines = note.raw.trimEnd().split('\n');
			// A scoped search skips MEMORY.md. Include the public summary so
			// either the problem or its solution can find a detailed note.
			if (path && note.detail) {
				const description = rawLines.findIndex((line) => line.startsWith('description:'));
				if (description >= 0 && !add(note.path, description + 1, note.text)) break;
			}
			const first = rawLines.length - lines.length + 1;
			for (const [i, line] of lines.entries()) if (!add(note.path, first + i, line)) break;
			if (partial) break;
		}
	}
	const options = { rows, pattern };
	const { matches, consumed } = regex ? await searchRegex(options, signal) : await scanLines(options, signal);
	const suffix =
		partial || consumed < rows.length ? '\n[continue with cursor ' + revision + '.' + (start + consumed) + ']' : '';
	return (matches.join('\n') || 'No matching Markdown lines.') + suffix;
}
