/** Build the owner panel from independently validated memory sources. */
import { readAutoMemory } from './auto-memory.js';
import { checkDirectory } from './filesystem.js';
import { readIndex } from './memory-index.js';
import { sha1Hex } from './paths.js';
import { splitTopicLink } from './topics.js';

/** Positions and project paths stay on the host. A stale button can never
 * select a different copy of the same sentence or a different project. */
export function panelRevision(memoryDir, config, auto, index) {
	return sha1Hex(JSON.stringify([memoryDir, config.indexFile, auto?.content, index?.content]));
}

export function savedNoteId(revision, start) {
	return sha1Hex(revision + ':m' + start);
}

export async function readPanelSources(memoryDir, config) {
	if (!memoryDir || !await checkDirectory(memoryDir)) return { issues: [] };
	const [automatic, saved] = await Promise.allSettled([
		readAutoMemory(memoryDir, config.maxAutoMemoryBytes),
		readIndex(memoryDir, config),
	]);
	const issues = [];
	if (automatic.status === 'rejected') issues.push(automatic.reason?.code === 'MEMORY_TOO_LARGE' ? 'auto-large' : 'auto-invalid');
	if (saved.status === 'rejected') issues.push(saved.reason?.code === 'MEMORY_TOO_LARGE' ? 'index-large' : 'index-invalid');
	return { auto: automatic.value, index: saved.value, issues };
}

/** Keep separate copies addressable, even when the display deduplicates them. */
export function panelNotes(memoryDir, config, { auto, index }) {
	const revision = panelRevision(memoryDir, config, auto, index);
	const saved = (index?.items ?? []).map(item => {
		const { text, path } = splitTopicLink(item.text);
		return { ...item, text, topic: path, file: config.indexFile, id: savedNoteId(revision, item.start) };
	});
	const automatic = Array.from(auto?.notes ?? [], ([key, text]) => ({
		key, text, id: sha1Hex(revision + ':a' + key), topic: auto.topics.get(key),
	}));
	return { saved, automatic, revision };
}

export async function readRecentMemories(memoryDir, config, count, { offset = 0, manage = false, focus } = {}) {
	const sources = await readPanelSources(memoryDir, config);
	const { auto, index, issues } = sources;
	const { saved, automatic, revision } = panelNotes(memoryDir, config, sources);
	// File dates order unrelated entries. A visible duplicate always points
	// to the newest explicit copy, regardless of the file timestamps.
	const explicit = new Map();
	for (const item of saved) {
		if (auto?.notes.get(item.key) === item.text && !explicit.has(item.key)) explicit.set(item.key, item);
	}
	const savedFirst = (index?.mtimeMs ?? 0) > (auto?.mtimeMs ?? 0);
	const ordered = savedFirst ? saved.concat(automatic) : automatic.concat(saved);
	const seen = new Set();
	const visible = [];
	let savedCount = 0;
	for (const row of ordered) {
		const item = row.file ? row : explicit.get(row.key) ?? row;
		const identity = JSON.stringify([item.key, item.text]);
		if (seen.has(identity)) continue;
		seen.add(identity);
		if (item.file) savedCount++;
		visible.push(item);
	}
	const totalCount = visible.length;
	const target = focus ? visible.findIndex(item => item.id === focus) : -1;
	const start = Math.max(0, Math.floor((target < 0 ? Math.min(offset, totalCount - 1) : target) / count) * count);
	const items = visible.slice(start, start + count).map(({ key, text, file, id, protectedBlock, topic }) => ({
		key, text, ...(file ? { file } : {}),
		...(manage ? { id, protected: Boolean(protectedBlock), hasDetail: Boolean(topic) } : {}),
	}));
	if (!manage && issues.length && !items.length) throw new Error('Unable to read project memories');
	return {
		items, ...(issues.length ? { partial: true } : {}),
		...(manage ? {
			revision, issues, offset: start, totalCount, counts: { saved: savedCount, automatic: totalCount - savedCount },
			autoBytes: Buffer.byteLength(auto?.content ?? ''), autoLimit: config.maxAutoMemoryBytes, indexFile: config.indexFile,
		} : {}),
	};
}
