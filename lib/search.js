/** Read-only Markdown search. Reuse the tool's path and file-handle guards. */
import { setImmediate as yieldToHost } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import { memoryPathParts } from './paths.js';
import { isAbsentError, readMemoryEntry } from './store.js';
import { truncateUtf8 } from './render.js';

const MAX_MATCHES = 100;
const MAX_ENTRIES = 4096;
const MAX_SCAN_BYTES = 16 * 1024 * 1024;

function excerpt(line, index) {
	let start = Math.max(0, index - 80);
	if (start > 0 && /[\uDC00-\uDFFF]/u.test(line[start])) start++;
	const text = truncateUtf8(line.slice(start, index + 512), 512);
	return (start ? '…' : '') + text + (start + text.length < line.length ? '…' : '');
}

/** Called on the Host for literals, and only in an interruptible worker for regular expressions. */
export async function searchFiles({ memoryDir, path, pattern }, signal) {
	let remaining = MAX_SCAN_BYTES;
	const scan = { remaining: MAX_ENTRIES - 1, truncated: false, signal };
	const matches = [];
	const stack = [path];
	while (stack.length) {
		signal?.throwIfAborted();
		if (!remaining) return { matches, truncated: true };
		const current = stack.pop();
		let entry;
		try {
			entry = await readMemoryEntry(memoryDir, current, { maxBytes: /\.md$/iu.test(current) ? remaining : 0, scan });
		} catch (error) {
			// A child may disappear after enumeration. Never hide an invalid
			// explicit target, a link substitution or an access failure.
			signal?.throwIfAborted();
			if (current !== path && isAbsentError(error)) continue;
			throw error;
		}
		signal?.throwIfAborted();
		if (entry.kind === 'directory') {
			for (const child of entry.entries.reverse()) {
				if (child.kind === 'file' && !/\.md$/iu.test(child.name)) continue;
				if (/[\\\r\n]/u.test(child.name)) continue;
				stack.push(current ? current + '/' + child.name : child.name);
			}
			continue;
		}
		if (!/\.md$/iu.test(entry.path)) throw new Error('memory: search requires a Markdown file or directory');
		remaining -= Math.min(remaining, Buffer.byteLength(entry.content));
		let number = 0;
		for (const match of entry.content.matchAll(/[^\r\n]+(?:\r\n?|\n)?|\r\n?|\n/gu)) {
			number++;
			if (number % 8192 === 0) {
				await yieldToHost();
				signal?.throwIfAborted();
			}
			const line = match[0].replace(/[\r\n]+$/u, '');
			const index = line.search(pattern);
			if (index < 0) continue;
			if (matches.length === MAX_MATCHES) return { matches, truncated: true };
			matches.push(`${entry.path}:${number}: ${excerpt(line, index)}`);
		}
		if (entry.truncated) return { matches, truncated: true };
	}
	return { matches, truncated: scan.truncated };
}

/** A pathological model-supplied regexp must never block the Host event loop. */
async function searchRegex(options, signal) {
	const worker = new Worker(new URL('./search-worker.js', import.meta.url), {
		workerData: options, execArgv: [],
		resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16 },
	});
	const result = Promise.withResolvers();
	const abort = () => result.reject(signal.reason);
	const timer = setTimeout(() => result.reject(new Error('memory: regular expression search timed out')), 2000);
	try {
		signal?.addEventListener('abort', abort, { once: true });
		worker.once('message', result.resolve);
		worker.once('error', result.reject);
		worker.once('exit', () => result.reject(new Error('memory: search stopped before completion')));
		return await result.promise;
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener('abort', abort);
		await worker.terminate();
	}
}

export async function searchMemory(memoryDir, requestedPath, { query, regex = false }, signal) {
	if (typeof query !== 'string' || !query.trim() || /[\r\n]/u.test(query) || Buffer.byteLength(query) > 512) {
		throw new Error('memory: search requires a non-empty, single-line query of at most 512 bytes');
	}
	if (typeof regex !== 'boolean') throw new Error('memory: regex must be a boolean');
	signal?.throwIfAborted();
	const path = memoryPathParts(requestedPath).join('/');
	const source = regex ? query : RegExp.escape(query);
	let pattern;
	try {
		pattern = new RegExp(source, 'iu');
	} catch {
		throw new Error('memory: invalid regular expression');
	}
	if (!memoryDir) {
		if (path) throw new Error(`memory: "${path}" does not exist; use command "view" with path "/" to list files`);
		return { matches: [], truncated: false };
	}
	const options = { memoryDir, path, pattern };
	return regex ? searchRegex(options, signal) : searchFiles(options, signal);
}
