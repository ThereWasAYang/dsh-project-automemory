/** Shared filesystem guards for the project registry and the memory store. */
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, readdir, rename, rmdir, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const LOCK = '.dsh-automemory.lock';
const EMPTY_LOCK_GRACE_MS = 5000;
export const MIGRATION_WAIT_MS = 120000;
const TEMP_PREFIX = '.dsh-automemory-tmp-';
const pendingWriters = new Map();
const backgroundWriters = new Set();
const busy = () => Object.assign(Error('memory: writer busy'), { code: 'EBUSY', backgroundContention: true });
// A failed unlink must not make the next request wait for its own PID to exit.
const releasedMarkers = new Map();

export function isInternalName(name) {
	const lower = name.toLowerCase();
	return lower === LOCK || lower.startsWith(TEMP_PREFIX);
}

export async function statIfPresent(path, options) {
	try {
		return await lstat(path, options);
	} catch (error) {
		if (error.code === 'ENOENT') return undefined;
		throw error;
	}
}

/** Check a single component before descending into it, including Windows junctions. */
export async function checkDirectory(path, create = false) {
	let stats = await statIfPresent(path);
	if (!stats && create) {
		// Recreate missing parents without passing a whole unchecked path to recursive mkdir.
		const parent = dirname(path);
		if (parent !== path) await checkDirectory(parent, true);
		try {
			await mkdir(path, { mode: 0o700 });
		} catch (error) {
			if (error.code !== 'EEXIST') throw error;
		}
		stats = await lstat(path);
	}
	if (!stats) return false;
	if (stats.isSymbolicLink()) throw new Error(`memory: refusing symbolic link directory "${path}"`);
	if (!stats.isDirectory()) throw Object.assign(new Error(`memory: "${path}" is not a directory`), { code: 'ENOTDIR' });
	return true;
}

/** Read through a verified handle. Read one extra byte to detect truncation. */
export async function readRegularBytes(path, limit = Infinity) {
	const before = await lstat(path, { bigint: true });
	if (!before.isFile()) throw new Error(`memory: "${path}" is not a regular file`);
	const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
	try {
		const opened = await file.stat({ bigint: true });
		if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) {
			throw new Error(`memory: "${path}" changed while opening, please retry`);
		}
		if (limit === Infinity) return await file.readFile();
		const bytes = Buffer.allocUnsafe(Math.min(Number(opened.size), Math.trunc(limit) + 1));
		let offset = 0;
		while (offset < bytes.length) {
			const { bytesRead } = await file.read(bytes, offset, bytes.length - offset);
			if (bytesRead === 0) break;
			offset += bytesRead;
		}
		return bytes.subarray(0, offset);
	} finally {
		await file.close();
	}
}

// macOS creates AppleDouble metadata alongside files on exFAT and some
// shares, including a second filename inside a newly acquired lock. An
// ordinary dotfile, unpaired entry or link must still be checked normally.
const appleDouble = Buffer.from('00051607000200004d6163204f5320582020202020202020', 'hex');
async function macMetadata(path) {
	const info = await statIfPresent(path);
	if (!info?.isFile() || info.nlink !== 1 || info.size < 50) return false;
	const header = await readRegularBytes(path, 50);
	// Mac OS X v2 layout with Finder info and a resource fork. Leave
	// malformed, truncated and unfamiliar files in the original file set.
	if (header.length < 50 || !header.subarray(0, 24).equals(appleDouble) || header.readUInt16BE(24) !== 2)
		return false;
	const finder = header.readUInt32BE(30),
		resource = header.readUInt32BE(42);
	return (
		header.readUInt32BE(26) === 9 &&
		header.readUInt32BE(38) === 2 &&
		finder === 50 &&
		finder + header.readUInt32BE(34) <= resource &&
		resource + header.readUInt32BE(46) <= info.size
	);
}

export async function dataEntries(directory, options) {
	const entries = await readdir(directory, options);
	if (process.platform !== 'darwin') return entries;
	const entryName = (entry) => (typeof entry === 'string' ? entry : entry.name);
	if (!entries.some((entry) => entryName(entry).startsWith('._'))) return entries;
	const names = new Set(entries.map(entryName));
	const data = [];
	for (const entry of entries) {
		const name = entryName(entry);
		if (name.startsWith('._') && names.has(name.slice(2)) && (await macMetadata(join(directory, name)))) continue;
		data.push(entry);
	}
	return data;
}

function transientWindowsError(error) {
	return process.platform === 'win32' && ['EPERM', 'EACCES', 'EBUSY'].includes(error.code);
}

/** Retry just the filesystem operation, never the caller's mutation. */
export async function retryWindows(operation, retryable = transientWindowsError, { retries = 4, signal } = {}) {
	for (let attempt = 0; ; attempt++) {
		signal?.throwIfAborted();
		try {
			return await operation();
		} catch (error) {
			if (process.platform !== 'win32' || !retryable(error) || attempt >= retries) throw error;
			await delay(Math.min(200, 10 * 2 ** attempt), undefined, { signal });
		}
	}
}

// Windows may hold a replacement or journal open for over a second. Cap
// each wait at 200 ms and total backoff at 2510 ms per operation. Cancellation
// only applies before publication of the committed transaction.
export function retryPublication(operation, signal) {
	return retryWindows(operation, transientWindowsError, { retries: 16, signal });
}

async function writeNew(path, content, mode, durable = false) {
	const file = await open(path, 'wx', mode);
	let opened;
	try {
		// close() can report a delayed write error after invalidating the handle.
		opened = await file.stat({ bigint: true });
		// Do not allocate another complete UTF-8 copy of a large index or
		// journal. Each write continues at the open handle's current offset.
		const size = 32768;
		if (typeof content === 'string' && content.length > size) {
			let start = 0;
			while (start < content.length) {
				let end = Math.min(start + size, content.length);
				if (end < content.length && /[\uD800-\uDBFF]/u.test(content[end - 1])) end--;
				await file.writeFile(content.slice(start, end), 'utf8');
				start = end;
			}
		} else await file.writeFile(content, 'utf8');
		if (durable) await file.sync();
		await file.close();
	} catch (error) {
		// Only clean up a file we created. In particular, never remove an
		// existing destination or an external editor's replacement.
		await file.close().catch(() => {});
		if (opened) {
			await retryWindows(async () => {
				const current = await lstat(path, { bigint: true });
				if (current.dev === opened.dev && current.ino === opened.ino) await unlink(path);
			}).catch(() => {});
		}
		throw error;
	}
}

/** Stage the complete contents on the same filesystem. A new name must never overwrite a file. */
export async function publishText(path, content, { exclusive = false, mode = 0o600, durable = false, stage, verify, signal } = {}) {
	const temp = join(dirname(path), TEMP_PREFIX + (stage ?? randomUUID()));
	await writeNew(temp, content, mode, durable);
	let moved = false;
	try {
		if (exclusive) {
			try {
				await retryWindows(() => link(temp, path));
			} catch (error) {
				// Some sandboxes, network shares and filesystems forbid hard links.
				// Writers already hold the directory lock. Keep create-if-absent semantics.
				if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EACCES'].includes(error.code)) throw error;
				await writeNew(path, content, mode, durable);
			}
		} else {
			await retryPublication(async () => {
				await verify?.();
				signal?.throwIfAborted();
				return rename(temp, path);
			}, signal);
			moved = true;
		}
	} finally {
		if (!moved) await retryWindows(() => unlink(temp)).catch(() => {});
	}
}

/** With the parent locked, expose a new directory and its sole file in
 * one rename. An interrupted writer leaves only an ignored staging folder.
 * In particular a project identity must never have two hard links. */
export async function publishNewDirectory(path, name, content, { verify, signal } = {}) {
	const parent = dirname(path);
	const staging = join(parent, TEMP_PREFIX + randomUUID());
	const file = join(staging, name);
	signal?.throwIfAborted();
	await mkdir(staging, { mode: 0o700 });
	const dir = await lstat(staging, { bigint: true });
	let staged, moved = false;
	async function intact() {
		if (!sameDirectory(dir, await statIfPresent(staging, { bigint: true }))) return false;
		const now = await statIfPresent(file, { bigint: true });
		return now?.isFile() && now.nlink === 1n && now.dev === staged.dev &&
			now.ino === staged.ino && now.ctimeNs === staged.ctimeNs && now.size === staged.size;
	}
	try {
		await writeNew(file, content, 0o600, true);
		staged = await lstat(file, { bigint: true });
		await syncDirectory(staging);
		await retryPublication(async () => {
			await verify?.();
			if (!(await intact()) || await statIfPresent(path)) throw Error('memory: directory changed');
			signal?.throwIfAborted();
			return rename(staging, path);
		}, signal);
		moved = true;
		await syncDirectory(parent);
	} finally {
		// Never recursively remove a directory that may have been edited.
		if (!moved) {
			if (staged && await intact().catch(() => false)) await unlink(file).catch(() => {});
			await removeEmptyDirectory(staging, dir).catch(() => {});
		}
	}
}

function sameDirectory(before, after) {
	if (!after?.isDirectory() || before.dev !== after.dev || before.ino !== after.ino) return false;
	// Mounts without a creation timestamp can report ctime for birthtime,
	// which then changes when the marker is created or removed.
	return before.birthtimeNs === after.birthtimeNs
		|| (before.birthtimeNs === before.ctimeNs && after.birthtimeNs === after.ctimeNs);
}

async function removeEmptyDirectory(directory, identity) {
	await retryWindows(async () => {
		// A delayed release must not remove the next owner's empty directory.
		if (sameDirectory(identity, await statIfPresent(directory, { bigint: true }))) await rmdir(directory);
	}, error => transientWindowsError(error) || error.code === 'ENOTEMPTY');
}

function abandonedMarker(lock, name) {
	const match = /^(?:dream-)?([1-9]\d{0,9})-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.exec(name);
	if (!match) return false;
	if (releasedMarkers.get(lock) === name) return true;
	try {
		process.kill(Number(match[1]), 0);
		return false;
	} catch (error) {
		return error.code === 'ESRCH';
	}
}

// Only a continuously empty directory can age out. Measure elapsed time on
// this machine so a file server's clock skew cannot expire a fresh lock.
async function recoverAbandonedLock(lock, empty) {
	try {
		const identity = await lstat(lock, { bigint: true });
		if (!identity.isDirectory()) throw new Error('memory: invalid lock directory');
		const names = await dataEntries(lock);
		if (!names.length) {
			if (!empty || !sameDirectory(empty.identity, identity) || empty.identity.mtimeNs !== identity.mtimeNs) {
				return { identity, since: performance.now() };
			}
			if (performance.now() - empty.since < EMPTY_LOCK_GRACE_MS) return empty;
			await removeEmptyDirectory(lock, identity);
			return;
		}
		// A suspended writer may have left a second marker. Never reap a
		// mixed directory containing any unknown or potentially live owner.
		empty = undefined;
		if (!names.every(name => abandonedMarker(lock, name))) return;
		for (const name of names) {
			await unlink(join(lock, name));
			if (releasedMarkers.get(lock) === name) releasedMarkers.delete(lock);
		}
		await removeEmptyDirectory(lock, identity);
	} catch (error) {
		if (transientWindowsError(error)) return empty;
		if (!['ENOENT', 'ENOTEMPTY'].includes(error.code)) throw error;
	}
}

/** Serialize writers from different processes. Never retry the actual mutation. */
async function withProcessLock(directory, operation, signal, waitMs, background = false) {
	const lock = join(directory, LOCK);
	const name = (background ? 'dream-' : '') + `${process.pid}-${randomUUID()}`;
	const marker = join(lock, name);
	const deadline = performance.now() + waitMs;
	let attempts = 0, empty;
	for (;;) {
		signal?.throwIfAborted();
		try {
			await mkdir(lock, { mode: 0o700 });
			releasedMarkers.delete(lock);
			break;
		} catch (error) {
			if (error.code !== 'EEXIST' && !transientWindowsError(error)) throw error;
			if (background) throw busy();
			if (performance.now() >= deadline) {
				const timeout = new Error(`memory: timed out waiting for "${lock}"`, { cause: error });
				timeout.code = 'ETIMEDOUT';
				throw timeout;
			}
			// Avoid opening a live lock directory on every contention retry.
			if (error.code === 'EEXIST') {
				if (++attempts <= 3 || attempts % 10 === 0) {
					const names = await readdir(lock).catch(() => []);
					if (names.some(n => n.startsWith('dream-') && !abandonedMarker(lock, n))) throw busy();
				}
				if (attempts % 10 === 0) empty = await recoverAbandonedLock(lock, empty);
			}
			await delay(5 + Math.random() * 20, undefined, { signal: signal ?? undefined });
		}
	}
	const identity = await lstat(lock, { bigint: true });
	if (!identity.isDirectory()) throw new Error('memory: invalid lock directory');
	let marked = false, owned = false;
	try {
		const handle = await open(marker, 'wx', 0o600);
		marked = true;
		await handle.close();
		// A process suspended before creating its marker may wake up in a
		// replacement directory. Never enter another writer's critical section.
		const names = await dataEntries(lock);
		if (names.length !== 1 || names[0] !== name
			|| !sameDirectory(identity, await statIfPresent(lock, { bigint: true }))) {
			throw new Error('memory: lock ownership changed');
		}
		owned = true;
		signal?.throwIfAborted();
		return await operation();
	} finally {
		// Preserve the operation's result on both success and failure. Only
		// the verified owner may remove the directory, and only if still empty.
		if (marked) {
			try {
				await retryWindows(() => unlink(marker));
				if (owned) await removeEmptyDirectory(lock, identity).catch(() => {});
			} catch (error) {
				if (error.code !== 'ENOENT') releasedMarkers.set(lock, name);
			}
		}
	}
}

/** Reserve without joining the foreground promise chain, even for one tick. */
export async function tryDirectoryLock(directory, operation, signal) {
	signal?.throwIfAborted();
	if (pendingWriters.has(directory) || backgroundWriters.has(directory)) throw busy();
	backgroundWriters.add(directory);
	try { return await withProcessLock(directory, operation, signal, 0, true); }
	finally { backgroundWriters.delete(directory); }
}

/** Queue same-process writes so only one waiter per directory competes on disk. */
export async function withDirectoryLock(directory, operation, signal, waitMs = 10000) {
	signal?.throwIfAborted();
	if (backgroundWriters.has(directory)) throw busy();
	const previous = pendingWriters.get(directory) ?? Promise.resolve();
	const cancelled = signal && Promise.withResolvers();
	const abort = () => cancelled.reject(signal.reason);
	signal?.addEventListener('abort', abort, { once: true });
	const acquire = () => {
		// Only the queue wait may finish early. An operation that has
		// crossed its commit point must return its actual outcome.
		signal?.removeEventListener('abort', abort);
		return withProcessLock(directory, operation, signal, waitMs);
	};
	// Each caller receives its own result. A failed write must not block the next.
	const current = previous.then(acquire, acquire);
	pendingWriters.set(directory, current);
	const cleanup = () => {
		if (pendingWriters.get(directory) === current) pendingWriters.delete(directory);
	};
	current.then(cleanup, cleanup);
	return signal ? Promise.race([current, cancelled.promise]) : current;
}

// fsync on the staged file alone does not persist a rename. Windows does
// not support opening a directory this way.
export async function syncDirectory(path) {
	if (process.platform === 'win32') return;
	const fd = await open(path, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0));
	try {
		await fd.sync();
	} catch (error) {
		if (!['EINVAL', 'ENOTSUP', 'EOPNOTSUPP'].includes(error.code)) throw error;
	} finally {
		await fd.close();
	}
}
