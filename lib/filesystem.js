/** Shared filesystem guards for the project registry and the memory store. */
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, readdir, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const LOCK = '.dsh-automemory.lock';
const TEMP_PREFIX = '.dsh-automemory-tmp-';
const pendingWriters = new Map();

export function isInternalName(name) {
	const lower = name.toLowerCase();
	return lower === LOCK || lower.startsWith(TEMP_PREFIX);
}

export async function statIfPresent(path) {
	try {
		return await lstat(path);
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
	if (!stats.isDirectory()) throw new Error(`memory: "${path}" is not a directory`);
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

/** Stage the complete contents on the same filesystem. A new name must never overwrite a file. */
export async function publishText(path, content, { exclusive = false, mode = 0o600 } = {}) {
	const temp = join(dirname(path), TEMP_PREFIX + randomUUID());
	const file = await open(temp, 'wx', mode);
	let moved = false;
	try {
		try {
			await file.writeFile(content, 'utf8');
		} finally {
			await file.close();
		}
		if (exclusive) {
			await link(temp, path);
		} else {
			await rename(temp, path);
			moved = true;
		}
	} finally {
		if (!moved) await unlink(temp);
	}
}

// Windows can briefly deny access while the previous owner removes the
// directory. Only treat this as contention during lock acquisition.
function isPendingLockRemoval(error) {
	return process.platform === 'win32' && ['EPERM', 'EACCES', 'EBUSY'].includes(error.code);
}

// Only remove the unique marker of a process known to have exited. A slow
// writer must never lose its lock just because an arbitrary timeout elapsed.
async function recoverAbandonedLock(lock) {
	try {
		if (!await checkDirectory(lock)) return;
		const names = await readdir(lock);
		if (names.length !== 1) return;
		const match = /^(\d+)-[0-9a-f-]{36}$/u.exec(names[0]);
		if (!match) return;
		try {
			process.kill(Number(match[1]), 0);
			return;
		} catch (error) {
			if (error.code !== 'ESRCH') return;
		}
		await unlink(join(lock, names[0]));
		await rmdir(lock);
	} catch (error) {
		if (error.code !== 'ENOENT' && !isPendingLockRemoval(error)) throw error;
	}
}

/** Serialize writers from different processes. Never retry the actual mutation. */
async function withProcessLock(directory, operation) {
	const lock = join(directory, LOCK);
	const marker = join(lock, `${process.pid}-${randomUUID()}`);
	const deadline = Date.now() + 10000;
	let attempts = 0;
	for (;;) {
		try {
			await mkdir(lock, { mode: 0o700 });
			break;
		} catch (error) {
			if (error.code !== 'EEXIST' && !isPendingLockRemoval(error)) throw error;
			if (Date.now() >= deadline) throw new Error(`memory: timed out waiting for "${lock}"`, { cause: error });
			// Avoid opening a live lock directory on every contention retry.
			if (error.code === 'EEXIST' && ++attempts % 10 === 0) await recoverAbandonedLock(lock);
			await delay(5 + Math.random() * 20);
		}
	}
	try {
		await writeFile(marker, '', { flag: 'wx', mode: 0o600 });
		try {
			return await operation();
		} finally {
			await unlink(marker);
		}
	} finally {
		await rmdir(lock);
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
