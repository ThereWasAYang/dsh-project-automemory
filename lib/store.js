/**
 * Filesystem operations for the `dsh-project-automemory` bundle.
 *
 * The store owns everything that touches the project memory directory:
 * snapshot loading for the system-reminder context, listing and reading
 * entries for the model-facing `memory` tool, and creating, editing, moving,
 * and deleting memory files. It depends only on Node.js builtins and
 * dependency-free sibling modules.
 *
 * Every user-facing error starts with `memory: ` and names the offending
 * memory-relative path so the model can recover without more context.
 *
 * @module dsh-project-automemory/store
 */

import { lstat, opendir, readdir, rename, unlink } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { AUTO_FILE, HEADER, containsCredential, readAutoMemory, unsafeInstruction } from './auto-memory.js';
import { checkDirectory, isInternalName, publishText, readRegularBytes, statIfPresent, withDirectoryLock } from './filesystem.js';
import { readIndex } from './memory-index.js';
import { matchesMemoryFile, resolveMemoryPath, sha1Hex } from './paths.js';
import { resolveTopicLinks, retireTopics, splitTopicLink, topicLabel } from './topics.js';

export { sha1Hex };

/** Default memory index file loaded first and treated as the entry point. */
const DEFAULT_INDEX_FILE = 'MEMORY.md';

/** Default maximum bytes read for one memory source file. */
const DEFAULT_MAX_SOURCE_BYTES = 262144;

/** Default maximum UTF-8 bytes returned by a single `view` read. */
const DEFAULT_READ_MAX_BYTES = 262144;

/** Matches candidate memory source file names; extensions are case-insensitive. */
const MARKDOWN_SUFFIX = '.md';

/**
 * Whether an fs error means "this name is absent" rather than a real failure.
 * @param error - error thrown by an fs/promises call.
 * @returns true for ENOENT and ENOTDIR.
 */
export function isAbsentError(error) {
	return error !== null && typeof error === 'object' && (error.code === 'ENOENT' || error.code === 'ENOTDIR');
}

/**
 * Convert an absolute path inside the memory directory into the POSIX
 * memory-relative spelling returned to the model.
 * @param memoryDir - absolute memory directory.
 * @param absolutePath - absolute path inside it.
 * @returns POSIX relative path such as `topic/notes.md`.
 */
function memoryRelativePath(memoryDir, absolutePath) {
	return relative(memoryDir, absolutePath).split(sep).join('/');
}

/**
 * Display spelling for a memory path: `/` for the memory directory itself.
 * @param memoryDir - absolute memory directory.
 * @param absolutePath - absolute path inside it.
 * @returns POSIX relative path, or `/` for the directory root.
 */
function displayMemoryPath(memoryDir, absolutePath) {
	if (absolutePath === memoryDir) return '/';
	return memoryRelativePath(memoryDir, absolutePath);
}

/**
 * Build the standard "path does not exist" error.
 * @param memoryDir - absolute memory directory.
 * @param absolutePath - missing target.
 * @returns Error with a recoverable hint.
 */
function missingPathError(memoryDir, absolutePath) {
	const error = new Error(
		`memory: "${displayMemoryPath(memoryDir, absolutePath)}" does not exist; use command "view" with path "/" to list files`,
	);
	error.code = 'ENOENT';
	return error;
}

/**
 * lstat a path, translating absence into the standard recoverable error.
 * @param memoryDir - absolute memory directory.
 * @param absolutePath - target path.
 * @returns lstat result (symlinks are not followed).
 */
async function lstatOrThrow(memoryDir, absolutePath) {
	try {
		return await lstat(absolutePath);
	} catch (error) {
		if (isAbsentError(error)) throw missingPathError(memoryDir, absolutePath);
		throw error;
	}
}

/**
 * Assert that a path names an existing regular file and describe it.
 *
 * Symlinks are rejected so an edit can never be redirected outside the
 * project memory directory by a link the model created with another tool.
 * @param memoryDir - absolute memory directory.
 * @param absolutePath - target path.
 * @param verb - operation name used in error messages, such as `edit`.
 * @param pastParticiple - past-tense operation name, such as `edited`.
 * @returns the entry's lstat result.
 */
async function assertExistingRegularFile(memoryDir, absolutePath, verb, pastParticiple = verb) {
	const display = displayMemoryPath(memoryDir, absolutePath);
	const stats = await lstatOrThrow(memoryDir, absolutePath);
	if (stats.isSymbolicLink()) {
		throw new Error(`memory: "${display}" is a symbolic link; refusing to ${verb} it`);
	}
	if (!stats.isFile()) {
		throw new Error(`memory: "${display}" is a directory; only files can be ${pastParticiple}`);
	}
	return stats;
}

/** Walk parent directories one at a time so no operation follows a linked ancestor. */
async function checkParents(memoryDir, target, create = false) {
	if (!await checkDirectory(memoryDir, create)) throw missingPathError(memoryDir, target);
	if (target === memoryDir) return;
	let directory = memoryDir;
	for (const part of relative(memoryDir, dirname(target)).split(sep)) {
		if (!part) continue;
		directory = join(directory, part);
		if (!await checkDirectory(directory, create)) throw missingPathError(memoryDir, target);
	}
}

/** All mutations share the same project lock, including reads used to compute edits. */
async function mutate(memoryDir, target, operation, createParents = false) {
	if (!await checkDirectory(memoryDir, createParents)) throw missingPathError(memoryDir, target);
	return withDirectoryLock(memoryDir, async () => {
		await checkParents(memoryDir, target, createParents);
		return operation();
	});
}

/** A manual edit can remove a link just like automatic reconciliation.
 * Never infer ownership from an unmanaged or unreadable file.
 */
async function topicCleanup(memoryDir, target, config) {
	if (!config) return;
	try {
		const path = memoryRelativePath(memoryDir, target);
		const automatic = await matchesMemoryFile(memoryDir, path, AUTO_FILE);
		if (!automatic && !await matchesMemoryFile(memoryDir, path, config.indexFile)) return;
		const auto = await readAutoMemory(memoryDir, config.maxAutoMemoryBytes);
		const index = await readIndex(memoryDir, config);
		const paths = automatic ? [...auto.topics.values()]
			: (index?.items ?? []).map(item => splitTopicLink(item.text).path).filter(Boolean);
		const other = automatic ? index : auto;
		if (paths.length) return (updated = '') => retireTopics(memoryDir, paths, (other?.content ?? '') + '\n' + updated);
	} catch { /* Never block the user's edit on optional housekeeping. */ }
}

async function editFile(memoryDir, target, transform, onEdit, config) {
	return mutate(memoryDir, target, async () => {
		const stats = await assertExistingRegularFile(memoryDir, target, 'edit', 'edited');
		const content = (await readRegularBytes(target)).toString('utf8');
		const { updated, ...change } = transform(content);
		const cleanup = await topicCleanup(memoryDir, target, config);
		await publishText(target, updated, { mode: stats.mode & 0o777 });
		await cleanup?.(updated);
		if (content !== updated) await onEdit?.({ before: content, after: updated, ...change }, memoryRelativePath(memoryDir, target));
	});
}

/**
 * Decode UTF-8 bytes, truncating on a character boundary when over budget.
 * @param bytes - source bytes.
 * @param maxBytes - maximum byte length to decode.
 * @returns UTF-8 text no longer than `maxBytes` bytes.
 */
function decodeCappedUtf8(bytes, maxBytes) {
	if (bytes.length <= maxBytes) return bytes.toString('utf8');
	let end = Math.max(0, Math.trunc(maxBytes));
	while (end > 0 && (bytes[end] & 0xc0) === 0x80) end -= 1;
	return bytes.subarray(0, end).toString('utf8');
}

/**
 * Assert that a value is a string before writing it to memory.
 * @param value - candidate text.
 * @param label - field name used in the error message.
 */
function assertText(value, label) {
	if (typeof value !== 'string') throw new Error(`memory: ${label} must be a string`);
}

/**
 * Create the project memory directory and any missing parents.
 * @param memoryDir - absolute memory directory.
 */
export async function ensureMemoryDir(memoryDir) {
	if (typeof memoryDir !== 'string' || memoryDir.length === 0) {
		throw new TypeError('ensureMemoryDir: memoryDir must be a non-empty string');
	}
	await checkDirectory(memoryDir, true);
}

/**
 * List top-level auto-load candidates: regular `*.md` files, hidden dotfiles
 * included, with directory and symlink entries skipped.
 * @param memoryDir - absolute memory directory.
 * @returns candidate entries with stat metadata and whether to check topics.
 */
async function listSnapshotCandidates(memoryDir) {
	let names;
	try {
		names = await readdir(memoryDir);
	} catch (error) {
		if (isAbsentError(error)) return { candidates: [], hasTopics: false };
		throw error;
	}
	const candidates = [];
	for (const name of names) {
		if (isInternalName(name) || !name.toLowerCase().endsWith(MARKDOWN_SUFFIX)) continue;
		let stats;
		try {
			stats = await lstat(join(memoryDir, name), { bigint: true });
			if (!stats.isFile()) continue;
		} catch (error) {
			if (isAbsentError(error)) continue;
			throw error;
		}
		candidates.push({
			name,
			size: Number(stats.size),
			version: [stats.dev, stats.ino, stats.mtimeNs, stats.ctimeNs].map(String),
			// Coarse timestamps and writes in the current clock tick cannot identify a revision.
			stable: stats.ino !== 0n && stats.ctimeNs % 1000000n !== 0n && stats.ctimeMs < BigInt(Date.now() - 1000),
		});
	}
	return { candidates, hasTopics: names.some(name => name.toLowerCase() === 'topics') };
}

/** Only names enter the reminder. Topic bodies stay out of both model inputs
 * until the conversation explicitly requests a view or search.
 */
async function listTopicPaths(memoryDir, signal) {
	const scan = { remaining: 512, truncated: false, signal };
	const paths = [];
	const pending = ['topics'];
	while (pending.length && !scan.truncated) {
		signal?.throwIfAborted();
		const path = pending.pop();
		let entries;
		try {
			const target = resolveMemoryPath(memoryDir, path);
			await checkParents(memoryDir, target);
			entries = await listMemoryEntries(target, scan);
		} catch {
			// An absent, inaccessible or linked topic directory must never
			// prevent the explicit project index from loading.
			signal?.throwIfAborted();
			continue;
		}
		for (const { name, kind } of entries) {
			const child = path + '/' + name;
			const label = kind === 'file' ? topicLabel(child) ?? name : name;
			if (!/^[\p{L}\p{M}\p{N}_. ()（）+-]+$/u.test(name) || name.startsWith('.') || containsCredential(label) || unsafeInstruction(name)) continue;
			if (kind === 'directory') pending.push(child);
			else if (/\.md$/iu.test(name)) paths.push(child);
		}
	}
	return { paths: paths.sort(), truncated: scan.truncated };
}

/**
 * Load the auto-loaded project memory snapshot.
 *
 * Load the index first, other explicit Markdown in name order, then automatic
 * notes. A file longer than `maxSourceBytes` (or unreadable) is
 * skipped from `files` but still participates in the metadata fingerprint.
 * Only memoryDigest(files, topics) can establish whether the loaded contents match.
 * @param options - snapshot options.
 * @param options.memoryDir - absolute project memory directory.
 * @param options.indexFile - index file name loaded first.
 * @param options.maxSourceBytes - largest source file allowed into `files`.
 * @param options.createDirectory - create the memory directory when missing.
 * @param options.previousFingerprint - last verified fingerprint for this project and visible digest.
 * @param options.signal - abort a pending topic listing.
 * @returns `{ files, topics, fingerprint, memoryDir, cacheable, indexName, autoName, autoBytes }`, or undefined on a safe cache hit.
 */
export async function loadMemorySnapshot({
	memoryDir,
	indexFile = DEFAULT_INDEX_FILE,
	maxSourceBytes = DEFAULT_MAX_SOURCE_BYTES,
	createDirectory = true,
	previousFingerprint,
	signal,
} = {}) {
	if (typeof memoryDir !== 'string' || memoryDir.length === 0) {
		throw new TypeError('loadMemorySnapshot: memoryDir must be a non-empty string');
	}
	const exists = await checkDirectory(memoryDir, createDirectory);
	const { candidates, hasTopics } = exists ? await listSnapshotCandidates(memoryDir) : { candidates: [] };
	const byName = new Map(candidates.map((candidate) => [candidate.name, candidate]));
	const names = [...byName.keys()].sort();
	async function actualName(expected) {
		if (byName.has(expected)) return expected;
		for (const name of names) {
			if (name.toLowerCase() === expected.toLowerCase() && await matchesMemoryFile(memoryDir, name, expected)) return name;
		}
	}
	const autoName = await actualName(AUTO_FILE);
	const configured = await actualName(indexFile);
	const indexName = configured === autoName ? undefined : configured;
	const orderedNames = names.filter(name => name !== indexName && name !== autoName);
	if (indexName) orderedNames.unshift(indexName);
	if (autoName) orderedNames.push(autoName);
	// Include file identity and change time so restoring mtime or replacing a
	// file with an equally sized one cannot reuse the old size/mtime shortcut.
	const metadata = orderedNames.map((name) => {
		const candidate = byName.get(name);
		return [name, candidate.size, ...candidate.version];
	});
	let topics = hasTopics ? await listTopicPaths(memoryDir, signal) : { paths: [], truncated: false };
	const catalog = topics;
	const fingerprint = sha1Hex(JSON.stringify(topics.paths.length || topics.truncated
		? [indexFile, metadata, topics] : [indexFile, metadata]));
	// A generated path outside the scanned names can disappear independently.
	let cacheable = !topics.truncated && candidates.every((candidate) => candidate.stable);
	if (cacheable && previousFingerprint === fingerprint) return undefined;
	const files = [];
	let autoBytes = 0;
	for (const name of orderedNames) {
		const candidate = byName.get(name);
		if (candidate.size > maxSourceBytes) continue;
		try {
			const bytes = await readRegularBytes(join(memoryDir, name), maxSourceBytes);
			if (bytes.length > maxSourceBytes) {
				cacheable = false;
				continue;
			}
			let content = decodeCappedUtf8(bytes, maxSourceBytes);
			if (name === indexName) {
				({ content, topics } = await resolveTopicLinks(memoryDir, content, topics, signal));
			} else if (name === autoName) {
				if (content.trim() === HEADER.trim()) continue;
				if (content.startsWith(HEADER) || content.startsWith(HEADER.trimEnd() + '\r\n')) {
					({ content, topics } = await resolveTopicLinks(memoryDir, content, topics, signal, catalog));
					// The on-disk limit includes any stale links hidden in this reminder.
					autoBytes = bytes.length;
				}
			}
			files.push({ name, content });
		} catch {
			signal?.throwIfAborted();
			// Retry a transiently unreadable or changing source next turn.
			cacheable = false;
		}
	}
	return { files, topics, fingerprint, memoryDir, cacheable, indexName, autoName, autoBytes };
}

/**
 * Compute the content digest of a loaded memory snapshot.
 * @param files - ordered `{ name, content }` snapshot entries.
 * @param topics - optional catalog of on-demand paths.
 * @returns SHA-1 hex digest of the visible entries and topic catalog.
 */
export function memoryDigest(files, topics) {
	const entries = Array.isArray(files) ? files : [];
	const pairs = entries.map(({ name, content }) => [name, content]);
	if (topics?.paths.length || topics?.truncated) pairs.push(['topics/', topics]);
	return sha1Hex(JSON.stringify(pairs));
}

/**
 * List one memory directory's immediate entries, sorted by name.
 * @param memoryDir - absolute directory to list.
 * @param scan - optional shared entry budget and cancellation signal for recursive search.
 * @returns entries shaped `{ name, kind, size?, mtimeMs? }`; symlinks skipped.
 */
export async function listMemoryEntries(memoryDir, scan) {
	if (typeof memoryDir !== 'string' || memoryDir.length === 0) {
		throw new TypeError('listMemoryEntries: memoryDir must be a non-empty string');
	}
	if (!await checkDirectory(memoryDir)) throw missingPathError(memoryDir, memoryDir);
	const entries = [];
	try {
		// Stream even very wide directories. Count a name when discovered,
		// before doing any per-entry I/O or growing the recursive search stack.
		for await (const dirent of await opendir(memoryDir)) {
			if (scan) {
				scan.signal?.throwIfAborted();
				if (!scan.remaining) {
					scan.truncated = true;
					break;
				}
				scan.remaining--;
			}
			const { name } = dirent;
			if (isInternalName(name) || dirent.isSymbolicLink()) continue;
			if (dirent.isDirectory()) {
				entries.push({ name, kind: 'directory' });
				continue;
			}
			// Search rechecks the path on read and needs no file metadata.
			if (scan && dirent.isFile()) {
				entries.push({ name, kind: 'file' });
				continue;
			}
			try {
				// Recheck unclassified entries on mounts without a reliable d_type.
				const stats = await lstat(join(memoryDir, name));
				if (stats.isDirectory()) entries.push({ name, kind: 'directory' });
				else if (stats.isFile()) entries.push({ name, kind: 'file', size: stats.size, mtimeMs: stats.mtimeMs });
			} catch (error) {
				if (!isAbsentError(error)) throw error;
			}
		}
	} catch (error) {
		if (isAbsentError(error)) throw missingPathError(memoryDir, memoryDir);
		throw error;
	}
	entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
	return entries;
}

/**
 * Read one model-requested memory path.
 *
 * Directory targets, including the memory root spelled as `/` or `/memories`,
 * return an immediate entry listing; file targets return UTF-8 text capped at
 * `maxBytes` bytes with a `truncated` flag.
 * @param memoryDir - absolute project memory directory.
 * @param requestedPath - model-supplied path.
 * @param options - read options.
 * @param options.maxBytes - maximum UTF-8 bytes returned for a file.
 * @param options.scan - optional directory traversal budget shared by all search reads.
 * @returns `{ kind: "directory", entries }` or `{ kind: "file", path, content, truncated }`.
 */
export async function readMemoryEntry(memoryDir, requestedPath, { maxBytes = DEFAULT_READ_MAX_BYTES, scan } = {}) {
	const target = resolveMemoryPath(memoryDir, requestedPath);
	const display = displayMemoryPath(memoryDir, target);
	await checkParents(memoryDir, target);
	const stats = await lstatOrThrow(memoryDir, target);
	if (stats.isSymbolicLink()) {
		throw new Error(`memory: "${display}" is a symbolic link; refusing to read it`);
	}
	if (stats.isDirectory()) {
		return { kind: 'directory', entries: await listMemoryEntries(target, scan) };
	}
	if (!stats.isFile()) {
		throw new Error(`memory: "${display}" is not a regular file; only files can be read`);
	}
	const limit = Number.isSafeInteger(maxBytes) && maxBytes >= 0 ? maxBytes : DEFAULT_READ_MAX_BYTES;
	const bytes = await readRegularBytes(target, limit);
	const truncated = bytes.length > limit;
	return {
		kind: 'file',
		path: display,
		content: decodeCappedUtf8(bytes, limit),
		truncated,
	};
}

/**
 * Create a new memory file, refusing to overwrite an existing path.
 * @param memoryDir - absolute project memory directory.
 * @param requestedPath - model-supplied path for the new file.
 * @param fileText - exact UTF-8 content; an empty string creates an empty file.
 * @param onEdit - observe the committed edit and relative path before unlocking.
 * @returns `{ path }` with the POSIX memory-relative path.
 */
export async function createMemoryFile(memoryDir, requestedPath, fileText, onEdit) {
	const target = resolveMemoryPath(memoryDir, requestedPath);
	const display = displayMemoryPath(memoryDir, target);
	if (target === memoryDir) {
		throw new Error('memory: path must name a file inside the project memory directory, not the memory directory itself');
	}
	assertText(fileText, 'file content');
	try {
		await mutate(memoryDir, target, async () => {
			await publishText(target, fileText, { exclusive: true });
			await onEdit?.({ before: '', after: fileText, start: 0, length: fileText.length }, display);
		}, true);
	} catch (error) {
		if (error !== null && typeof error === 'object' && (error.code === 'EEXIST' || error.code === 'EISDIR')) {
			throw new Error(`memory: file "${display}" already exists; use command "str_replace" or "insert"`);
		}
		throw error;
	}
	return { path: memoryRelativePath(memoryDir, target) };
}

/**
 * Replace the single occurrence of `oldStr` in an existing memory file.
 * @param memoryDir - absolute project memory directory.
 * @param requestedPath - model-supplied path to an existing file.
 * @param oldStr - exact non-empty text that must occur exactly once.
 * @param newStr - replacement text.
 * @param onEdit - optional observer of the exact committed revision and edit range.
 * @param config - optional project config for linked automatic topic cleanup.
 * @returns `{ path, replacements: 1 }`.
 */
export async function replaceInMemoryFile(memoryDir, requestedPath, oldStr, newStr, onEdit, config) {
	const target = resolveMemoryPath(memoryDir, requestedPath);
	const display = displayMemoryPath(memoryDir, target);
	if (target === memoryDir) {
		throw new Error('memory: path must name a file inside the project memory directory, not the memory directory itself');
	}
	assertText(oldStr, 'old_str');
	assertText(newStr, 'new_str');
	if (oldStr.length === 0) throw new Error('memory: old_str must not be empty');
	await editFile(memoryDir, target, (content) => {
		let count = 0;
		let searchFrom = 0;
		for (;;) {
			const found = content.indexOf(oldStr, searchFrom);
			if (found === -1) break;
			count += 1;
			searchFrom = found + oldStr.length;
		}
		if (count === 0) throw new Error(`memory: old_str was not found in "${display}"`);
		if (count > 1) {
			throw new Error(
				`memory: old_str occurs ${count} times in "${display}"; include more surrounding text so it occurs exactly once`,
			);
		}
		const index = content.indexOf(oldStr);
		return { updated: content.slice(0, index) + newStr + content.slice(index + oldStr.length),
			start: index, length: newStr.length };
	}, onEdit, config);
	return { path: display, replacements: 1 };
}

/**
 * Insert complete lines at a 0-based line index of an existing memory file.
 *
 * The index may equal the file's line count to append at the end. Preserve the
 * BOM and original line endings. An explicit final newline terminates the
 * inserted line and does not request an extra blank line.
 * @param memoryDir - absolute project memory directory.
 * @param requestedPath - model-supplied path to an existing file.
 * @param insertLine - safe integer line index from 0 through the line count.
 * @param insertText - text whose `\n`-separated lines are inserted.
 * @param onEdit - optional observer of the exact committed revision and edit range.
 * @returns `{ path, line }`.
 */
export async function insertInMemoryFile(memoryDir, requestedPath, insertLine, insertText, onEdit) {
	const target = resolveMemoryPath(memoryDir, requestedPath);
	const display = displayMemoryPath(memoryDir, target);
	if (target === memoryDir) {
		throw new Error('memory: path must name a file inside the project memory directory, not the memory directory itself');
	}
	if (!Number.isSafeInteger(insertLine) || insertLine < 0) {
		throw new Error('memory: insert_line must be a non-negative integer line index');
	}
	assertText(insertText, 'insert_text');
	await editFile(memoryDir, target, (content) => {
		const bom = content.startsWith('\uFEFF') ? 1 : 0;
		const body = content.slice(bom);
		const eol = /\r\n?|\n/u.exec(body)?.[0] ?? (insertText.includes('\r\n') ? '\r\n' : '\n');
		const lines = body.match(/[^\r\n]+(?:\r\n?|\n)?|\r\n?|\n/gu) ?? [];
		const lineCount = lines.length;
		if (insertLine > lineCount) {
			throw new Error(
				`memory: insert_line ${insertLine} is out of range for "${display}"; valid line indexes are 0 through ${lineCount}`,
			);
		}
		const offset = lines.slice(0, insertLine).reduce((n, line) => n + line.length, bom);
		const terminated = /[\r\n]$/u.test(body);
		const prefix = insertLine === lineCount && body && !terminated ? eol : '';
		let inserted = insertText.replace(/\r\n?|\n/gu, eol);
		if ((insertLine < lineCount || terminated) && !inserted.endsWith(eol)) inserted += eol;
		const updated = content.slice(0, offset) + prefix + inserted + content.slice(offset);
		return { updated, start: offset + prefix.length, length: inserted.length, insert: true };
	}, onEdit);
	return { path: display, line: insertLine };
}

/**
 * Delete an existing memory file and retire unreferenced generated topics.
 * @param memoryDir - absolute project memory directory.
 * @param requestedPath - model-supplied path to an existing file.
 * @param config - optional project config for linked automatic topic cleanup.
 * @param onDelete - invalidate project state before releasing the write lock.
 * @returns `{ path }`.
 */
export async function deleteMemoryFile(memoryDir, requestedPath, config, onDelete) {
	const target = resolveMemoryPath(memoryDir, requestedPath);
	const display = displayMemoryPath(memoryDir, target);
	if (target === memoryDir) {
		throw new Error('memory: path must name a file inside the project memory directory, not the memory directory itself');
	}
	await mutate(memoryDir, target, async () => {
		await assertExistingRegularFile(memoryDir, target, 'delete', 'deleted');
		const cleanup = await topicCleanup(memoryDir, target, config);
		await unlink(target);
		await cleanup?.();
		onDelete?.();
	});
	return { path: display };
}

/**
 * Rename or move a memory file, creating the destination parent directory.
 * @param memoryDir - absolute project memory directory.
 * @param oldPath - model-supplied path of an existing file.
 * @param newPath - model-supplied destination path that must not exist.
 * @param onEdit - observe the destination without an edit range before unlocking.
 * @returns `{ from, to }` POSIX memory-relative paths.
 */
export async function renameMemoryFile(memoryDir, oldPath, newPath, onEdit) {
	const from = resolveMemoryPath(memoryDir, oldPath);
	const to = resolveMemoryPath(memoryDir, newPath);
	const fromDisplay = displayMemoryPath(memoryDir, from);
	const toDisplay = displayMemoryPath(memoryDir, to);
	if (from === memoryDir) {
		throw new Error('memory: source path must name a file inside the project memory directory, not the memory directory itself');
	}
	if (to === memoryDir) {
		throw new Error(
			'memory: destination path must name a file inside the project memory directory, not the memory directory itself',
		);
	}
	await mutate(memoryDir, from, async () => {
		await assertExistingRegularFile(memoryDir, from, 'rename', 'renamed');
		await checkParents(memoryDir, to, true);
		if (await statIfPresent(to)) {
			throw new Error(`memory: cannot rename to "${toDisplay}": destination already exists`);
		}
		await rename(from, to);
		await onEdit?.(undefined, toDisplay);
	});
	return { from: fromDisplay, to: toDisplay };
}
