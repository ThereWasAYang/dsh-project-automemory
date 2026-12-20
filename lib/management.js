/** Mutations available to the authenticated owner. The browser sends a
 * snapshot id, never paths, Markdown, keys or offsets to write. */
import { join } from 'node:path';
import { AUTO_FILE, bullet } from './auto-memory.js';
import { checkDirectory, readRegularBytes, withDirectoryLock } from './filesystem.js';
import { indexNotes, removeNotes } from './memory-index.js';
import { PanelError, writeChanges } from './memory-write.js';
import { matchesMemoryFile, resolveMemoryPath } from './paths.js';
import { panelNotes, panelRevision, readPanelSources, savedNoteId } from './recent-memory.js';
import { existingTopics, MAX_DETAIL_BYTES, publishTopics, retireTopics } from './topics.js';

function promotion(index, config, row) {
	const previous = index?.content ?? '';
	const eol = previous.includes('\r\n') ? '\r\n' : '\n';
	const separator = !previous || previous === '\uFEFF' || previous.endsWith('\n') ? '' : eol;
	const start = previous.length + separator.length;
	const content = previous + separator + bullet(row.key, row.text, row.topic).replaceAll('\n', eol);
	if (Buffer.byteLength(content) > config.maxSourceBytes) throw new PanelError('index-full');
	// Never hide a promoted note inside an unterminated fence or comment.
	const inserted = indexNotes(content, config.indexFile).find(item => item.start === start);
	if (!inserted || inserted.key !== row.key) throw new PanelError('index-format');
	return { content, start };
}

function withoutKey(auto, key) {
	// Delete only the bytes of this line, including its own terminator if
	// present. The preceding LF or CRLF belongs to the preceding note/header.
	const start = auto.content.indexOf('\n- **' + key + '**: ') + 1;
	if (!start) throw new PanelError('stale');
	const end = auto.content.indexOf('\n', start);
	return auto.content.slice(0, start) + (end < 0 ? '' : auto.content.slice(end + 1));
}

async function undo(memoryDir, config, sources, journal, signal) {
	const { auto, index } = sources;
	if (!journal || journal.memoryDir !== memoryDir || sources.issues.length
		|| journal.revision !== panelRevision(memoryDir, config, auto, index)) throw new PanelError('stale');
	const files = [];
	if (journal.indexBefore !== undefined) {
		files.push({ path: index.path, mode: index.mode, before: index.content, after: journal.indexBefore });
	}
	files.push({ path: join(memoryDir, AUTO_FILE), mode: auto.mode, before: auto.content, after: journal.before });
	await publishTopics(memoryDir, journal.created, journal.restored, journal.indexBefore ?? index?.content, signal, async () => {
		await writeChanges(files, signal);
		return true;
	});
}

export async function manageMemory({ memoryDir, config, action, id, signal, verify, journal, observeIndex }) {
	if (!memoryDir || !await checkDirectory(memoryDir)) throw new PanelError('stale');
	return withDirectoryLock(memoryDir, async () => {
		signal.throwIfAborted();
		const sources = await readPanelSources(memoryDir, config);
		const { auto, index } = sources;
		await verify();
		signal.throwIfAborted();
		if (action === 'undo') {
			if (journal?.id !== id) throw new PanelError('stale');
			await undo(memoryDir, config, sources, journal, signal);
			if (journal.indexBefore !== undefined) {
				// Undo restores a baseline, not an edit that authorizes another
				// round of pruning against the user's just-restored notes.
				const revision = observeIndex?.(memoryDir, journal.indexBefore);
				if (revision) revision.reviewed = revision.generation;
			}
			return { ok: true };
		}
		const { saved, automatic } = panelNotes(memoryDir, config, sources);
		const row = [...saved, ...automatic].find(item => item.id === id);
		if (!row) throw new PanelError('stale');
		if (action === 'detail') {
			if (!row.topic || !(await existingTopics(memoryDir, new Set([row.topic]), signal)).has(row.topic)) {
				throw new PanelError('topic-missing');
			}
			const limit = MAX_DETAIL_BYTES + 256;
			const bytes = await readRegularBytes(resolveMemoryPath(memoryDir, row.topic), limit);
			if (bytes.length > limit) throw new PanelError('topic-large');
			return { detail: bytes.toString('utf8').replace(/^<!-- dsh-project-automemory:topic:v1 -->\r?\n# [^\r\n]+\r?\n\r?\n/u, '') };
		}
		if (row.file) {
			if (action !== 'delete' || row.protectedBlock) throw new PanelError('protected');
			const after = removeNotes(index.content, [row]);
			await writeChanges([{ path: index.path, mode: index.mode, before: index.content, after }], signal);
			observeIndex?.(memoryDir, after);
			return { ok: true };
		}
		const files = [];
		const after = withoutKey(auto, row.key);
		let focus;
		if (action === 'promote') {
			if (sources.issues.length || !/\.md$/iu.test(config.indexFile)
				|| await matchesMemoryFile(memoryDir, config.indexFile, AUTO_FILE)) throw new PanelError('index-invalid');
			if (row.topic && !(await existingTopics(memoryDir, new Set([row.topic]), signal)).has(row.topic)) {
				throw new PanelError('topic-missing');
			}
			const inserted = promotion(index, config, row);
			files.push({ path: resolveMemoryPath(memoryDir, config.indexFile), mode: index?.mode,
				before: index?.content, after: inserted.content });
			// Removing the old automatic copy may make that file sort first.
			// Follow the new explicit entry across page boundaries.
			focus = savedNoteId(panelRevision(memoryDir, config, { content: after }, inserted), inserted.start);
		} else if (action !== 'delete') throw new PanelError('invalid-request', 400);
		files.push({ path: join(memoryDir, AUTO_FILE), mode: auto.mode, before: auto.content, after });
		await writeChanges(files, signal);
		if (action === 'promote') observeIndex?.(memoryDir, files[0].after);
		else if (row.topic && !sources.issues.length) await retireTopics(memoryDir, [row.topic], (index?.content ?? '') + '\n' + after);
		return { ok: true, focus };
	});
}
