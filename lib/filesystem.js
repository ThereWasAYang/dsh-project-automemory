/** Shared filesystem guards for the project registry and the memory store. */
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, readdir, rename, rmdir, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const LOCK = '.dsh-automemory.lock';
const EMPTY_LOCK_GRACE_MS = 5000;
const TEMP_PREFIX = '.dsh-automemory-tmp-';
const pendingWriters = new Map();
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

function transientWindowsError(error) {
	return process.platform === 'win32' && ['EPERM', 'EACCES', 'EBUSY'].includes(error.code);
}

/** Retry just the filesystem operation, never the caller's mutation. */
export async function retryWindows(operation, retryable = transientWindowsError) {
	for (let attempt = 0; ; attempt++) {
		try {
			return await operation();
		} catch (error) {
			if (process.platform !== 'win32' || !retryable(error) || attempt >= 4) throw error;
			await delay(10 * 2 ** attempt);
		}
	}
}

async function writeNew(path, content, mode) {
	const file = await open(path, 'wx', mode);
	let opened;
	try {
		// close() can report a delayed write error after invalidating the handle.
		opened = await file.stat({ bigint: true });
		await file.writeFile(content, 'utf8');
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
export async function publishText(path, content, { exclusive = false, mode = 0o600 } = {}) {
	const temp = join(dirname(path), TEMP_PREFIX + randomUUID());
	await writeNew(temp, content, mode);
	let moved = false;
	try {
		if (exclusive) {
			try {
				await retryWindows(() => link(temp, path), error => error.code === 'EBUSY');
			} catch (error) {
				// Some sandboxes, network shares and filesystems forbid hard links.
				// Writers already hold the directory lock. Keep create-if-absent semantics.
				if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EACCES'].includes(error.code)) throw error;
				await writeNew(path, content, mode);
			}
		} else {
			await retryWindows(() => rename(temp, path));
			moved = true;
		}
	} finally {
		if (!moved) await retryWindows(() => unlink(temp)).catch(() => {});
	}
}

function sameDirectory(before, after) {
	if (!after?.isDirectory() || before.dev !== after.dev || before.ino !== after.ino) return false;
	// Mounts without a creation timestamp can report ctime for birthtime,
	// which then changes when the marker is created or removed.
	return before.birthtimeNs === after.birthtimeNs
		|| (before.birthtimeNs === before.ctimeNs && after.birthtimeNs === after.ctimeNs);
}

async function removeEmptyLock(lock, identity) {
	await retryWindows(async () => {
		// A delayed release must not remove the next owner's empty directory.
		if (sameDirectory(identity, await statIfPresent(lock, { bigint: true }))) await rmdir(lock);
	}, error => transientWindowsError(error) || error.code === 'ENOTEMPTY');
}

function abandonedMarker(lock, name) {
	const match = /^([1-9]\d{0,9})-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.exec(name);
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
		const names = await readdir(lock);
		if (!names.length) {
			if (!empty || !sameDirectory(empty.identity, identity) || empty.identity.mtimeNs !== identity.mtimeNs) {
				return { identity, since: performance.now() };
			}
			if (performance.now() - empty.since < EMPTY_LOCK_GRACE_MS) return empty;
			await removeEmptyLock(lock, identity);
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
		await removeEmptyLock(lock, identity);
	} catch (error) {
		if (transientWindowsError(error)) return empty;
		if (!['ENOENT', 'ENOTEMPTY'].includes(error.code)) throw error;
	}
}

/** Serialize writers from different processes. Never retry the actual mutation. */
async function withProcessLock(directory, operation) {
	const lock = join(directory, LOCK);
	const name = `${process.pid}-${randomUUID()}`;
	const marker = join(lock, name);
	const deadline = performance.now() + 10000;
	let attempts = 0, empty;
	for (;;) {
		try {
			await mkdir(lock, { mode: 0o700 });
			releasedMarkers.delete(lock);
			break;
		} catch (error) {
			if (error.code !== 'EEXIST' && !transientWindowsError(error)) throw error;
			if (performance.now() >= deadline) throw new Error(`memory: timed out waiting for "${lock}"`, { cause: error });
			// Avoid opening a live lock directory on every contention retry.
			if (error.code === 'EEXIST' && ++attempts % 10 === 0) empty = await recoverAbandonedLock(lock, empty);
			await delay(5 + Math.random() * 20);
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
		const names = await readdir(lock);
		if (names.length !== 1 || names[0] !== name
			|| !sameDirectory(identity, await statIfPresent(lock, { bigint: true }))) {
			throw new Error('memory: lock ownership changed');
		}
		owned = true;
		return await operation();
	} finally {
		// Preserve the operation's result on both success and failure. Only
		// the verified owner may remove the directory, and only if still empty.
		if (marked) {
			try {
				await retryWindows(() => unlink(marker));
				if (owned) await removeEmptyLock(lock, identity).catch(() => {});
			} catch (error) {
				if (error.code !== 'ENOENT') releasedMarkers.set(lock, name);
			}
		}
	}
}

/** Queue same-process writes so only one waiter per directory competes on disk. */
export async function withDirectoryLock(directory, operation) {
	const previous = pendingWriters.get(directory) ?? Promise.resolve();
	const acquire = () => withProcessLock(directory, operation);
	// Each caller receives its own result. A failed write must not block the next.
	const current = previous.then(acquire, acquire);
	pendingWriters.set(directory, current);
	try {
		return await current;
	} finally {
		if (pendingWriters.get(directory) === current) pendingWriters.delete(directory);
	}
}
