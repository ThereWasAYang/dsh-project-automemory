/** Reversible writes use the normal project lock, including across processes. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs, { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { backupDirectory } from '../lib/backup.js';
import { applyProposals, sourceOf } from '../lib/decisions.js';
import { library, readLocked } from '../lib/library.js';
import { resolveProjectLocation } from '../lib/paths.js';
import { createReplacements } from '../lib/replacements.js';
import { hash, invalid, withProject } from '../lib/transactions.js';

const source = (n, root) => sourceOf('session', n, [], root, Date.UTC(2026, 10, n));
const item = n => ({ key: '批次' + n, text: '编号 ' + n + ' 由甲方负责。', type: 'project' });
async function example(t) {
	const home = await mkdtemp(join(tmpdir(), 'dsh-replacement-'));
	const loc = await resolveProjectLocation({ dshHome: home, projectRoot: home });
	const root = loc.projectDir;
	const registry = createReplacements();
	t.after(async () => {
		await registry.close();
		await rm(home, { recursive: true, force: true });
	});
	const dir = join(await backupDirectory(root, true), 'replacements');
	const get = () => library(loc, {});
	const apply = (proposals, n = 2, verify) => withProject(loc, null, async dir =>
		applyProposals(dir, await readLocked(dir, {}), proposals, source(n, home), null, verify, registry));
	await apply([{ note: item(1) }, { note: item(2) }], 1);
	const list = () => registry.list(root, 'session', home);
	const decide = (id, action = 'undo-replacement', verify = async () => {}) =>
		withProject(loc, null, async root =>
			registry.decide(root, 'session', home, { id, action }, await readLocked(root, {}), null, verify));
	const book = await get();
	const target = book.items[0];
	const update = { note: { ...item(3), target_id: target.id } };
	return { loc, root, home, get, apply, list, decide, book, dir, registry, update, target };
}

test('ambiguous targets, duplicate destinations, unrelated same titles and occupied paths preserve both originals', async t => {
	const { get, list, apply, book, update, loc } = await example(t);
	const [a, b] = book.items;
	const conflict = (...ids) => ({ conflicts: new Set(ids) });
	for (const batch of [
		[{ note: { ...item(1), target_id: a.id } }],
		[{ note: { ...item(3), key: a.key } }],
		[{ ...update, verdict: conflict(b.id) }],
		[{ note: item(3), verdict: conflict(a.id, b.id) }, { note: item(4), verdict: conflict(a.id) }],
		[{ note: item(3), verdict: conflict(a.id) }, { note: item(4), verdict: conflict(a.id) }],
	]) {
		const r = await apply(batch);
		assert.equal(r.changed, false);
		assert.equal((await get()).index, book.index);
		assert.deepEqual(list(), []);
	}
	const path = join(loc.memoryDir, 'reference', a.id + '.md');
	await writeFile(path, 'owner original');
	await assert.rejects(apply([{ note: { ...update.note, type: 'reference' } }]), /stale/u);
	assert.equal(await readFile(path, 'utf8'), 'owner original');
	assert.equal((await get()).index, book.index);
});

test('verify failure after a durable backup cancels every change and removes only this attempt', async t => {
	const { loc, dir, get, apply, list, book, update, target } = await example(t);
	await mkdir(dir, { recursive: true });
	await writeFile(join(dir, 'keep-me.md'), 'other');
	await assert.rejects(apply([update], 2, async () => {
		const backups = (await readdir(dir)).filter(x => !x.startsWith('.') && x !== 'keep-me.md');
		assert.equal(backups.length, 1);
		assert.equal(await readFile(join(dir, backups[0]), 'utf8'), target.raw);
		invalid();
	}), /stale/u);
	assert.equal(await readFile(join(loc.memoryDir, target.path), 'utf8'), target.raw);
	assert.equal((await get()).stateRaw, book.stateRaw);
	assert.deepEqual(list(), []);
	assert.deepEqual((await readdir(dir)).filter(x => !x.startsWith('.')), ['keep-me.md']);
});

test('an interrupted replay in a live host keeps its undo after recovery', async t => {
	const { loc, dir, get, apply, list, decide, book, update, target } = await example(t);
	const rename = fs.rename;
	const mock = t.mock.method(fs, 'rename', async (from, to) => {
		if (to === join(loc.memoryDir, target.path)) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
		return rename(from, to);
	});
	syncBuiltinESMExports();
	try {
		await assert.rejects(apply([update]), /recovery/u);
	} finally {
		mock.mock.restore();
		syncBuiltinESMExports();
	}
	const recovered = await get();
	assert.equal(recovered.items[0].text, update.note.text);
	assert.equal(list().length, 1);
	await decide(list()[0].id);
	assert.deepEqual((await get()).index, book.index);
	assert.equal(await readFile(join(loc.memoryDir, target.path), 'utf8'), target.raw);
	assert.deepEqual(await readdir(dir), []);
});

test('a newer correction retires the old token and an undo never replays a delayed correction', async t => {
	const { list, apply, decide, target, get, update } = await example(t);
	await apply([update]);
	const old = list()[0];
	const newer = { note: { ...item(4), target_id: target.id } };
	await apply([newer], 4);
	const [fresh] = list();
	assert.notEqual(fresh.id, old.id);
	assert.equal(list().length, 1);
	await assert.rejects(decide(old.id), /stale/u);
	assert.deepEqual((await apply([{ note: { ...item(5), target_id: target.id } }], 3)).statuses, ['stale']);
	await decide(fresh.id);
	assert.deepEqual((await apply([newer], 4)).statuses, ['duplicate']);
	assert.equal((await get()).items[0].text, update.note.text);
});

for (const event of ['next turn', 'close'])
	for (const phase of [1, 2])
		test(event + ' during undo verification ' + phase + ' respects the decision boundary', async t => {
			const { list, apply, decide, registry, update, dir, get, target } = await example(t);
			await apply([update]);
			const id = list()[0].id;
			const entered = Promise.withResolvers();
			const proceed = Promise.withResolvers();
			let checks = 0, closed = false;
			const undo = decide(id, 'undo-replacement', async () => {
				if (++checks !== phase) return;
				entered.resolve();
				await proceed.promise;
			});
			await entered.promise;
			let closing;
			if (event === 'close') closing = registry.close().then(() => { closed = true; });
			else assert.equal(registry.nextTurn('session'), undefined);
			assert.deepEqual(list(), []);
			assert.equal((await readdir(dir)).filter(s => !s.startsWith('.')).length, 1);
			assert.equal(closed, false);
			proceed.resolve();
			if (closing) await assert.rejects(undo, /stale/u);
			else await undo;
			await (closing ?? registry.close());
			assert.deepEqual(await readdir(dir), []);
			assert.equal((await get()).items[0].text, closing ? update.note.text : target.text);
		});

test('an undo preserves original line endings, comments and order while keeping changes to other notes', async t => {
	const { get, loc, list, apply, decide, book, update } = await example(t);
	const index = join(loc.memoryDir, 'MEMORY.md');
	const initial = '\uFEFF# Notes\r\n\r\n<!-- before -->\r\n' + book.index.trimEnd().replaceAll('\n', '\r\n');
	await writeFile(index, initial);
	await apply([update]);
	await decide(list()[0].id);
	assert.equal((await get()).index, initial);
});

test('a restored note cannot reuse the cached new text on a coarse timestamp filesystem', async t => {
	const { get, loc, list, apply, decide, target, update } = await example(t);
	await apply([update]);
	const path = join(loc.memoryDir, target.path);
	const live = await fs.lstat(path, { bigint: true });
	assert.equal((await get()).items[0].text, update.note.text);
	await decide(list()[0].id);
	const lstat = fs.lstat;
	let sampled = false;
	const mock = t.mock.method(fs, 'lstat', async (file, opts) => {
		if (!sampled && file === path && opts?.bigint) {
			sampled = true;
			return live;
		}
		return lstat(file, opts);
	});
	syncBuiltinESMExports();
	try {
		const restored = await get();
		assert.ok(sampled);
		assert.deepEqual(restored.issues, []);
		assert.equal(restored.items[0].text, target.text);
	} finally {
		mock.mock.restore();
		syncBuiltinESMExports();
	}
});

const crash = String.raw`
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
const [, dir, base, mode] = process.argv;
const rename = fs.rename;
fs.rename = async (from, to) => {
	const intent = to.endsWith('committed.json');
	if (intent && mode === 'before') process.exit(86);
	await rename(from, to);
	if (intent && mode === 'published') process.exit(86);
};
syncBuiltinESMExports();
const { withProject } = await import(new URL('transactions.js', base));
const { readLocked } = await import(new URL('library.js', base));
const { sourceOf, applyProposals } = await import(new URL('decisions.js', base));
const { createReplacements } = await import(new URL('replacements.js', base));
await withProject({ projectDir: dir }, null, async root => {
	const book = await readLocked(root, {});
	const note = { type: 'project', text: '下一批由乙方负责。', key: '交接', target_id: book.items[0].id };
	await applyProposals(root, book, [{ note }], sourceOf('child', 1, [], root), null, null, createReplacements());
});
process.exit(86);`;

for (const phase of ['before', 'published', 'after'])
	test('process exit ' + phase + ' commit leaves a recoverable state and only dead owners are swept', async t => {
		const { root, dir, get, registry, book } = await example(t);
		await assert.rejects(promisify(execFile)(process.execPath, [
			'--input-type=module', '-e', crash, root, new URL('../lib/', import.meta.url).href, phase,
		]), error => {
			assert.equal(error.code, 86, error.stderr);
			return true;
		});
		const dead = (await readdir(dir)).find(file => /^\d+-/u.test(file));
		const contents = await readFile(join(dir, dead), 'utf8');
		assert.equal(contents, book.items[0].raw);
		const living = dead.replace(/^\d+-/u, process.pid + '-');
		const edited = dead.replace(/-[a-f0-9]{24}-/u, '-' + 'f'.repeat(24) + '-');
		await writeFile(join(dir, living), contents);
		await writeFile(join(dir, edited), 'human edit');
		await writeFile(join(dir, 'other.md'), 'unrelated');
		if (process.platform !== 'win32') {
			const linked = dead.replace(hash(contents), hash('unrelated'));
			await symlink(join(dir, 'other.md'), join(dir, linked));
		}
		const current = await get();
		assert.equal(current.items[0].text, phase === 'before' ? book.items[0].text : '下一批由乙方负责。');
		assert.deepEqual(current.issues, []);
		registry.sweep(root);
		await registry.close();
		const names = (await readdir(dir)).filter(s => !s.startsWith('.'));
		assert.ok(!names.includes(dead));
		assert.equal(names.length, process.platform === 'win32' ? 3 : 4);
		assert.equal(await readFile(join(dir, living), 'utf8'), contents);
		assert.equal(await readFile(join(dir, edited), 'utf8'), 'human edit');
		assert.equal(await readFile(join(dir, 'other.md'), 'utf8'), 'unrelated');
	});
