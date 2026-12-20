/** Explicit writes and panel promotions share the Markdown format and the
 * project write lock. A matching key alone is never proof of a conflict. */
import { join } from 'node:path';
import { AUTO_FILE, bullet, readAutoMemory } from './auto-memory.js';
import { checkDirectory, withDirectoryLock } from './filesystem.js';
import { indexNotes, readIndex } from './memory-index.js';
import { PanelError, writeChanges } from './memory-write.js';
import { resolveMemoryPath } from './paths.js';
import { existingTopics, makeTopic, publishTopics, splitTopicLink } from './topics.js';

export function appendIndexNote(index, config, row) {
	const previous = index?.content ?? '';
	const eol = previous.includes('\r\n') ? '\r\n' : '\n';
	const separator = !previous || previous === '\uFEFF' || previous.endsWith('\n') ? '' : eol;
	const start = previous.length + separator.length;
	const line = bullet(row.key, row.text, row.topic).replaceAll('\n', eol);
	const content = previous + separator + line;
	if (Buffer.byteLength(content) > config.maxSourceBytes) throw new PanelError('index-full');
	// An open fence, comment or sensitive heading could hide the new note.
	const inserted = indexNotes(content, config.indexFile).find(item => item.start === start);
	const body = inserted && splitTopicLink(inserted.text);
	if (!inserted || inserted.key !== row.key || body.text !== row.text || body.path !== row.topic) throw new PanelError('index-format');
	return { content, start, length: line.length };
}

export function withoutKey(auto, key) {
	// Remove only the line and its own terminator, including a missing final LF.
	const start = auto.content.indexOf('\n- **' + key + '**: ') + 1;
	if (!start) throw new PanelError('stale');
	const end = auto.content.indexOf('\n', start);
	return auto.content.slice(0, start) + (end < 0 ? '' : auto.content.slice(end + 1));
}

/** Only edit a plain, canonical copy of the exact fact. Preserve headings,
 * annotations, multi-line notes and unrelated facts with the same label.
 * Other duplicates and corrections go through the existing meaning review. */
function exactCopy(index, note) {
	for (const item of index?.items ?? []) {
		if (item.key !== note.key || item.protectedBlock) continue;
		const { text, path } = splitTopicLink(item.text);
		if (text !== note.text) continue;
		const raw = index.content.slice(item.start, item.end);
		const ending = /\r?\n$/u.exec(raw)?.[0] ?? '';
		if (raw === bullet(item.key, text, path).slice(0, -1) + ending) return { ...item, path, ending };
	}
}

export async function saveNote(memoryDir, config, note, signal = new AbortController().signal, onEdit) {
	signal.throwIfAborted();
	await checkDirectory(memoryDir, true);
	return withDirectoryLock(memoryDir, async () => {
		signal.throwIfAborted();
		// A damaged or oversized automatic file must never prevent a save.
		const [index, auto] = await Promise.all([
			readIndex(memoryDir, config),
			readAutoMemory(memoryDir, config.maxAutoMemoryBytes).catch(() => undefined),
		]);
		const { key, text, detail } = note;
		const copy = exactCopy(index, note);
		const duplicate = auto?.notes.get(key) === text;
		const oldTopic = duplicate ? auto.topics.get(key) : undefined;
		const previous = new Set([copy?.path, oldTopic].filter(Boolean));
		let topic;
		if (detail) topic = makeTopic(key, detail);
		else if (previous.size) {
			const available = await existingTopics(memoryDir, previous, signal);
			const path = [...previous].find(candidate => available.has(candidate));
			if (path) topic = { path };
		}
		const before = index?.content ?? '';
		let after, start, length;
		if (copy) {
			const line = bullet(key, text, topic?.path).slice(0, -1) + copy.ending;
			after = before.slice(0, copy.start) + line + before.slice(copy.end);
			start = copy.start;
			length = line.length;
			if (Buffer.byteLength(after) > config.maxSourceBytes) throw new PanelError('index-full');
		} else {
			({ content: after, start, length } = appendIndexNote(index, config, { key, text, topic: topic?.path }));
		}
		const files = [{ path: resolveMemoryPath(memoryDir, config.indexFile), mode: index?.mode, before: index?.content, after }];
		const remaining = duplicate ? withoutKey(auto, key) : auto?.content;
		if (duplicate) files.push({ path: join(memoryDir, AUTO_FILE), mode: auto.mode, before: auto.content, after: remaining });
		// Never retire a version if the other file's references are unknown.
		await publishTopics(memoryDir, auto ? previous : [], topic ? [topic] : [], after + '\n' + (remaining ?? ''), signal, async () => {
			await writeChanges(files, signal);
			return true;
		});
		const edit = { before, after, start, length, detailOnly: Boolean(copy) };
		await onEdit?.(edit, config.indexFile, duplicate || before !== after);
		return { bytes: Buffer.byteLength(after), topic: topic?.path };
	});
}
