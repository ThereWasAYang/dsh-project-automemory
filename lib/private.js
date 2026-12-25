/** Private per-owner metadata. Never accept a directory or filename from HTTP. */
import { lstat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { checkDirectory, readRegularBytes } from './filesystem.js';

export function checkOwner(stat, mask = 0o077) {
	if (process.getuid && (stat.uid !== process.getuid() || (stat.mode & mask))) throw Error('unsafe permissions');
	return stat;
}

export async function privateDirectory(base, ...parts) {
	if (!isAbsolute(base) || /^[/\\]{2}/u.test(base) || !await checkDirectory(base)) throw Error('unsafe home');
	checkOwner(await lstat(base), 0o022);
	for (const name of parts) {
		if (!/^[a-zA-Z0-9._-]+$/u.test(name) || name === '.' || name === '..') throw Error('invalid directory');
		base = join(base, name);
		await checkDirectory(base, true);
		checkOwner(await lstat(base));
	}
	return base;
}

export async function privateFile(file) {
	const stat = checkOwner(await lstat(file));
	if (!stat.isFile() || stat.nlink !== 1) throw Error('unsafe private file');
	return stat;
}

export async function privateBytes(file, limit) {
	const inspect = async () => {
		const stat = await lstat(file, { bigint: true });
		// An atomic rename can detach the old inode while lstat is in flight.
		// Discard it so schedule readers can revalidate the replacement once.
		if (stat.isFile() && stat.nlink === 0n) throw Error('concurrent change');
		if (!stat.isFile() || stat.nlink !== 1n) throw Error('unsafe private file');
		checkOwner({ uid: Number(stat.uid), mode: Number(stat.mode) });
		return stat;
	};
	const before = await inspect();
	if (before.size > limit) throw Error('oversized file');
	const data = await readRegularBytes(file, limit);
	const after = await inspect();
	if (BigInt(data.length) !== before.size || before.ino !== after.ino || before.dev !== after.dev || before.ctimeNs !== after.ctimeNs)
		throw Error('concurrent change');
	return data;
}

export async function metadata(home, ...parts) {
	return privateDirectory(home, '.project-memory', ...parts);
}

export function alive(pid) {
	if (!Number.isSafeInteger(pid) || pid < 1) return true;
	try { process.kill(pid, 0); return true; }
	catch (error) { return error.code !== 'ESRCH'; }
}
