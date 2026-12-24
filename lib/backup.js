/** A narrowly defined ZIP32 / STORE archive. Nothing here extracts an
 * untrusted path. Verify against the independently captured source manifest,
 * including both headers, every body, the directory offsets and the trailer. */
import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { isUtf8 } from 'node:buffer';
import { copyFile, link, lstat, open, readdir, statfs, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { crc32 } from 'node:zlib';
import { checkDirectory, dataEntries, isInternalName, retryWindows, syncDirectory } from './filesystem.js';
import { inspectSource, PanelError } from './memory-write.js';
import { invalidWindowsName, STORED_TYPES } from './paths.js';
import { projectName, shortName } from './identity.js';

const ZIP_NAME = /^memory-v0\.7\.0-(\d{8}T\d{6}Z)-([a-f0-9]{12})\.zip$/u;
const ROLLBACK_NAME = /^memory-v0\.8\.0-rollback-(\d{8}T\d{6}Z)-([a-f0-9]{12})\.zip$/u;
const LOCAL_BYTES = 30;
const MAX_BYTES = 512 * 1024 * 1024;
const MAX_FILES = 16384;
// Converting up to 10,000 facts adds category files, expanded descriptions,
// metadata and a second index. A valid legacy input must still fit in its
// immediate rollback archive. Both generations stay well inside ZIP32.
const ROLLBACK_FILES = 32768;
const ROLLBACK_BYTES = MAX_BYTES + 64 * 1024 * 1024;
const SYSTEM = /^(?:\.DS_Store|Thumbs\.db|desktop\.ini)$/iu;
const sha = () => createHash('sha256');
const fail = (code = 'backup-invalid') => {
	throw new PanelError(code);
};
const fileMode = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
const pathKey = (name) => name.normalize('NFC').toUpperCase();

export function backupKey(root) {
	const slug = basename(root).normalize('NFC');
	if (!projectName(slug) || basename(dirname(root)) !== 'projects') fail('migration-owner');
	// Preserve every existing ASCII backup name, including the long variant.
	return slug.length > 48 ? shortName(slug, 33, 120) + '-' + sha().update(slug).digest('hex').slice(0, 14) : slug;
}

// Only derive locations from a verified host project. Never accept a folder
// name or archive path from the client, the model, or a saved transaction.
export async function backupDirectory(root, create = false) {
	let dir = dirname(dirname(root));
	for (const name of ['backups', 'dsh-project-automemory', backupKey(root)]) {
		const parent = dir;
		dir = join(parent, name);
		const exists = await checkDirectory(dir);
		if (!exists && !create) return;
		if (!exists) {
			await checkDirectory(dir, true);
			await syncDirectory(parent);
		}
	}
	return dir;
}

async function readHandle(path, max, work) {
	const before = await lstat(path, { bigint: true });
	if (!before.isFile() || before.nlink !== 1n) fail('migration-unsafe');
	if (before.size > max) fail('migration-limit');
	const fd = await open(path, fileMode);
	try {
		const opened = await fd.stat({ bigint: true });
		if (before.dev !== opened.dev || before.ino !== opened.ino || before.ctimeNs !== opened.ctimeNs)
			fail('migration-changed');
		const result = await work(fd, Number(opened.size));
		const after = await fd.stat({ bigint: true });
		if (after.size !== before.size || after.ctimeNs !== before.ctimeNs) fail('migration-changed');
		return result;
	} finally {
		await fd.close();
	}
}

// One bounded buffer per file, even for an attachment much larger than the index.
async function consume(fd, bytes, signal, onChunk) {
	const buffer = Buffer.allocUnsafe(Math.min(bytes, 65536));
	const hash = sha();
	let crc = 0;
	for (let left = bytes; left > 0;) {
		signal?.throwIfAborted();
		const { bytesRead } = await fd.read(buffer, 0, Math.min(left, buffer.length));
		if (!bytesRead) fail('migration-changed');
		const chunk = buffer.subarray(0, bytesRead);
		hash.update(chunk);
		crc = crc32(chunk, crc);
		if (onChunk) await onChunk(chunk);
		left -= bytesRead;
	}
	return { bytes, sha256: hash.digest('hex'), crc32: crc };
}

async function sourceFile(root, path, signal, onChunk, max = MAX_BYTES) {
	const parts = path.split('/');
	const name = parts.pop();
	let dir = root;
	for (const part of parts) {
		dir = join(dir, part);
		if (!(await checkDirectory(dir))) fail('migration-changed');
	}
	return readHandle(join(dir, name), max, (fd, bytes) => consume(fd, bytes, signal, onChunk));
}

/** Same walk both before archiving and at the commit boundary. Only
 * ephemeral locks, staging names and generated OS metadata may be missing. */
export async function scanMemory(root, signal, { rollback = false, remigration = false } = {}) {
	const files = [];
	const maxFiles = rollback ? ROLLBACK_FILES : MAX_FILES;
	const maxBytes = rollback ? ROLLBACK_BYTES : MAX_BYTES;
	let total = 0,
		count = 0;
	async function walk(path) {
		signal?.throwIfAborted();
		const dir = join(root, path);
		if (!(await checkDirectory(dir))) fail('migration-changed');
		const seen = new Set();
		for (const entry of await dataEntries(dir, { withFileTypes: true })) {
			signal?.throwIfAborted();
			const { name } = entry;
			if (entry.isSymbolicLink() || (!entry.isFile() && !entry.isDirectory())) fail('migration-unsafe');
			if (isInternalName(name) || (entry.isFile() && SYSTEM.test(name))) continue;
			const child = path + '/' + name;
			// Rollback can leave category directories, including the earlier v8 spelling.
			// Charge every descendant, but do not count this fixed overhead
			// against the original source again when re-migrating.
			const category = remigration && path === 'memory' && entry.isDirectory() && STORED_TYPES.includes(name);
			if (!category) count++;
			if (count > maxFiles || child.length > 230) fail('migration-limit');
			const key = pathKey(name);
			if (seen.has(key) || invalidWindowsName(name) || /[\\\uFFFD]/u.test(name)) fail('migration-unsafe');
			seen.add(key);
			if (entry.isDirectory()) await walk(child);
			else {
				const row = await sourceFile(root, child, signal, undefined, maxBytes - total);
				total += row.bytes;
				files.push({ path: child, ...row });
			}
		}
	}
	await inspectSource(async () => {
		await walk('memory');
		if (!rollback) return;
		if (await checkDirectory(join(root, 'TEMP_MEMORY'))) await walk('TEMP_MEMORY');
		// The private state is enough to identify the active order and queue.
		// Never walk the parent directory or include any prior snapshots.
		if (++count > maxFiles) fail('migration-limit');
		const path = '.memory-state/state.json';
		files.push({ path, ...(await sourceFile(root, path, signal, undefined, maxBytes - total)) });
	}, signal);
	return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

const instructions = [
	'0.7.0 项目记忆原件 / Original project memory',
	'请将此 ZIP 解压到一个新的空目录，切勿覆盖正在使用的记忆库。',
	'在 memory/ 下查看原索引、AUTO_MEMORY.md 和 topics/。自定义索引名见 manifest.json。',
	'Windows 路径过长时可解压到 C:\\mem。请妥善保管，压缩包未加密。',
	'Extract into a NEW empty folder. Do not overwrite your live project.',
	'See memory/ for the old indexes and topics. manifest.json lists the index name, sizes and SHA-256.',
	'Use a short destination such as C:\\mem on Windows. This private archive is not encrypted.',
	'',
].join('\r\n');

const rollbackInstructions = [
	'0.8.0 回退前项目快照 / Project memory before rollback',
	'解压到新的空目录。memory/ 是正式记忆和草稿，TEMP_MEMORY/ 是未确认建议。',
	'请勿将待确认资料当作正式记忆。内部状态仅供恢复核对。压缩包未加密，请妥善保管。',
	'Extract to a new empty folder. Find notes and drafts in memory/.',
	'TEMP_MEMORY/ contains unconfirmed proposals. Never import them as saved facts.',
	'The private state is for recovery only. Store this unencrypted ZIP securely.',
	'',
].join('\r\n');

function metadata(name, text) {
	const data = Buffer.from(text);
	return { path: name, bytes: data.length, crc32: crc32(data), sha256: sha().update(data).digest('hex'), data };
}

function zipLayout(name, identity, files) {
	const rollback = ROLLBACK_NAME.exec(name);
	const match = rollback ?? ZIP_NAME.exec(name);
	if (!match) fail();
	const [, stamp, id] = match;
	const year = Number(stamp.slice(0, 4)),
		month = Number(stamp.slice(4, 6)),
		day = Number(stamp.slice(6, 8));
	const hour = Number(stamp.slice(9, 11)),
		minute = Number(stamp.slice(11, 13)),
		second = Number(stamp.slice(13, 15));
	const time = (hour << 11) | (minute << 5) | (second >> 1);
	const date = ((Math.min(2107, Math.max(1980, year)) - 1980) << 9) | (month << 5) | day;
	const createdAt = new Date(Date.UTC(year, month - 1, day, hour, minute, second)).toISOString();
	const manifest = {
		sourceFormat: rollback ? '0.8.0' : '0.7.0',
		targetFormat: rollback ? '0.7.0' : '0.8.0',
		...identity,
		id,
		createdAt,
		fileCount: files.length,
		files,
	};
	const entries = [
		...files,
		metadata('manifest.json', JSON.stringify(manifest, null, 2) + '\n'),
		metadata('README.txt', rollback ? rollbackInstructions : instructions),
	];
	const directory = [];
	let offset = 0;
	const records = entries.map((entry) => {
		const filename = Buffer.from(entry.path);
		// Shared fields of Local File Header and Central Directory File Header.
		const local = Buffer.alloc(LOCAL_BYTES + filename.length);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(0x800, 6);
		local.writeUInt16LE(time, 10);
		local.writeUInt16LE(date, 12);
		local.writeUInt32LE(entry.crc32, 14);
		local.writeUInt32LE(entry.bytes, 18);
		local.writeUInt32LE(entry.bytes, 22);
		local.writeUInt16LE(filename.length, 26);
		filename.copy(local, LOCAL_BYTES);
		const central = Buffer.alloc(46 + filename.length);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE(0x0314, 4);
		local.copy(central, 6, 4, 30);
		central.writeUInt32LE(0o100600 * 65536, 38);
		central.writeUInt32LE(offset, 42);
		filename.copy(central, 46);
		directory.push(central);
		offset += local.length + entry.bytes;
		return { entry, local };
	});
	const footer = Buffer.alloc(22);
	footer.writeUInt32LE(0x06054b50, 0);
	footer.writeUInt16LE(entries.length, 8);
	footer.writeUInt16LE(entries.length, 10);
	footer.writeUInt32LE(
		directory.reduce((sum, b) => sum + b.length, 0),
		12
	);
	footer.writeUInt32LE(offset, 16);
	const tail = Buffer.concat([...directory, footer]);
	return { records, tail, bytes: offset + tail.length, createdAt };
}

function checkContent(expected, actual, issue = 'backup-invalid') {
	if (actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256 || actual.crc32 !== expected.crc32)
		fail(issue);
}

async function verifyLayout(path, layout, signal) {
	return readHandle(path, layout.bytes, async (fd, bytes) => {
		if (bytes !== layout.bytes) fail();
		const hash = sha();
		async function compare(expected) {
			const actual = await consume(fd, expected.length, signal, (b) => {
				hash.update(b);
			});
			if (actual.sha256 !== sha().update(expected).digest('hex')) fail();
		}
		for (const { entry, local } of layout.records) {
			await compare(local);
			checkContent(
				entry,
				await consume(fd, entry.bytes, signal, (b) => {
					hash.update(b);
				})
			);
		}
		await compare(layout.tail);
		return hash.digest('hex');
	});
}

export async function verifyArchive(root, zip, signal) {
	// File names appear in both ZIP headers and in the recovery manifest.
	const limit = ROLLBACK_NAME.test(zip?.name) ? ROLLBACK_BYTES + 96 * 1024 * 1024 : MAX_BYTES + 64 * 1024 * 1024;
	if (
		(!ZIP_NAME.test(zip?.name) && !ROLLBACK_NAME.test(zip?.name)) ||
		!Number.isSafeInteger(zip.bytes) ||
		zip.bytes > limit
	)
		fail();
	const dir = await backupDirectory(root);
	if (!dir) fail();
	const hash = await readHandle(join(dir, zip.name), zip.bytes, async (fd, bytes) => {
		if (bytes !== zip.bytes) fail();
		return (await consume(fd, bytes, signal)).sha256;
	});
	if (hash !== zip.sha256) fail();
	return dir;
}

async function publishZip(root, dir, name, layout, signal) {
	const sourceLimit = ROLLBACK_NAME.test(name) ? ROLLBACK_BYTES : MAX_BYTES;
	const target = join(dir, name),
		partial = target + '.partial';
	const fs = await statfs(dir, { bigint: true }).catch(() => null);
	if (fs && fs.bsize * fs.bavail < BigInt(layout.bytes)) fail('backup-space');
	const fd = await open(partial, 'wx', 0o600);
	try {
		try {
			for (const { entry, local } of layout.records) {
				signal?.throwIfAborted();
				await fd.writeFile(local);
				if (entry.data) await fd.writeFile(entry.data);
				else
					checkContent(
						entry,
						await sourceFile(root, entry.path, signal, (chunk) => fd.writeFile(chunk), sourceLimit),
						'migration-changed'
					);
			}
			await fd.writeFile(layout.tail);
			await fd.sync();
		} finally {
			await fd.close();
		}
		const sha256 = await verifyLayout(partial, layout, signal);
		signal?.throwIfAborted();
		try {
			await retryWindows(() => link(partial, target));
		} catch (error) {
			if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EACCES'].includes(error.code)) throw error;
			await copyFile(partial, target, constants.COPYFILE_EXCL);
			const copy = await open(target, constants.O_RDWR | (constants.O_NOFOLLOW ?? 0));
			try {
				await copy.sync();
			} finally {
				await copy.close();
			}
		}
		return sha256;
	} finally {
		await retryWindows(() => unlink(partial)).catch(() => {});
	}
}

/** Both generations share a directory but never a staging namespace.
 * The backup lock serializes upgrades. The project lock serializes rollbacks.
 * Acquiring the upgrade lock here would invert their order.
 * A process interrupted between
 * publishing the archive and the journal can reuse only the exact same
 * bytes, generation and index selection. Retain every finished archive. */
export async function archiveMemory(root, files, indexFile, generation, signal, { rollback = false } = {}) {
	const pattern = rollback ? ROLLBACK_NAME : ZIP_NAME;
	const dir = await backupDirectory(root, true);
	const identity = { project: basename(root), indexFile, generation };
	const entries = await readdir(dir, { withFileTypes: true });
	const names = [];
	for (const entry of entries) {
		if (!entry.isFile()) continue;
		if (pattern.test(entry.name)) names.push(entry.name);
		if (entry.name.endsWith('.partial') && pattern.test(entry.name.slice(0, -8)))
			await retryWindows(() => unlink(join(dir, entry.name)));
	}
	const last = names.sort().at(-1);
	const info = (name, layout, sha256) => ({
		name,
		sha256,
		bytes: layout.bytes,
		createdAt: layout.createdAt,
		fileCount: files.length,
	});
	if (last) {
		try {
			const layout = zipLayout(last, identity, files);
			const sha256 = await verifyLayout(join(dir, last), layout, signal);
			await syncDirectory(dir);
			return info(last, layout, sha256);
		} catch {
			signal?.throwIfAborted();
			// This is a different generation, a changed source, or a damaged
			// archive. Keep the previous file and use a fresh, exclusive name.
		}
	}
	const stamp = new Date().toISOString().replace(/[-:]|\.\d{3}/gu, '');
	const name =
		(rollback ? 'memory-v0.8.0-rollback-' : 'memory-v0.7.0-') +
		stamp +
		'-' +
		randomBytes(6).toString('hex') +
		'.zip';
	const layout = zipLayout(name, identity, files);
	const zip = info(name, layout, await publishZip(root, dir, name, layout, signal));
	await syncDirectory(dir);
	await verifyArchive(root, zip, signal);
	return zip;
}

// Record offsets from the verified STORE writer, never from an archive's
// directory. The snapshot holds descriptors, not another copy of private text.
export function sourceRanges(snapshot, originals) {
	const selected = new Set(originals.map(([file]) => 'memory/' + file));
	const ranges = [];
	let offset = 0;
	for (const entry of snapshot) {
		offset += LOCAL_BYTES + Buffer.byteLength(entry.path);
		if (selected.delete(entry.path)) ranges.push({ ...entry, offset });
		offset += entry.bytes;
	}
	if (selected.size || ranges.length !== originals.length) fail();
	return ranges;
}

// Read only the old indexes and Markdown covered by the migration plan.
// Attachments and drafts remain in place, with their original bytes in the ZIP.
// ZIP names cannot supply extraction paths or executable content.
export async function originalTexts(root, zip, ranges, signal) {
	if (!ZIP_NAME.test(zip?.name) || !Array.isArray(ranges) || ranges.length > MAX_FILES) fail();
	const dir = await verifyArchive(root, zip, signal);
	return readHandle(join(dir, zip.name), zip.bytes, async (fd, bytes) => {
		const restored = [];
		let start = 0,
			remaining = 16 * 1024 * 1024;
		const seen = new Set();
		for (const entry of ranges) {
			signal?.throwIfAborted();
			const { path, offset, bytes: size } = entry;
			if (
				typeof path !== 'string' ||
				!/^memory\/(?:[^/]*|topics\/.*)\.md$/iu.test(path) ||
				path.includes('\\') ||
				path.split('/').some((part) => !part || part === '.' || part === '..') ||
				seen.has(path) ||
				!Number.isSafeInteger(offset) ||
				!Number.isSafeInteger(size) ||
				size < 0 ||
				size > remaining ||
				offset < start + LOCAL_BYTES + Buffer.byteLength(path) ||
				offset + size > bytes
			)
				fail();
			seen.add(path);
			const raw = Buffer.allocUnsafe(size);
			for (let pos = 0; pos < size;) {
				signal?.throwIfAborted();
				const { bytesRead } = await fd.read(raw, pos, Math.min(65536, size - pos), offset + pos);
				if (!bytesRead) fail();
				pos += bytesRead;
			}
			checkContent(entry, { bytes: size, sha256: sha().update(raw).digest('hex'), crc32: crc32(raw) });
			if (!isUtf8(raw)) fail();
			restored.push([path.slice(7), raw.toString()]);
			remaining -= size;
			start = offset + size;
		}
		return restored;
	});
}
