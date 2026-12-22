/** Shared Markdown projection. Only complete note ranges may be removed. */
import { containsCredential } from './auto-memory.js';
import { truncateUtf8 } from './render.js';
import { splitTopicLink, topicLabel } from './topics.js';

/** Keep code spans verbatim and carry only real HTML comments across lines. */
function withoutComments(line, comment) {
	if (!comment && !line.includes('<!--')) return { text: line };
	let text = '', from = 0, ticks = 0, annotated = comment;
	for (const { 0: token, index } of line.matchAll(/\x60+|<!--|-->/gu)) {
		if (comment) {
			if (token === '-->') {
				comment = false;
				from = index + token.length;
			}
		} else if (token[0] === '\x60') {
			if (ticks === token.length) ticks = 0;
			else if (!ticks) ticks = token.length;
		} else if (!ticks && token === '<!--') {
			text += line.slice(from, index);
			comment = annotated = true;
		}
	}
	if (!comment) text += line.slice(from);
	return { text: text.trim(), comment, annotated };
}

/** Offsets address the original string, including its exact line endings and BOM. */
export function indexNotes(markdown, file, insertion, managed = false) {
	const items = [];
	let heading = '';
	let lines = [];
	let start, end, fence, comment, protectedBlock, list, parent;
	function flush() {
		if (!lines.length) return;
		const body = lines.join(' ').trim();
		lines = [];
		const named = /^\*\*([^*]{1,128}?)(?:\*\*\s*[:：]|[:：]\s*\*\*)\s*(.+)$/u.exec(body);
		const key = named?.[1].trim() || heading || file;
		const text = named?.[2] ?? body;
		const item = { key, text, heading, start, end, protectedBlock };
		parent = list ? item : undefined;
		list = false;
		// Managed links use the validated record as the only source of
		// content. A private or misleading heading must not hide the link.
		if (managed) {
			items.push(item);
			return;
		}
		const summary = splitTopicLink(text);
		if (text && !containsCredential(key + ': ' + summary.text) && !containsCredential(heading)
			&& (!summary.path || !containsCredential(topicLabel(summary.path)))) items.push(item);
	}

	const bom = markdown.startsWith('\uFEFF') ? 1 : 0;
	const content = markdown.slice(bom).replace(/^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)(?:\r?\n|$)/u, '');
	let offset = markdown.length - content.length;
	const rawLines = content.match(/[^\r\n]+(?:\r\n?|\n)?|\r\n?|\n/gu) ?? [];
	for (const raw of rawLines) {
		const position = offset;
		offset += raw.length;
		const trimmed = raw.trim();
		const indented = /^(?: {4}| {0,3}\t)/u.test(raw);
		const child = (list || parent) && /^[ \t]/u.test(raw);
		if (fence) {
			if ((!indented || child) && trimmed.startsWith(fence) && [...trimmed].every(c => c === fence[0])) {
				fence = undefined;
				continue;
			}
			// A list's fenced block also ends at the end of its container.
			if (!parent || child || !trimmed) continue;
			fence = undefined;
		}
		// Four columns outside a list start indented code after a blank
		// line. A fence example there cannot open or close a real fence.
		if (indented && !child && !comment && !lines.length) continue;
		if (child && trimmed && parent) parent.protectedBlock = true;
		// Backticks in the info string disqualify a backtick fence.
		const marker = !comment && (!indented || child) && /^(\x60{3,}|~{3,})/u.exec(trimmed);
		if (marker && (marker[1][0] === '~' || !trimmed.slice(marker[1].length).includes('\x60'))) {
			if (child) protectedBlock = true;
			flush();
			if (!child) parent = undefined;
			fence = marker[1];
			continue;
		}
		const visible = withoutComments(trimmed, comment);
		comment = visible.comment;
		const line = visible.text;
		// Setext underlines turn the preceding paragraph into a heading, not
		// an independently removable note. A list followed by a rule stays a list.
		if (lines.length && !list && !protectedBlock && /^(?:=+|-+)$/u.test(line)) {
			heading = truncateUtf8(lines.join(' '), 192);
			lines = [];
			continue;
		}
		const title = /^#{1,6}\s+(.+)$/u.exec(line);
		const bullet = /^(?:[-*+]|\d+[.)])\s+(.+)$/u.exec(line);
		const separator = !line || /^(?:-{3,}|\*{3,}|_{3,})$/u.test(line)
			|| (visible.annotated && /^(?:[-*+]|\d+[.)])$/u.test(line));
		const nested = bullet && /^\s/u.test(raw);
		// An explicit line insertion is its own note even without a Markdown bullet.
		const boundary = insertion && (position === insertion.start || position === insertion.start + insertion.length);
		if (title || bullet || separator || boundary) {
			if (nested || (child && trimmed)) protectedBlock = true;
			flush();
		}
		// Preserve a loose list parent across blank lines and annotations.
		if (line && !child) parent = undefined;
		if (title) {
			if (!child) heading = truncateUtf8(title[1], 192);
		} else if (!separator) {
			if (!lines.length) {
				start = position;
				list = Boolean(bullet);
				protectedBlock = Boolean(nested || child);
			}
			// Keep user annotations, tables, indented code, HTML and block quotes intact.
			if (visible.annotated || /^(?: {4}|\t)|^\s*(?:[>|<]|\[[^\]]+\]:)/u.test(raw)
				|| (!bullet && /\|.*\|/u.test(raw))) protectedBlock = true;
			lines.push(bullet?.[1] ?? line);
			end = offset;
		}
	}
	flush();
	return items.reverse();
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
