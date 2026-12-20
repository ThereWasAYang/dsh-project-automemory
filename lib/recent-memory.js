/** Read-only projection for the Session panel. */
import { readAutoMemory } from './auto-memory.js';
import { checkDirectory } from './filesystem.js';
import { readIndex } from './memory-index.js';

/** Show the most recently modified file first, sharing one limit across both sources. */
export async function readRecentMemories(memoryDir, config, count) {
	if (!memoryDir || !await checkDirectory(memoryDir)) return { items: [] };
	const [auto, index] = await Promise.allSettled([
		readAutoMemory(memoryDir, config.maxAutoMemoryBytes),
		readIndex(memoryDir, config),
	]);
	const saved = (index.value?.items ?? []).map(({ key, text }) => ({ key, text, file: config.indexFile }));
	// File timestamps order unrelated notes, never decide which source wins
	// a duplicate while reconciliation is pending or disabled.
	const explicit = new Map(saved.filter(item => auto.value?.notes.get(item.key) === item.text).map(item => [item.key, item]));
	const automatic = Array.from(auto.value?.notes ?? [], ([key, text]) => explicit.get(key) ?? { key, text });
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
