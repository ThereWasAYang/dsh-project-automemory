import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs, { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, unlink, utimes, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { readAutoMemory } from '../lib/auto-memory.js';
import { withDirectoryLock } from '../lib/filesystem.js';
import { encodeProjectSlug, resolveProjectLocation, sha1Hex } from '../lib/paths.js';
import * as store from '../lib/store.js';

async function temp(context) {
	const dir = await mkdtemp(join(tmpdir(), 'dsh-regression-'));
	context.after(() => rm(dir, { recursive: true, force: true }));
	return dir;
}

const dirLink = (source, path) => symlink(source, path, process.platform === 'win32' ? 'junction' : 'dir');

test('concurrent edits retain every successful insert and replacement', async (context) => {
	const dir = await temp(context);
	await store.createMemoryFile(dir, 'notes.md', 'alpha\nbeta');
	const entries = Array.from({ length: 20 }, (_, i) => 'entry-' + i);
	await Promise.all([
		...entries.map((line) => store.insertInMemoryFile(dir, 'notes.md', 0, line)),
		store.replaceInMemoryFile(dir, 'notes.md', 'alpha', 'A'),
		store.replaceInMemoryFile(dir, 'notes.md', 'beta', 'B'),
	]);
	const lines = (await readFile(join(dir, 'notes.md'), 'utf8')).split('\n');
	assert.deepEqual(lines.sort(), [...entries, 'A', 'B'].sort());
	assert.deepEqual(await readdir(dir), ['notes.md']);
});

test('Windows retries transient lock creation failures without replaying a mutation', async (context) => {
	const dir = await temp(context);
	const originalMkdir = fs.mkdir;
	let attempts = 0;
	const mock = context.mock.method(fs, 'mkdir', async (path, options) => {
		if (path === join(dir, '.dsh-automemory.lock') && ++attempts === 1) {
			throw Object.assign(new Error('lock pending removal'), { code: 'EPERM' });
		}
		return originalMkdir(path, options);
	});
	syncBuiltinESMExports();
	try {
		const calls = [];
		const first = withDirectoryLock(dir, () => {
			calls.push('first');
			throw Object.assign(new Error('mutation failed'), { code: 'EPERM' });
		});
		const next = withDirectoryLock(dir, () => calls.push('next'));
		const windows = process.platform === 'win32';
		await assert.rejects(first, windows ? /mutation failed/u : /lock pending removal/u);
		await next;
		assert.deepEqual(calls, windows ? ['first', 'next'] : ['next']);
		assert.equal(attempts, windows ? 3 : 2);
	} finally {
		mock.mock.restore();
		syncBuiltinESMExports();
	}
});

test('separate plugin processes share the same writer lock', async (context) => {
	const dir = await temp(context);
	await store.createMemoryFile(dir, 'notes.md', '');
	const url = new URL('../lib/store.js', import.meta.url).href;
	const script = [
		'import { insertInMemoryFile } from ' + JSON.stringify(url) + ';',
		'for (let i=0; i<8; i++) await insertInMemoryFile(process.argv[1], "notes.md", 0, process.argv[2]+i);',
	].join('\n');
	const writers = ['A', 'B', 'C'];
	await Promise.all(writers.map((writer) => promisify(execFile)(process.execPath, [
		'--input-type=module', '-e', script, dir, writer,
	])));
	const expected = writers.flatMap((writer) => Array.from({ length: 8 }, (_, i) => writer + i));
	assert.deepEqual((await readFile(join(dir, 'notes.md'), 'utf8')).split('\n').sort(), expected);
});

test('automatic notes from separate processes merge even when all requests started with an empty file', async (context) => {
	const dir = await temp(context);
	const url = new URL('../lib/auto-memory.js', import.meta.url).href;
	const script = [
		'import { mergeAutoMemory } from ' + JSON.stringify(url) + ';',
		'const before = { notes: new Map() };',
		'const key = process.argv[2];',
		'const notes = new Map([[key, "fact " + key], ["common", "shared fact"]]);',
		'await mergeAutoMemory(process.argv[1], 2048, before, notes, new AbortController().signal);',
	].join('\n');
	const writers = ['alpha', 'beta', 'gamma'];
	await Promise.all(writers.map(writer => promisify(execFile)(process.execPath, [
		'--input-type=module', '-e', script, dir, writer,
	])));
	const { notes } = await readAutoMemory(dir, 2048);
	assert.deepEqual(notes, new Map([['common', 'shared fact'], ...writers.map(key => [key, 'fact ' + key])]));
});

test('a writer can recover after another process exits while holding a lock', async (context) => {
	const dir = await temp(context);
	const url = new URL('../lib/filesystem.js', import.meta.url).href;
	const script = [
		'import { withDirectoryLock } from ' + JSON.stringify(url) + ';',
		'await withDirectoryLock(process.argv[1], () => process.exit(0));',
	].join('\n');
	await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script, dir]);
	assert.equal((await readdir(dir)).length, 1);
	assert.deepEqual(await store.listMemoryEntries(dir), []);
	await store.createMemoryFile(dir, 'notes.md', 'recovered');
	assert.deepEqual(await readdir(dir), ['notes.md']);
});

test('concurrent moves do not overwrite the winning destination, failed edits release the lock', async (context) => {
	const dir = await temp(context);
	const files = ['a.md', 'b.md'];
	for (const file of files) await store.createMemoryFile(dir, file, file);
	const results = await Promise.allSettled(files.map((file) => store.renameMemoryFile(dir, file, 'notes.md')));
	assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
	const winner = await readFile(join(dir, 'notes.md'), 'utf8');
	const other = files.find((name) => name !== winner);
	assert.equal(await readFile(join(dir, other), 'utf8'), other);
	await assert.rejects(store.replaceInMemoryFile(dir, 'notes.md', 'missing', 'x'), /not found/u);
	await store.insertInMemoryFile(dir, 'notes.md', 0, 'before');
	assert.equal(await readFile(join(dir, 'notes.md'), 'utf8'), 'before\n' + winner);
	assert.deepEqual((await readdir(dir)).sort(), [other, 'notes.md'].sort());
});

test('colliding projects never adopt damaged or missing identities, even on concurrent first use', async (context) => {
	const dshHome = await temp(context);
	const locate = (suffix) => resolveProjectLocation({ dshHome, projectRoot: join(dshHome, 'example' + suffix) });
	const [a, b, again] = await Promise.all([locate('-x'), locate('.x'), locate('-x')]);
	assert.equal(a.memoryDir, again.memoryDir);
	assert.notEqual(a.memoryDir, b.memoryDir);
	const [primary, secondary, suffix] = a.slug.length < b.slug.length ? [a, b, '.x'] : [b, a, '-x'];
	await store.createMemoryFile(primary.memoryDir, 'MEMORY.md', 'primary');
	await store.createMemoryFile(secondary.memoryDir, 'MEMORY.md', 'secondary');
	for (const broken of ['{', '{}', '', null]) {
		if (broken === null) await unlink(primary.projectFile);
		else await writeFile(primary.projectFile, broken);
		assert.equal((await locate(suffix)).memoryDir, secondary.memoryDir);
		const third = await locate(' x');
		assert.notEqual(third.memoryDir, primary.memoryDir);
		assert.notEqual(third.memoryDir, secondary.memoryDir);
		assert.equal(await readFile(join(primary.memoryDir, 'MEMORY.md'), 'utf8'), 'primary');
	}
});

test('no unchecked fallback when every identity belongs to another project', async (context) => {
	const dshHome = await temp(context);
	const projectRoot = join(dshHome, 'test');
	const base = encodeProjectSlug(projectRoot);
	const digest = sha1Hex(projectRoot);
	for (const slug of [base, base + '-' + digest.slice(0, 8), base + '-' + digest]) {
		const dir = join(dshHome, 'projects', slug);
		await mkdir(dir, { recursive: true });
		await writeFile(join(dir, '.project.json'), JSON.stringify({ path: join(dshHome, 'other') }));
	}
	await assert.rejects(resolveProjectLocation({ dshHome, projectRoot }), /ownership/u);
});

test('path spelling follows the actual filesystem and reuses Windows legacy identities', async (context) => {
	const dshHome = await temp(context);
	const upper = join(dshHome, 'SomeProject');
	const lower = join(dshHome, 'someproject');
	await mkdir(upper);
	const locate = (projectRoot) => resolveProjectLocation({ dshHome, projectRoot });
	const first = await locate(upper);
	if (process.platform === 'win32') {
		assert.equal((await locate(lower)).memoryDir, first.memoryDir);
		await writeFile(first.projectFile, JSON.stringify({ path: lower }));
		assert.equal((await locate(upper)).memoryDir, first.memoryDir);
		// Reproduce a legacy spelling different from the long name even on
		// machines where the temp directory has no Windows short name.
		const alias = join(dshHome, 'legacy-path');
		await dirLink(upper, alias);
		await writeFile(first.projectFile, JSON.stringify({ path: alias }));
		assert.equal((await locate(upper)).memoryDir, first.memoryDir);
	} else {
		await mkdir(lower);
		assert.notEqual((await locate(lower)).memoryDir, first.memoryDir);
	}
});

test('store checks every parent for reads, creates, edits, moves and deletes', async (context) => {
	const dir = await temp(context);
	const outside = await temp(context);
	await writeFile(join(outside, 'note.md'), 'original');
	await store.createMemoryFile(dir, 'local.md', 'local');
	await mkdir(join(dir, 'nested'));
	await dirLink(outside, join(dir, 'nested', 'linked'));
	const path = 'nested/linked/note.md';
	for (const action of [
		() => store.readMemoryEntry(dir, path),
		() => store.createMemoryFile(dir, 'nested/linked/new/topic.md', 'x'),
		() => store.replaceInMemoryFile(dir, path, 'original', 'new'),
		() => store.insertInMemoryFile(dir, path, 0, 'new'),
		() => store.renameMemoryFile(dir, path, 'moved.md'),
		() => store.renameMemoryFile(dir, 'local.md', 'nested/linked/moved.md'),
		() => store.deleteMemoryFile(dir, path),
	]) await assert.rejects(action, /symbolic link/u);
	assert.deepEqual(await readdir(outside), ['note.md']);
	assert.equal(await readFile(join(outside, 'note.md'), 'utf8'), 'original');
	assert.equal(await readFile(join(dir, 'local.md'), 'utf8'), 'local');
});

test('rejects linked project storage and linked memory roots even for snapshot loads', async (context) => {
	const dshHome = await temp(context);
	const outside = await temp(context);
	const projectRoot = join(dshHome, 'work');
	const memoryDir = join(dshHome, 'memory');
	await dirLink(outside, join(dshHome, 'projects'));
	await assert.rejects(resolveProjectLocation({ dshHome, projectRoot }), /symbolic link/u);
	await dirLink(outside, memoryDir);
	await assert.rejects(store.loadMemorySnapshot({ memoryDir }), /symbolic link/u);
	await assert.rejects(store.loadMemorySnapshot({ memoryDir, createDirectory: false }), /symbolic link/u);
	await assert.rejects(store.createMemoryFile(memoryDir, 'x.md', 'x'), /symbolic link/u);
	assert.deepEqual(await readdir(outside), []);
});

test('linked slug and identity entries never confer ownership', async (context) => {
	const dshHome = await temp(context);
	const outside = await temp(context);
	const projectRoot = join(dshHome, 'example');
	const projects = join(dshHome, 'projects');
	await mkdir(projects);
	const slug = join(projects, encodeProjectSlug(projectRoot));
	await dirLink(outside, slug);
	await assert.rejects(resolveProjectLocation({ dshHome, projectRoot }), /symbolic link/u);
	assert.deepEqual(await readdir(outside), []);
	const second = join(dshHome, 'second');
	const candidate = join(projects, encodeProjectSlug(second));
	await mkdir(candidate);
	await dirLink(outside, join(candidate, '.project.json'));
	const resolved = await resolveProjectLocation({ dshHome, projectRoot: second });
	assert.notEqual(resolved.projectDir, candidate);
	assert.deepEqual(await readdir(outside), []);
});

test('view enforces UTF-8 byte limits at code point boundaries', async (context) => {
	const dir = await temp(context);
	await store.createMemoryFile(dir, 'notes.md', '中文🙂a');
	for (const [maxBytes, prefix] of [[0, ''], [2, ''], [3, '中'], [5, '中'], [9, '中文'], [10, '中文🙂'], [11, '中文🙂a']]) {
		const entry = await store.readMemoryEntry(dir, 'notes.md', { maxBytes });
		assert.equal(entry.content, prefix);
		assert.equal(entry.truncated, maxBytes < 11);
	}
});

test('same-length rewrite with preserved mtime invalidates a settled snapshot', async (context) => {
	const memoryDir = await temp(context);
	const file = join(memoryDir, 'MEMORY.md');
	const stamp = new Date('2026-01-01T00:00:00Z');
	await writeFile(file, 'one');
	await utimes(file, stamp, stamp);
	await delay(1100);
	const before = await store.loadMemorySnapshot({ memoryDir });
	const previousFingerprint = before.cacheable ? before.fingerprint : undefined;
	if (before.cacheable) {
		assert.equal(await store.loadMemorySnapshot({ memoryDir, previousFingerprint }), undefined);
	}
	await writeFile(file, 'two');
	await utimes(file, stamp, stamp);
	assert.equal((await stat(file)).mtimeMs, stamp.getTime());
	const after = await store.loadMemorySnapshot({ memoryDir, previousFingerprint });
	assert.equal(after.files[0].content, 'two');
	if (before.cacheable) assert.notEqual(after.fingerprint, before.fingerprint);
	assert.notEqual(store.memoryDigest(before.files), store.memoryDigest(after.files));
});
