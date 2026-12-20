/** The panel and the agent must account for the same bytes, including the
 * reminder itself, the catalog and any truncation notices. */
import { CAPACITY_THRESHOLD } from './auto-memory.js';
import { memoryDirectoryDisplay, sha1Hex } from './paths.js';
import { renderMemoryContext } from './render.js';
import { loadMemorySnapshot, memoryDigest } from './store.js';

function visibleMessage(session) {
	const nodes = session?.surface?.nodes ?? [];
	for (let i = nodes.length - 1; i >= 0; i--) {
		const event = session.eventAt(nodes[i]);
		if (event?.type === 'user/message' && event.data?.source?.kind === 'project-memory') return event.data;
	}
}

/** Return the current visible reminder or render the exact next one. Only
 * the pre-step hook owns the per-session cache and observes explicit edits.
 */
export async function projectReminder(config, session, location, signal, states, observeIndex) {
	const displayPath = memoryDirectoryDisplay(config.homeDisplay, location.slug);
	const message = visibleMessage(session);
	const visible = message?.source;
	const sameDirectory = visible?.memoryDirectory === displayPath;
	const policy = sha1Hex(JSON.stringify([config.indexFile, config.maxBytes, config.maxSourceBytes,
		config.autoExtract, config.autoExtract ? config.maxAutoMemoryBytes : undefined]));
	const current = sameDirectory && visible.policy === policy;
	const cached = states?.get(session);
	const canReuse = current && cached && cached.memoryDir === location.memoryDir && cached.digest === visible.digest;
	const snapshot = location.memoryDir ? await loadMemorySnapshot({
		memoryDir: location.memoryDir, createDirectory: false, indexFile: config.indexFile,
		maxSourceBytes: config.maxSourceBytes, previousFingerprint: canReuse ? cached.fingerprint : undefined, signal,
	}) : { files: [] };
	signal?.throwIfAborted();
	if (!snapshot) return;
	if (location.memoryDir) observeIndex?.(location.memoryDir, snapshot.files.find(file => file.name === snapshot.indexName)?.content);
	const digest = memoryDigest(snapshot.files, snapshot.topics);
	states?.set(session, { memoryDir: location.memoryDir, digest, fingerprint: snapshot.cacheable ? snapshot.fingerprint : undefined });
	if (current && digest === visible.digest) {
		if (states) return;
		const text = message.content?.find(block => block.type === 'text')?.text;
		if (typeof text === 'string') return { text, source: visible, preview: false };
	}
	const rendered = renderMemoryContext({
		files: snapshot.files, topics: snapshot.topics, autoName: snapshot.autoBytes ? snapshot.autoName : undefined,
		displayPath, indexFile: config.indexFile, maxBytes: config.maxBytes, autoExtract: config.autoExtract,
		nearCapacity: config.autoExtract && snapshot.autoBytes >= config.maxAutoMemoryBytes * CAPACITY_THRESHOLD,
		changed: Boolean(visible), switched: Boolean(visible && !sameDirectory),
	});
	return {
		text: rendered.text, preview: true,
		source: {
			kind: 'project-memory', form: 'snapshot', digest, policy, memoryDirectory: displayPath,
			files: rendered.includedFiles, omittedFiles: rendered.omittedFiles, truncatedFiles: rendered.truncatedFiles,
		},
	};
}

export async function contextUsage(config, session, location, signal) {
	const limit = config.maxBytes;
	if (!limit) return { bytes: 0, limit, files: [], omitted: [], truncated: [] };
	const { text, source, preview } = await projectReminder(config, session, location, signal);
	return { bytes: Buffer.byteLength(text), limit, preview, files: source.files,
		omitted: source.omittedFiles, truncated: source.truncatedFiles };
}
