/** Host-owned detail files. The model only supplies a fact and its detail.
 * An immutable name lets us publish the detail before publishing its link.
 */
import { createHash } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { checkDirectory, publishText, readRegularBytes, statIfPresent } from '../../lib/filesystem.js';

export const MAX_DETAIL_BYTES = 4096;
const TOPIC_HEADER = '<!-- dsh-project-automemory:topic:v1 -->\n';
const TOPIC_PATH = /^topics\/auto-([\p{L}\p{N}_.-]{1,24})-[a-f0-9]{24}\.md$/u;
const MAX_TOPIC_BYTES = MAX_DETAIL_BYTES + 256;

/** Screen the label separately. The host-generated suffix can make a short
 * label such as "sk-build" look like a long API key. */
export function topicLabel(path) {
	return TOPIC_PATH.exec(path)?.[1];
}

function topicTarget(memoryDir, path) {
	if (!TOPIC_PATH.test(path)) throw new Error('memory: invalid generated topic path');
	return join(memoryDir, path);
}

function suffix(content) {
	return createHash('sha256').update(content).digest('hex').slice(0, 24);
}

export function makeTopic(key, detail) {
	const label = Array.from(key).slice(0, 24).join('');
	const content = TOPIC_HEADER + '# ' + key + '\n\n' + detail + '\n';
	return { path: `topics/auto-${label}-${suffix(content)}.md`, content };
}

export function splitTopicLink(text) {
	const match = / \[details\]\(([^()]+)\)$/u.exec(text);
	return match && TOPIC_PATH.test(match[1]) ? { text: text.slice(0, match.index), path: match[1] } : { text };
}

/** A user may move or remove a topic independently of its summary. Do not
 * advertise missing or linked files, or carry them into the next rewrite.
 */
export async function existingTopics(memoryDir, paths, signal) {
	const existing = new Set();
	signal?.throwIfAborted();
	if (!paths.size || !(await statIfPresent(join(memoryDir, 'topics')))?.isDirectory()) return existing;
	const entries = [...paths];
	for (let i = 0; i < entries.length; i += 16) {
		signal?.throwIfAborted();
		await Promise.all(entries.slice(i, i + 16).map(async path => {
			if ((await statIfPresent(topicTarget(memoryDir, path)))?.isFile()) existing.add(path);
		}));
	}
	return existing;
}

/** A topic linked from either index needs no second catalog entry.
 * If the directory scan hit its limit, check unlisted links individually.
 */
export async function resolveTopicLinks(memoryDir, content, catalog, signal, original = catalog) {
	if (!content.includes(' [details](topics/auto-')) return { content, topics: catalog };
	const available = new Set(original.paths);
	if (catalog.truncated) {
		const unchecked = new Set();
		for (const line of content.split(/\r?\n/u)) {
			const { path } = splitTopicLink(line);
			if (path && !available.has(path)) unchecked.add(path);
		}
		for (const path of await existingTopics(memoryDir, unchecked, signal)) available.add(path);
	}
	const unlinked = new Set(catalog.paths);
	const visible = content.replace(/[^\r\n]+/gu, line => {
		const { path, text } = splitTopicLink(line);
		if (!path) return line;
		unlinked.delete(path);
		return available.has(path) ? line : text;
	});
	return { content: visible, topics: { paths: [...unlinked], truncated: catalog.truncated } };
}

/** Delete only an unmodified generated version. A hand edit transfers
 * ownership to the user, as does moving a file to a different name.
 */
async function removeVersion(memoryDir, path) {
	if (!await checkDirectory(join(memoryDir, 'topics'))) return;
	const target = topicTarget(memoryDir, path);
	const before = await statIfPresent(target, { bigint: true });
	if (!before?.isFile() || before.size > MAX_TOPIC_BYTES) return;
	const bytes = await readRegularBytes(target, MAX_TOPIC_BYTES);
	const content = bytes.toString('utf8');
	if (!content.startsWith(TOPIC_HEADER)) return;
	const match = /^# ([\p{L}\p{N}_.-]{1,48})\n\n([\s\S]*)\n$/u.exec(content.slice(TOPIC_HEADER.length));
	if (!match || makeTopic(match[1], match[2]).path !== path || !bytes.equals(Buffer.from(content))) return;
	if (!await checkDirectory(join(memoryDir, 'topics'))) return;
	const current = await statIfPresent(target, { bigint: true });
	if (current?.isFile() && current.dev === before.dev && current.ino === before.ino
		&& current.ctimeNs === before.ctimeNs && current.size === before.size) {
		await unlink(target);
		return content;
	}
}

/** Run under the project lock after the old summary has been removed.
 * Keep any version referenced by the explicit index or another live note.
 */
export async function retireTopics(memoryDir, paths, explicit, retained = new Set(), onRemoved) {
	const versions = new Set(paths);
	if (!versions.size) return;
	// A Markdown editor may percent-encode a Unicode name, or the user may
	// use Windows separators. The generated version suffix survives both.
	const referenced = new Set(explicit?.toLowerCase().match(/-[a-f0-9]{24}\.md/gu));
	for (const path of versions) {
		if (retained.has(path) || referenced.has(path.slice(path.lastIndexOf('-')))) continue;
		// Cleanup must never turn a successful index commit into a failure.
		const content = await removeVersion(memoryDir, path).catch(() => {});
		if (content) onRemoved?.(path, content);
	}
}

/** Called under the existing project write lock. If validation or publication
 * fails, discard only versions created by this attempt, never the old ones.
 */
export async function publishTopics(memoryDir, previous, next, explicit, signal, commit, journal) {
	const created = new Set();
	const retained = new Set();
	let committed = false;
	try {
		for (const { path, content } of next.values()) {
			retained.add(path);
			if (!content) continue;
			signal.throwIfAborted();
			await checkDirectory(join(memoryDir, 'topics'), true);
			const target = topicTarget(memoryDir, path);
			try {
				await publishText(target, content, { exclusive: true });
				created.add(path);
			} catch (error) {
				if (error.code !== 'EEXIST') throw error;
				const existing = await readRegularBytes(target, MAX_TOPIC_BYTES);
				if (!existing.equals(Buffer.from(content))) throw new Error('memory: topic file already in use');
			}
		}
		signal.throwIfAborted();
		committed = await commit();
		return committed;
	} finally {
		if (committed) {
			if (journal) journal.created = created;
			await retireTopics(memoryDir, previous.values(), explicit, retained, journal?.removed);
		}
		else await retireTopics(memoryDir, created);
	}
}
