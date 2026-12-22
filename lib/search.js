/** Search only validated formal rows provided by the host. */
import { setImmediate as yieldToHost } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import { truncateUtf8 } from './render.js';

const MAX_MATCHES = 100;

function excerpt(line, index) {
	let start = Math.max(0, index - 80);
	if (start > 0 && /[\uDC00-\uDFFF]/u.test(line[start])) start++;
	const text = truncateUtf8(line.slice(start, index + 512), 512);
	return (start ? '…' : '') + text + (start + text.length < line.length ? '…' : '');
}

/** A pathological model-supplied regexp must never block the Host event loop. */
export async function scanLines({ rows, pattern }, signal) {
	const matches = [];
	let bytes = 0, consumed = 0;
	for (const [path, number, line] of rows) {
		if (consumed % 2048 === 0) {
			signal?.throwIfAborted();
			await yieldToHost();
		}
		const index = line.search(pattern);
		if (index >= 0) {
			const match = path + ':' + number + ': ' + excerpt(line, index);
			bytes += Buffer.byteLength(match) + 1;
			if (matches.length >= MAX_MATCHES || bytes > 65000) break;
			matches.push(match);
		}
		consumed++;
	}
	return { matches, consumed };
}

export async function searchRegex(options, signal) {
	signal?.throwIfAborted();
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
