/** Isolated 0.7 -> 0.8 migration and fault-injection tests. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { crc32 } from 'node:zlib';
import { join, dirname, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import {
	cp,
	link,
	mkdir,
	mkdtemp,
	readFile,
	readdir,
	rename,
	rm,
	stat,
	symlink,
	truncate,
	utimes,
	writeFile,
} from 'node:fs/promises';
import test from 'node:test';
import { HEADER, bullet } from '../fixtures/v07/auto-memory.js';
import { makeTopic } from '../fixtures/v07/topics.js';
import { archiveMemory, backupDirectory, backupKey, scanMemory, sourceRanges, verifyArchive } from '../lib/backup.js';
import { withDirectoryLock } from '../lib/filesystem.js';
import { library, readLocked } from '../lib/library.js';
import { migrationSummary, planMigration, rollback } from '../lib/migration.js';
import { encodeProjectSlug, migrationRegistry, resolveProjectLocation, sha1Hex } from '../lib/paths.js';
import { projectReminder } from '../lib/context.js';
import { visibleSearch, visibleView } from '../lib/visible.js';
import { hash, INTENT, STATE, withProject, invalid } from '../lib/transactions.js';
import { canonical } from '../lib/records.js';
import { installUpgrades, upgradeProject } from '../lib/upgrade.js';

const execute = promisify(execFile);
const encoding = 'utf8';
const missing = (path) => assert.rejects(stat(path), { code: 'ENOENT' });
const explicit = bullet('配色', '我的媳妇儿喜欢紫色。');
const automatic = HEADER + bullet('看板', '交付进度以外部看板为准。');
const defaultFiles = { 'MEMORY.md': explicit, 'AUTO_MEMORY.md': automatic };
const write = async (dir, file, data) => {
	await mkdir(dirname(join(dir, file)), { recursive: true });
	await writeFile(join(dir, file), data);
};

// On external macOS volumes Finder metadata can have the same .zip
// suffix. Check its independent signature and pair before counting ZIPs.
async function backupNames(dir) {
	const names = await readdir(dir);
	const files = [];
	for (const name of names) {
		if (process.platform === 'darwin' && name.startsWith('._') && names.includes(name.slice(2))) {
			const data = await readFile(join(dir, name));
			assert.equal(data.readUInt32BE(), 0x00051607);
			assert.equal(data.readUInt32BE(4), 0x00020000);
		} else files.push(name);
	}
	return files;
}

async function setup(t, files = defaultFiles, options = {}, home, name = 'active') {
	if (!home) {
		home = await mkdtemp(join(tmpdir(), 'dsh-upgrade-'));
		t.after(() => rm(home, { recursive: true, force: true }));
	}
	const projectRoot = join(home, name);
	await mkdir(join(projectRoot, '.git'), { recursive: true });
	const config = {
		dshHome: home,
		homeDisplay: '~/.dsh',
		indexFile: 'MEMORY.md',
		maxSourceBytes: 262144,
		maxBytes: 16384,
		...options,
	};
	const loc = await resolveProjectLocation({ dshHome: home, projectRoot });
	for (const [file, data] of Object.entries(files)) await write(loc.memoryDir, file, data);
	const root = loc.projectDir;
	const state = () => readFile(join(root, STATE), encoding).then(JSON.parse);
	const upgrade = (options) => upgradeProject(loc, config, undefined, options);
	const book = () => library(loc, config, undefined, { owner: true });
	const report = async () =>
		(await library(loc, config, undefined, { owner: true, report: { offset: 0, count: 20 } })).migrationRows.rows;
	const zips = async () => {
		const dir = await backupDirectory(root);
		return dir
			? (await backupNames(dir)).filter((name) => name.endsWith('.zip')).map((name) => join(dir, name))
			: [];
	};
	return { loc, root, memory: loc.memoryDir, config, home, projectRoot, state, upgrade, book, report, zips };
}

function runtime(p, headless = false, paths = []) {
	const logs = [];
	let dispose;
	const ctx = {
		get(key) {
			if (key === 'profileContext') return { name: headless ? 'headless' : 'web' };
			if (key === 'workspaceRegistry' && paths.length) return { list: () => paths.map(path => ({ path })) };
		},
		workingDirectory: { defaultDirectory: p.projectRoot },
		logger: { info: (s) => logs.push(s), warn: (s) => logs.push(s) },
		effect: (fn) => {
			dispose = fn();
		},
	};
	const upgrades = installUpgrades(ctx, p.config);
	return { upgrades, logs, dispose, config: { ...p.config, upgrades } };
}

// Independent directory reader for these fixtures. Do not call production
// verification or infer paths from a manifest when checking the central table.
function readZip(zip) {
	const data = new Map();
	const end = zip.length - 22;
	assert.equal(zip.readUInt32LE(end), 0x06054b50);
	const count = zip.readUInt16LE(end + 10);
	let offset = zip.readUInt32LE(end + 16);
	assert.equal(offset + zip.readUInt32LE(end + 12), end);
	for (let i = 0; i < count; i++) {
		assert.equal(zip.readUInt32LE(offset), 0x02014b50);
		assert.equal(zip.readUInt16LE(offset + 8), 0x800);
		assert.equal(zip.readUInt16LE(offset + 10), 0);
		assert.equal(zip.readUInt32LE(offset + 38) >>> 16, 0o100600);
		const length = zip.readUInt16LE(offset + 28);
		const name = zip.toString('utf8', offset + 46, offset + 46 + length);
		const local = zip.readUInt32LE(offset + 42);
		assert.equal(zip.readUInt32LE(local), 0x04034b50);
		assert.equal(zip.readUInt16LE(local + 6), 0x800);
		assert.equal(zip.readUInt16LE(local + 26), length);
		assert.equal(zip.toString('utf8', local + 30, local + 30 + length), name);
		assert.ok(!data.has(name));
		const start = local + 30 + length + zip.readUInt16LE(local + 28);
		const content = zip.subarray(start, start + zip.readUInt32LE(offset + 24));
		assert.equal(crc32(content), zip.readUInt32LE(offset + 16));
		assert.equal(crc32(content), zip.readUInt32LE(local + 14));
		data.set(name, content);
		offset += 46 + length + zip.readUInt16LE(offset + 30) + zip.readUInt16LE(offset + 32);
	}
	assert.equal(offset, end);
	return data;
}

const sample = {
	'MEMORY.md': '\uFEFF' + explicit.replace('\n', '\r\n'),
	'AUTO_MEMORY.md': '\uFEFF' + automatic.replaceAll('\n', '\r\n'),
	'topics/客户/交付 📋.md': '原件\r\n',
	'notes/空白.md': '',
	'notes/草稿.md': '请保留原文。',
	'notes/附件.bin': Buffer.from([0x00, 0x80, 0xff, 0x01]),
	'.hidden': 'hidden original',
};

test('automatic upgrade produces a verified private ZIP with exact original bytes, empty files and portable paths', async (t) => {
	const p = await setup(t, sample);
	await utimes(join(p.memory, 'MEMORY.md'), 0, 0);
	for (const file of ['.DS_Store', 'desktop.ini', 'Thumbs.db', '.dsh-automemory-tmp-abc'])
		await write(p.memory, file, 'metadata');
	const info = await p.upgrade();
	assert.equal(info.zip.fileCount, Object.keys(sample).length);
	assert.equal(info.imported, 2);
	const [path] = await p.zips();
	const bytes = await readFile(path);
	assert.equal(hash(bytes), info.zip.sha256);
	assert.equal(basename(path), info.zip.name);
	if (process.platform !== 'win32') {
		assert.equal((await stat(path)).mode & 0o077, 0);
		assert.equal((await stat(dirname(path))).mode & 0o077, 0);
	}
	const zip = readZip(bytes);
	assert.equal(zip.size, info.zip.fileCount + 2);
	const manifest = JSON.parse(zip.get('manifest.json'));
	assert.match(zip.get('README.txt').toString(), /新.*空目录/u);
	assert.match(zip.get('README.txt').toString(), /empty folder/iu);
	assert.equal(manifest.fileCount, info.zip.fileCount);
	for (const [file, data] of Object.entries(sample)) {
		const path = 'memory/' + file;
		assert.deepEqual(zip.get(path), Buffer.from(data));
		const row = manifest.files.find((f) => f.path === path);
		assert.equal(row.sha256, hash(data));
		assert.equal(row.bytes, Buffer.byteLength(data));
	}
	assert.ok(backupKey(join('home', 'projects', 'z'.repeat(245))).length <= 48);
	assert.notEqual(
		backupKey(join('home', 'projects', 'z'.repeat(245))),
		backupKey(join('home', 'projects', 'z'.repeat(244)))
	);
	await p.upgrade();
	assert.deepEqual(await p.zips(), [path]);
	assert.equal((await p.state()).migration.zip.sha256, hash(bytes));
	await truncate(path, bytes.length - 3);
	await assert.rejects(verifyArchive(p.root, info.zip), /backup-invalid/u);
});

test('AppleDouble detection keeps user dotfiles, unpaired files and truncated metadata in the ZIP', async (t) => {
	const p = await setup(t);
	const header = Buffer.alloc(128);
	Buffer.from('00051607000200004d6163204f5320582020202020202020', 'hex').copy(header);
	header.writeUInt16BE(2, 24);
	for (const [i, n] of [9, 50, 32, 2, 82, 46].entries()) header.writeUInt32BE(n, 26 + 4 * i);
	await write(p.memory, 'notes/._unpaired.bin', header);
	await write(p.memory, 'notes/data.bin', 'original');
	const paired = join(p.memory, 'notes/._data.bin');
	// exFAT creates a real one. Do not replace its metadata with the fixture.
	const native = await stat(paired).catch(() => null);
	if (!native) {
		await writeFile(paired, header, { flag: 'wx' });
		await write(p.memory, 'notes/user.bin', 'data');
		await write(p.memory, 'notes/._user.bin', 'plain dotfile');
		await write(p.memory, 'notes/truncated.bin', 'data');
		await write(p.memory, 'notes/._truncated.bin', header.subarray(0, 64));
	}
	const info = await p.upgrade();
	await verifyArchive(p.root, info.zip);
	const [path] = await p.zips();
	const contents = readZip(await readFile(path));
	assert.deepEqual(contents.get('memory/notes/._unpaired.bin'), header);
	assert.equal(contents.get('memory/notes/data.bin').toString(), 'original');
	assert.equal(contents.has('memory/notes/._data.bin'), process.platform !== 'darwin');
	if (!native) {
		assert.equal(contents.get('memory/notes/._user.bin').toString(), 'plain dotfile');
		assert.deepEqual(contents.get('memory/notes/._truncated.bin'), header.subarray(0, 64));
	}
});

test('native platform extractor restores Chinese paths, empty files, BOM, CRLF and binary attachments', async (t) => {
	const p = await setup(t, sample);
	await p.upgrade();
	const [zip] = await p.zips(),
		out = join(p.home, 'out');
	if (process.platform === 'win32') {
		// Actions uses PowerShell 7. Loading its Archive module in Windows
		// PowerShell 5 can select a .NET overload that runtime doesn't have.
		const expand = (shell) => execute(
			shell,
			[
				'-NoProfile',
				'-NonInteractive',
				'-Command',
				'Expand-Archive -LiteralPath $env:DSH_ZIP -DestinationPath $env:DSH_OUTPUT -ErrorAction Stop',
			],
			{ env: { ...process.env, DSH_ZIP: zip, DSH_OUTPUT: out } }
		);
		try {
			await expand('pwsh.exe');
		} catch (error) {
			// Only fall back when PowerShell 7 is absent. A failed extraction must fail the test.
			if (error.code !== 'ENOENT') throw error;
			await expand('powershell.exe');
		}
	} else if (process.platform === 'darwin') await execute('/usr/bin/ditto', ['-x', '-k', zip, out]);
	else await execute('python3', ['-m', 'zipfile', '-e', zip, out]);
	for (const [path, content] of Object.entries(sample))
		assert.deepEqual(await readFile(join(out, 'memory', path)), Buffer.from(content));
});

test('two indexes map 8 inputs to exactly 5 formal, one merged and two private with a narrow explicit date winner', async (t) => {
	const p = await setup(t, {
		'MEMORY.md':
			explicit +
			bullet('首批验收', 'A 客户首批验收日为 12 月 25 日。') +
			bullet('进度', '交付进度以外部看板为准。'),
		'AUTO_MEMORY.md':
			HEADER +
			bullet('偏好', '我的媳妇儿喜欢紫色。') +
			bullet('验收', 'A 客户首批验收日为 12 月 29 日。') +
			bullet('评审', '评审时先列风险的方法有效。') +
			bullet('旧接口', '客户要求保留旧接口直至认证结束。'),
		'hand.md': '手写未整理。',
	});
	const before = await planMigration(p.root, p.config);
	const info = await p.upgrade();
	assert.deepEqual([info.count, info.imported, info.merged, info.archived], [8, 5, 1, 2]);
	const book = await p.book();
	assert.deepEqual(
		book.items.map((i) => i.type),
		['reference', 'experience', 'project', 'project', 'Character']
	);
	assert.deepEqual(
		book.items.map((i) => i.id),
		before.imported.map((i) => i.id)
	);
	assert.equal(book.pending.length, 0);
	assert.equal(book.archive, undefined);
	assert.equal(book.migrationRows, undefined);
	assert.equal(info.remaining, undefined);
	const archived = before.mapping.filter((r) => r.destination === 'backup');
	assert.deepEqual(
		archived.map((r) => r.reason),
		['conflict-auto', 'handwritten']
	);
	assert.equal(archived[0].relatedId, book.items[2].id);
	assert.doesNotMatch(JSON.stringify(await p.report()), /29 日|手写未整理/u);
	await missing(join(p.root, 'TEMP_MEMORY'));
	assert.match(book.index, /25 日/u);
	assert.doesNotMatch(book.index, /29 日|手写/u);
	assert.doesNotMatch((await projectReminder(p.config, null, p.loc)).text, /29 日|手写|\.zip|AUTO_MEMORY/u);
	assert.ok(book.items.every((i) => i.session_id === null && i.extracted_at === null));
});

test('multiple words, punctuation, shared headings, sensitive title and hand ordering do not collapse independent facts', async (t) => {
	const p = await setup(t, {
		'MEMORY.md':
			'## Project Decisions / 2026\n- A 客户首批交付在下周。\n- B 客户首批交付在下月。\n## 项目约定（当前）\n- 上线前保留三轮验收。\n## token: synthetic-only\n- 用户的老婆喜欢紫色。\n',
	});
	const plan = await planMigration(p.root, p.config);
	assert.equal(plan.imported.length, 4);
	assert.equal(plan.imported[0].key, 'Project-Decisions-2026');
	assert.equal(plan.imported[1].text, 'B 客户首批交付在下月。');
	assert.deepEqual(
		plan.mapping.filter((r) => r.destination === 'backup').map((r) => r.reason),
		['sensitive']
	);
	await p.upgrade();
	assert.doesNotMatch(JSON.stringify(await p.report()), /synthetic-only/u);
});

test('same-source conflicts, different conditions and broken links stay private instead of claiming a winner', async (t) => {
	const p = await setup(t, {
		'MEMORY.md':
			bullet('日期', 'A 客户验收日期为 12 月 25 日。') +
			bullet('验收', 'A 客户验收日期为 12 月 28 日。') +
			bullet('合约', '本项目截止日期已确定。', 'topics/a.md') +
			bullet('交付', '客户交付范围已有约定。', 'topics/gone.md'),
		'AUTO_MEMORY.md':
			HEADER +
			bullet('日期', 'A 客户验收日期为 12 月 29 日。') +
			bullet('合约', '本项目截止日期已确定。', 'topics/b.md'),
		'topics/a.md': '只限第一批。',
		'topics/b.md': '只限第二批。',
	});
	const info = await p.upgrade();
	assert.equal(info.imported, 0);
	const book = await p.book();
	assert.equal(info.archived, 6);
	const mapping = await p.report();
	assert.equal(mapping.filter((a) => a.reason === 'conflict-ambiguous').length, 5);
	assert.equal(mapping.filter((a) => a.reason === 'broken-link').length, 1);
	assert.equal(book.pending.length, 0);
});

test('BOM on generated topics and automatic index, plus custom and canonical lists, preserve real 0.7 data', async (t) => {
	const topic = makeTopic('验收', '先向业主确认测试窗口。');
	const p = await setup(
		t,
		{
			'LAST.md': bullet('时间', 'A 客户首批验收在下周。', topic.path),
			'MEMORY.md': explicit,
			'AUTO_MEMORY.md': '\uFEFF' + automatic.replaceAll('\n', '\r\n'),
			[topic.path]: '\uFEFF' + topic.content.replaceAll('\n', '\r\n'),
		},
		{ indexFile: 'LAST.md' }
	);
	await p.upgrade();
	const book = await p.book();
	assert.equal(book.items[0].detail, '先向业主确认测试窗口。');
	assert.deepEqual(
		book.items.map((i) => i.type),
		['project', 'reference', 'Character']
	);
	assert.equal(
		await readFile(join(p.memory, 'LAST.md'), encoding),
		bullet('时间', 'A 客户首批验收在下周。', topic.path)
	);
});

test('257 saved plus 10 automatic notes keep both newest entries in the first 256 and older facts searchable', async (t) => {
	const p = await setup(t, {
		'MEMORY.md': Array.from({ length: 257 }, (_, i) =>
			bullet('里程碑' + i, '交付项目编号 X' + i + ' 的认证要求保留。')
		).join(''),
		'AUTO_MEMORY.md':
			HEADER +
			Array.from({ length: 10 }, (_, i) => bullet('里程碑' + i, '客户交付编号 Y' + i + ' 有特殊规则。')).join(''),
	});
	const info = await p.upgrade();
	assert.equal(info.imported, 267);
	const book = await p.book();
	assert.match(book.items[0].text, /X256/u);
	assert.match(book.items[1].text, /Y0/u);
	const reminder = await projectReminder(p.config, null, p.loc);
	assert.equal(reminder.source.count, 256);
	assert.doesNotMatch(reminder.text, /X0 /u);
	assert.match(await visibleSearch(book, { query: 'X0 ' }), /X0 /u);
});

for (const [label, files, code] of [
	[
		'a single new link mixed into legacy bullets',
		{ 'MEMORY.md': explicit + '- [验收](project/target.md)\n' },
		'migration-mixed',
	],
	['an unconfigured index', { 'PREVIOUS.md': explicit }, 'migration-index'],
	['an automatic file with no owner marker', { 'AUTO_MEMORY.md': 'handwritten only' }, 'migration-index'],
	[
		'a custom index missing beside a managed automatic file',
		{ 'NOTES.md': explicit, 'AUTO_MEMORY.md': automatic },
		'migration-index',
	],
	['an invalid UTF-8 detail', { ...defaultFiles, 'topics/detail.md': Buffer.from([0xff]) }, 'unreadable'],
	['a non-portable file', { ...defaultFiles, ['notes/' + 'a'.repeat(219) + '.md']: 'x' }, 'migration-limit'],
])
	test(label + ' pauses without writing a new index', async (t) => {
		if (process.platform === 'win32' && label === 'a non-portable file')
			return t.skip('long fixture construction requires extended paths');
		const p = await setup(t, files);
		await assert.rejects(p.upgrade(), (error) => error.message === code);
		await missing(join(p.root, STATE));
		for (const [path, bytes] of Object.entries(files))
			assert.deepEqual(await readFile(join(p.memory, path)), Buffer.from(bytes));
	});

test('refuse symlinks, junctions, hard links, duplicate project aliases and unregistered backup copies', async (t) => {
	const p = await setup(t);
	const linkPath = join(p.memory, 'subdir');
	await symlink(p.home, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
	await assert.rejects(p.upgrade(), /migration-unsafe/u);
	await rm(linkPath, { recursive: true, force: true });
	const alias = join(p.memory, 'copy');
	await link(join(p.memory, 'MEMORY.md'), alias);
	await assert.rejects(p.upgrade(), /migration-unsafe/u);
	await rm(alias);
	const other = join(dirname(p.root), 'copied-project');
	await cp(p.root, other, { recursive: true });
	const registry = await migrationRegistry(p.home);
	assert.ok(!registry.get(p.root).verified);
	assert.ok(!registry.get(other).verified);
	await assert.rejects(p.upgrade(), /migration-owner/u);
	await missing(join(p.root, STATE));
	await missing(join(other, STATE));
	await rm(join(other, '.project.json'));
	const runner = runtime(p);
	await runner.upgrades.started;
	assert.equal((await p.state()).migration.imported, 2);
	assert.equal(runner.upgrades.stats().paused, 1);
	await missing(join(other, STATE));
	await runner.dispose();
});

test('case-sensitive storage cannot produce an ambiguous backup for a case-insensitive destination', async (t) => {
	const p = await setup(t);
	await write(p.memory, 'notes/Brief.txt', 'A');
	const second = join(p.memory, 'notes/brief.txt');
	try {
		await writeFile(second, 'B', { flag: 'wx' });
	} catch (error) {
		if (error.code !== 'EEXIST') throw error;
		// On a folding filesystem there is only one file to preserve.
		assert.equal(await readFile(second, encoding), 'A');
		const info = await p.upgrade();
		assert.equal(info.zip.fileCount, 3);
		await verifyArchive(p.root, info.zip);
		return;
	}
	await assert.rejects(p.upgrade(), /migration-unsafe/u);
	assert.equal(await readFile(join(p.memory, 'notes/Brief.txt'), encoding), 'A');
	assert.equal(await readFile(second, encoding), 'B');
	assert.equal(await readFile(join(p.memory, 'MEMORY.md'), encoding), explicit);
	await missing(join(p.root, STATE));
	assert.deepEqual(await p.zips(), []);
});

test('a registered old path outside the normal slug is not silently upgraded', async (t) => {
	const p = await setup(t);
	const copy = join(dirname(p.root), 'manual-copy');
	await rename(p.root, copy);
	const runner = runtime(p);
	await runner.upgrades.started;
	assert.equal(runner.upgrades.stats().paused, 1);
	await missing(join(copy, STATE));
	assert.equal(await readFile(join(copy, 'memory', 'MEMORY.md'), encoding), explicit);
	await runner.dispose();
});

test('a shared 0.7 parent and an independent child upgrade in place without populating an empty sibling', async t => {
	const old = { 'TEAM.md': explicit, 'AUTO_MEMORY.md': automatic };
	const parent = await setup(t, old, { indexFile: 'TEAM.md' });
	const childText = bullet('前端', '前端验收由设计团队签字。');
	const child = await setup(t, { 'TEAM.md': childText }, parent.config, parent.home, 'active/frontend');
	const emptyPath = join(parent.projectRoot, 'backend');
	await mkdir(emptyPath);
	await rm(join(child.projectRoot, '.git'), { recursive: true });
	const emptyLocation = () => resolveProjectLocation({ dshHome: parent.home, projectRoot: emptyPath, create: false });
	const start = () => runtime({ ...parent, projectRoot: emptyPath }, false, [child.loc.projectRoot, emptyPath]);
	const first = start();
	await first.upgrades.started;
	assert.deepEqual(first.upgrades.stats(), { completed: 2, paused: 0, running: 0 });
	assert.equal(await emptyLocation(), undefined);
	const [backup] = await parent.zips();
	const [childBackup] = await child.zips();
	assert.notEqual(backup, childBackup);
	const archive = readZip(await readFile(backup));
	for (const [file, text] of Object.entries(old)) assert.equal(archive.get('memory/' + file).toString(), text);
	assert.equal(readZip(await readFile(childBackup)).get('memory/TEAM.md').toString(), childText);
	assert.equal((await parent.book()).items.length, 2);
	assert.equal((await child.book()).items.length, 1);
	const childIndex = await readFile(join(child.memory, 'MEMORY.md'), encoding);
	assert.match(childIndex, /前端验收/u);
	assert.doesNotMatch(childIndex, /紫色|外部看板/u);
	await first.dispose();

	await withProject(parent.loc, null, async root => rollback(root, await readLocked(root, parent.config)));
	await rm(join(parent.projectRoot, '.git'), { recursive: true });
	await writeFile(join(emptyPath, '.git'), 'gitdir: other');
	const again = start();
	await again.upgrades.started;
	assert.equal(again.upgrades.stats().completed, 0);
	const preview = await library(parent.loc, again.config);
	assert.ok(preview.migration.rolledBack);
	for (const [file, text] of Object.entries(old)) assert.equal(await readFile(join(parent.memory, file), encoding), text);
	await again.upgrades.run(parent.loc, 'migrate', preview.migration.id, async () => {});
	assert.equal((await parent.zips()).length, 3);
	assert.equal((await parent.book()).items.length, 2);
	assert.deepEqual(await child.zips(), [childBackup]);
	assert.equal(await readFile(join(child.memory, 'MEMORY.md'), encoding), childIndex);
	assert.equal(await emptyLocation(), undefined);
	await again.dispose();
});

test('migration refuses an otherwise valid library offered as a different workspace', async t => {
	const p = await setup(t);
	const child = join(p.loc.projectRoot, 'child');
	await mkdir(child);
	await assert.rejects(upgradeProject({ ...p.loc, projectRoot: child }, p.config), /migration-owner/u);
	assert.equal((await p.zips()).length, 0);
	await missing(join(p.root, STATE));
	assert.equal(await readFile(join(p.memory, 'MEMORY.md'), encoding), explicit);
});

test('startup upgrades inactive and auto-only libraries with loading off, skips completed projects, reports failures independently', async (t) => {
	const p = await setup(t, defaultFiles, { maxBytes: 0, autoExtract: false });
	const other = await setup(t, { 'AUTO_MEMORY.md': automatic }, {}, p.home, 'other');
	const bad = await setup(t, defaultFiles, {}, p.home, 'bad');
	const fresh = await setup(t, {}, {}, p.home, 'empty');
	const folder = await backupDirectory(bad.root, true);
	await rm(folder, { recursive: true });
	await writeFile(folder, 'not a directory');
	const first = runtime(p, true);
	await first.upgrades.started;
	assert.equal((await p.state()).migration.previousLimit, 0);
	assert.equal((await other.state()).migration.imported, 1);
	assert.deepEqual(first.upgrades.stats(), { completed: 2, paused: 1, running: 0 });
	assert.equal((await bad.zips().catch(() => [])).length, 0);
	assert.equal(await readFile(join(bad.memory, 'AUTO_MEMORY.md'), encoding), automatic);
	assert.equal(first.logs.length, 1);
	assert.match(first.logs[0], /migration paused/u);
	assert.doesNotMatch(JSON.stringify(first.logs), /\.zip|to organize/u);
	await missing(join(bad.root, STATE));
	await missing(join(fresh.root, STATE));
	await first.dispose();
	await rm(folder);
	const next = runtime(p);
	await next.upgrades.started;
	assert.deepEqual(next.upgrades.stats(), { completed: 1, paused: 0, running: 0 });
	assert.equal((await p.zips()).length, 1);
	assert.equal((await other.zips()).length, 1);
	assert.equal((await bad.zips()).length, 1);
	await next.dispose();
});

test('a stalled archive does not block safe preloading or status, and disposal cancels work before commitment', async (t) => {
	const p = await setup(t);
	const dir = await backupDirectory(p.root, true);
	const hold = Promise.withResolvers(),
		entered = Promise.withResolvers();
	const lock = withDirectoryLock(dir, async () => {
		entered.resolve();
		await hold.promise;
	});
	await entered.promise;
	const run = runtime(p);
	try {
		const started = performance.now();
		const reminder = await projectReminder(run.config, null, p.loc);
		assert.match(reminder.text, /媳妇儿|妻子/u);
		assert.match(reminder.text, /upgrade in progress/u);
		assert.ok(performance.now() - started < 1500);
		assert.equal(run.upgrades.status(p.root).phase, 'backing-up');
		const cancel = new AbortController();
		const detached = library(p.loc, run.config, cancel.signal);
		cancel.abort();
		await assert.rejects(detached, { name: 'AbortError' });
		await run.dispose();
		await missing(join(p.root, STATE));
		assert.equal(await readFile(join(p.memory, 'MEMORY.md'), encoding), explicit);
	} finally {
		hold.resolve();
		await lock;
	}
	const restarted = runtime(p);
	await restarted.upgrades.started;
	assert.equal((await p.state()).migration.imported, 2);
	await restarted.dispose();
});

test('v7 corrections and methods go directly to experience while personal experience remains Character', async (t) => {
	const p = await setup(t, {
		'MEMORY.md': bullet('反馈', '评审时先列风险更有效。') + bullet('经验', '同事小林有五年排障经验。'),
		'AUTO_MEMORY.md': HEADER + bullet('排查经验', '同步断联时先授时再握手可以恢复连接。'),
	});
	await p.upgrade();
	const book = await p.book();
	assert.deepEqual(book.issues, []);
	assert.equal(book.pending.length, 0);
	assert.equal(book.items.length, 3);
	for (const item of book.items) {
		const type = item.text.includes('小林') ? 'Character' : 'experience';
		assert.equal(item.type, type);
		assert.ok(item.path.startsWith(type + '/'));
		assert.ok(item.raw.includes('type: "' + type + '"'));
	}
	await missing(join(p.memory, 'feedback'));
});

test('v7 migration distinguishes the user/message event from actual mentions of the user', async t => {
	const p = await setup(t, {
		'MEMORY.md': [
			'## Project layout',
			'- `index.js` restores the saved `user/message` event at the start of each turn.',
			'- The user reviews each user/message event before sending a reply.',
			'## Events',
			'- 入口在收到 user/message 后刷新状态。',
			'- See https://example.org/user/message for the event schema.',
		].join('\n'),
	});
	const result = await p.upgrade();
	assert.equal(result.imported, 4);
	const book = await p.book();
	assert.deepEqual(book.issues, []);
	for (const [marker, type] of [['index.js', 'project'], ['The user', 'Character'], ['入口', 'project'], ['https://', 'reference']]) {
		const item = book.items.find(row => row.text.includes(marker));
		assert.equal(item?.type, type, marker);
		assert.ok(item.path.startsWith(type + '/'));
		assert.ok(item.text.includes('user/message'));
	}
});

test('a pre-rename rollback does not claim an existing handwritten experience directory', async (t) => {
	const name = 'experience/field-notes.md';
	const content = '旧项目自带的手写现场记录。';
	const p = await setup(t, { ...defaultFiles, [name]: content });
	await p.upgrade();
	const state = await p.state();
	const info = state.migration;
	const snapshot = join(p.root, '.memory-state/migration', info.backup + '.json');
	const prior = JSON.parse(await readFile(snapshot, encoding));
	// The earlier build enumerated feedback/, never experience/. Recreate
	// that snapshot with the same original ZIP and no ownership of this file.
	delete prior.trackedTypes;
	prior.preexisting = prior.preexisting.filter((p) => p !== 'memory/' + name);
	const raw = JSON.stringify(prior);
	info.backupHash = hash(raw);
	await writeFile(snapshot, raw);
	await writeFile(join(p.root, STATE), JSON.stringify(state));
	await withProject(p.loc, null, async (root) => rollback(root, await readLocked(root, p.config)));
	assert.equal(await readFile(join(p.memory, name), encoding), content);
	assert.equal(await readFile(join(p.memory, 'MEMORY.md'), encoding), explicit);
});

test('rollback survives reactivation, and only a fresh preview ID can request a new archive generation', async (t) => {
	const p = await setup(t);
	await p.upgrade();
	const [initial] = await p.zips();
	const originalHash = hash(await readFile(initial));
	await write(p.memory, 'notes/added.md', 'added after migration');
	await withProject(p.loc, null, async (root) => rollback(root, await readLocked(root, p.config)));
	const run = runtime(p);
	await run.upgrades.started;
	const preview = await library(p.loc, run.config);
	assert.ok(preview.migration.rolledBack);
	assert.equal((await p.zips()).length, 2);
	const newer = preview.migration.preservedZip;
	assert.match(newer.name, /^memory-v0\.8\.0-rollback-/u);
	const dir = await verifyArchive(p.root, newer);
	const current = readZip(await readFile(join(dir, newer.name)));
	assert.equal(current.get('memory/notes/added.md').toString(), 'added after migration');
	assert.equal(JSON.parse(current.get('manifest.json')).sourceFormat, '0.8.0');
	assert.equal(await readFile(join(p.memory, 'notes/added.md'), encoding), 'added after migration');
	await run.upgrades.run(p.loc, 'migrate', preview.migration.id, async () => {});
	assert.equal((await p.zips()).length, 3);
	assert.equal(hash(await readFile(initial)), originalHash);
	await assert.rejects(
		run.upgrades.run(p.loc, 'migrate', preview.migration.id, async () => {}),
		/stale/u
	);
	await run.dispose();
});

for (const [name, modify] of [
	['new note', (p) => write(p.memory, 'new.md', 'new')],
	['new attachment', (p) => write(p.memory, 'asset.bin', Buffer.from([0]))],
	['deleted file', (p) => rm(join(p.memory, 'notes/other.bin'))],
	['renamed file', (p) => rename(join(p.memory, 'notes/other.bin'), join(p.memory, 'notes/new.bin'))],
	['single changed byte', (p) => write(p.memory, 'notes/other.bin', Buffer.from([3]))],
	['changed identity', (p) => write(p.root, '.project.json', JSON.stringify({ path: p.home }))],
	['damaged ZIP', async (p) => truncate((await p.zips())[0], 64)],
])
	test('a ' + name + ' after ZIP publication prevents the switch', async (t) => {
		const p = await setup(t, { ...defaultFiles, 'notes/other.bin': Buffer.from([1]) });
		let call = 0;
		await assert.rejects(
			p.upgrade({
				verify: async () => {
					if (++call === 2) await modify(p);
				},
			}),
			/migration-(?:owner|changed)|backup-invalid/u
		);
		assert.ok(call >= 2);
		assert.equal(await readFile(join(p.memory, 'MEMORY.md'), encoding), explicit);
		assert.equal(await readFile(join(p.memory, 'AUTO_MEMORY.md'), encoding), automatic);
		await missing(join(p.root, STATE));
		await missing(join(p.root, INTENT));
	});

test('a truncated earlier archive is retained, never trusted or overwritten, and a changed source produces a new ZIP', async (t) => {
	const p = await setup(t);
	const make = async () => archiveMemory(p.root, await scanMemory(p.root), 'MEMORY.md', null);
	const a = await make();
	assert.deepEqual(await make(), a);
	const [one] = await p.zips();
	await truncate(one, 10);
	const b = await make();
	assert.notEqual(b.name, a.name);
	assert.equal((await stat(one)).size, 10);
	await write(p.memory, 'notes/new.md', 'new data');
	const info = await p.upgrade();
	assert.ok(![a.name, b.name].includes(info.zip.name));
	assert.equal((await p.zips()).length, 3);
	await verifyArchive(p.root, info.zip);
});

// Stop a real writer at file-system boundaries. No runtime test switches.
const actor = String.raw`
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {basename,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
const [step, modulePath, configJSON, locJSON] = process.argv.slice(1);
const phase=step.replace(/^rollback-/u,'');
const {open,rename,link,unlink,copyFile}=fs;
fs.open=async (path,flags,...options)=>{
	if(phase==='source-denied'&&basename(path)==='MEMORY.md')throw Object.assign(new Error('source denied'),{code:'EACCES'});
	// Fallback publishes new files via O_EXCL when the volume has no link().
	if(flags==='wx' && ((phase==='state' && basename(path)==='state.json') ||
			(phase==='record' && basename(path).startsWith('legacy-')))) {
		const fd=await open(path,flags,...options);
		const close=fd.close.bind(fd);
		fd.close=async()=>{await close();process.exit(86)};
		return fd;
	}
	if(phase==='partial-target' && flags==='wx' && basename(path).startsWith('legacy-')) {
		const fd=await open(path,flags,...options);
		await fd.writeFile('---\nid: ');
		process.exit(86);
	}
	if(String(path).endsWith('.zip.partial') && flags==='wx') {
		if(phase==='denied') throw Object.assign(new Error('denied'),{code:'EACCES'});
		const fd=await open(path,flags,...options);
		const write=fd.writeFile.bind(fd);
		fd.writeFile=async bytes=>{
			await write(bytes);
			if(phase==='full'||phase==='cleanup-locked')throw Object.assign(new Error('full'),{code:'ENOSPC'});
			if(phase==='writing')process.exit(86);
		};
		return fd;
	}
	return open(path,flags,...options);
};
fs.copyFile=async(from,to,...options)=>{
	await copyFile(from,to,...options);
	if(phase==='linked'&&String(to).endsWith('.zip'))process.exit(86);
};
fs.link=async (from,to)=>{
	if(phase==='fallback'||phase==='partial-target')throw Object.assign(new Error('unavailable'),{code:'ENOTSUP'});
	await link(from,to);
	if(phase==='linked'&&String(to).endsWith('.zip'))process.exit(86);
	if(phase==='record'&&basename(to).startsWith('legacy-'))process.exit(86);
	if(phase==='state'&&basename(to)==='state.json')process.exit(86);
};
fs.rename=async(from,to)=>{
	if(phase==='verified'&&basename(to)==='committed.json')process.exit(86);
	await rename(from,to);
	if(phase==='committed'&&basename(to)==='committed.json')process.exit(86);
	if(phase==='index'&&basename(to)==='MEMORY.md')process.exit(86);
	if(phase==='slow-index'&&basename(to)==='MEMORY.md'){
		const home=JSON.parse(configJSON).dshHome;
		await fs.writeFile(join(home,'switched'),'1');
		for(let i=0;i<500;i++){
			if(await fs.stat(join(home,'resume')).catch(()=>undefined))break;
			await delay(10);
		}
	}
	if(phase==='state'&&basename(to)==='state.json')process.exit(86);
};
fs.unlink=async path=>{
	if(phase==='cleanup-locked'&&String(path).endsWith('.zip.partial'))throw Object.assign(new Error('locked'),{code:'EBUSY'});
	await unlink(path);
	if(phase==='published'&&String(path).endsWith('.zip.partial'))process.exit(86);
	if(phase==='auto'&&basename(path)==='AUTO_MEMORY.md')process.exit(86);
};
syncBuiltinESMExports();
const {upgradeProject}=await import(modulePath);
try{
 if (step.startsWith('rollback-')) {
   const {withProject}=await import(new URL('./transactions.js',modulePath));
   const {readLocked}=await import(new URL('./library.js',modulePath));
   const {rollback}=await import(new URL('./migration.js',modulePath));
   await withProject(JSON.parse(locJSON),null,async root=>rollback(root,await readLocked(root,JSON.parse(configJSON))));
   console.log('restored');
 } else {
   const res=await upgradeProject(JSON.parse(locJSON),JSON.parse(configJSON));
   console.log(res?.imported??0);
 }
}catch(error){
 if(['migration-unsafe','backup-space','backup-failed','backup-access','rollback-changed'].includes(error.message))console.log(error.message);
 else if(error.code==='ENOSPC'||error.code==='EACCES')console.log(error.code);
 else throw error;
}
`;
function launch(p, phase) {
	return execute(
		process.execPath,
		[
			'--input-type=module',
			'-e',
			actor,
			phase,
			new URL('../lib/upgrade.js', import.meta.url).href,
			JSON.stringify(p.config),
			JSON.stringify(p.loc),
		],
		{ timeout: 60000 }
	);
}

for (const phase of ['writing', 'linked', 'published', 'verified', 'committed', 'record', 'index', 'auto', 'state'])
	test('a process crash at ' + phase + ' is recoverable and never duplicates the ZIP or formal facts', async (t) => {
		const p = await setup(t);
		await assert.rejects(launch(p, phase), (e) => e.code === 86);
		if (['writing', 'linked', 'published', 'verified'].includes(phase)) {
			assert.equal(await readFile(join(p.memory, 'MEMORY.md'), encoding), explicit);
			assert.equal(await readFile(join(p.memory, 'AUTO_MEMORY.md'), encoding), automatic);
		}
		const run = runtime(p);
		await run.upgrades.started;
		assert.equal(run.upgrades.stats().paused, 0, JSON.stringify(run.logs));
		const state = await p.state();
		assert.equal(state.migration.imported, 2);
		assert.equal(state.order.length, 2);
		await missing(join(p.root, INTENT));
		await missing(join(p.memory, 'AUTO_MEMORY.md'));
		const dir = await verifyArchive(p.root, state.migration.zip);
		assert.equal((await p.zips()).length, 1);
		assert.deepEqual(await backupNames(dir), [state.migration.zip.name]);
		await run.dispose();
	});

for (const [kind, code] of [
	['denied', 'EACCES'],
	['full', 'ENOSPC'],
])
	test('a ' + kind + ' backup aborts before any memory change and leaves no completed ZIP', async (t) => {
		const p = await setup(t);
		assert.equal((await launch(p, kind)).stdout.trim(), code);
		assert.equal(await readFile(join(p.memory, 'MEMORY.md'), encoding), explicit);
		assert.equal(await readFile(join(p.memory, 'AUTO_MEMORY.md'), encoding), automatic);
		assert.deepEqual(await readdir(await backupDirectory(p.root)), []);
		await missing(join(p.root, STATE));
		await missing(join(p.root, INTENT));
		assert.equal((await p.upgrade()).imported, 2);
	});

test('exclusive fallback produces a valid ZIP if the filesystem has no hard links', async (t) => {
	const p = await setup(t, sample);
	assert.equal((await launch(p, 'fallback')).stdout.trim(), '2');
	const [path] = await p.zips();
	const state = await p.state();
	await verifyArchive(p.root, state.migration.zip);
	const zip = readZip(await readFile(path));
	assert.deepEqual(zip.get('memory/notes/附件.bin'), sample['notes/附件.bin']);
});

test('source permission denial never turns into a backup error or a usable preview', async (t) => {
	const p = await setup(t);
	assert.equal((await launch(p, 'source-denied')).stdout.trim(), 'migration-unsafe');
	assert.equal(await readFile(join(p.memory, 'MEMORY.md'), encoding), explicit);
	await missing(join(p.root, STATE));
	assert.deepEqual(await p.zips(), []);
});

test('a locked partial file preserves the original disk-full error and is cleared on retry', async (t) => {
	const p = await setup(t);
	assert.equal((await launch(p, 'cleanup-locked')).stdout.trim(), 'ENOSPC');
	const dir = await backupDirectory(p.root);
	const partial = await backupNames(dir);
	assert.equal(partial.length, 1);
	assert.ok(partial[0].endsWith('.zip.partial'));
	assert.equal(await readFile(join(p.memory, 'MEMORY.md'), encoding), explicit);
	await missing(join(p.root, STATE));
	const info = await p.upgrade();
	assert.deepEqual(await backupNames(dir), [info.zip.name]);
	await verifyArchive(p.root, info.zip);
});

test('a partial target on a volume without hard links stops recovery and preserves both the ZIP and the unknown file', async (t) => {
	const p = await setup(t);
	await assert.rejects(launch(p, 'partial-target'), (e) => e.code === 86);
	const journal = JSON.parse(await readFile(join(p.root, INTENT), encoding));
	const partial = join(p.root, journal.changes[0].path);
	await assert.rejects(p.upgrade(), /recovery/u);
	assert.equal(await readFile(partial, encoding), '---\nid: ');
	assert.equal(await readFile(join(p.memory, 'MEMORY.md'), encoding), explicit);
	assert.equal((await p.zips()).length, 1);
	await verifyArchive(p.root, journal.migration.zip);
	await rename(partial, join(p.home, 'preserved-incomplete.md'));
	await p.upgrade();
	assert.equal((await p.book()).items.length, 2);
	assert.equal((await p.zips()).length, 1);
});

test('a third version interrupts recovery instead of overwriting external edits', async (t) => {
	const p = await setup(t);
	await assert.rejects(launch(p, 'committed'), (e) => e.code === 86);
	await write(p.memory, 'MEMORY.md', 'external');
	const run = runtime(p);
	await run.upgrades.started;
	assert.equal(run.upgrades.status(p.root).issue, 'recovery');
	assert.equal(await readFile(join(p.memory, 'MEMORY.md'), encoding), 'external');
	assert.ok(await stat(join(p.root, INTENT)));
	const [zip] = await p.zips();
	assert.equal(
		readZip(await readFile(zip))
			.get('memory/MEMORY.md')
			.toString(),
		explicit
	);
	await run.dispose();
});

test('replay checks the independently stored backup before changing the first file', async (t) => {
	const p = await setup(t);
	await assert.rejects(launch(p, 'committed'), (e) => e.code === 86);
	const [zip] = await p.zips();
	await truncate(zip, 12);
	await assert.rejects(p.upgrade(), /recovery/u);
	assert.equal(await readFile(join(p.memory, 'MEMORY.md'), encoding), explicit);
	await missing(join(p.root, STATE));
});

test('three independent processes publish one archive and one generation', async (t) => {
	const p = await setup(t);
	const results = await Promise.all([launch(p, 'normal'), launch(p, 'normal'), launch(p, 'normal')]);
	assert.deepEqual(results.map((r) => Number(r.stdout)).sort(), [0, 0, 2]);
	assert.equal((await p.zips()).length, 1);
	assert.equal((await p.state()).store_revision, 1);
	assert.equal((await p.book()).items.length, 2);
});

test('a second host starts between index and state publication without reporting a mixed library', async (t) => {
	const p = await setup(t);
	const writer = launch(p, 'slow-index');
	const marker = join(p.home, 'switched');
	for (let i = 0; i < 400 && !(await stat(marker).catch(() => undefined)); i++)
		await new Promise((resolve) => setTimeout(resolve, 10));
	assert.ok(await stat(marker));
	await missing(join(p.root, STATE));
	assert.ok(await stat(join(p.root, INTENT)));
	const run = runtime(p);
	try {
		const first = projectReminder(run.config, null, p.loc);
		await new Promise((resolve) => setTimeout(resolve, 100));
		await writeFile(join(p.home, 'resume'), '1');
		assert.equal((await writer).stdout.trim(), '2');
		const result = await first;
		await run.upgrades.started;
		assert.equal(run.upgrades.stats().paused, 0, JSON.stringify(run.logs));
		assert.equal(result.source.count, 2);
		assert.equal((await p.zips()).length, 1);
		assert.equal((await p.state()).store_revision, 1);
	} finally {
		await run.dispose();
	}
});

test('technical titles keep an explicit customer rationale without importing an applicable instruction', async (t) => {
	const p = await setup(t, {
		'MEMORY.md':
			'## Build / Release\n- AGENTS.md 要求使用兼容模式，因为客户的认证流程需保留旧接口。\n- 项目架构采用分层。\n- 客户约定接口返回 Result<T>。\n',
	});
	const result = await p.upgrade();
	assert.equal(result.imported, 2);
	const book = await p.book();
	assert.match(book.index, /使用兼容模式，因为客户的认证流程需保留旧接口/u);
	assert.match(book.index, /Result〈T〉/u);
	assert.doesNotMatch(book.index, /AGENTS|架构/u);
	assert.ok((await p.report()).some((row) => row.reason === 'excluded'));
});

test('migration retains subjects from names, environments, headings, date labels and links in both index and tool view', async (t) => {
	const p = await setup(t, {
		'MEMORY.md':
			bullet('妈妈', '喜欢紫色。') +
			bullet('妻子', '喜欢紫色。') +
			bullet('张三', '喜欢紫色。') +
			bullet('李四', '喜欢紫色。') +
			bullet('客户甲', '验收日为 12 月 25 日。') +
			bullet('阶段一', '12 月 25 日发布。') +
			bullet('前端', '项目使用端口 5432。') +
			bullet('上线日期', '2026-12-25') +
			bullet('Staging 看板', 'https://staging.example.org') +
			'## 爸爸\n- 喜欢紫色。\n',
		'AUTO_MEMORY.md':
			HEADER +
			bullet('客户乙', '验收日为 12 月 29 日。') +
			bullet('阶段二', '1 月 15 日发布。') +
			bullet('后端', '项目使用端口 5432。'),
	});
	const info = await p.upgrade();
	assert.equal(info.imported, 13);
	assert.equal(info.merged, 0);
	const book = await p.book();
	for (const subject of [
		'妈妈',
		'妻子',
		'张三',
		'李四',
		'爸爸',
		'客户甲',
		'客户乙',
		'阶段一',
		'阶段二',
		'前端',
		'后端',
		'上线日期',
		'Staging 看板',
	]) {
		const found = book.items.find((i) => i.text.includes(subject));
		assert.ok(found, subject);
		assert.ok(book.index.includes(subject));
		assert.ok(visibleView(book, found.path).includes(subject));
		assert.ok((await visibleSearch(book, { query: subject })).includes(subject));
	}
});

test('a preference missing its subject stays in backup and named services retain their own scope', async (t) => {
	const p = await setup(t, {
		'MEMORY.md':
			'- 喜欢紫色。\n' +
			bullet('偏好', '擅长摄影。') +
			bullet('青松', '项目使用端口 5432。') +
			bullet('红杉', '项目使用端口 5432。') +
			'## 妈妈\n' +
			bullet('偏好', '喜欢紫色。'),
	});
	const info = await p.upgrade();
	assert.deepEqual([info.imported, info.archived, info.merged], [3, 2, 0]);
	const book = await p.book();
	assert.equal((await p.report()).filter((row) => row.reason === 'unclassified').length, 2);
	assert.ok(book.items.some((item) => item.text === '妈妈：喜欢紫色。'));
	for (const name of ['青松', '红杉']) assert.ok(book.items.some((item) => item.text.includes(name)));
});

test('equivalent date spellings merge and changed English or slash dates stay out of the live library', async (t) => {
	for (const [a, b, reason] of [
		['Project deadline is Dec 25.', 'Project deadline moved to 29 December.', 'conflict-auto'],
		['Project deadline is Jan 1, 2027.', 'Project deadline is 2027/01/01.', 'merged'],
		['Project deadline is Dec 25.', 'Project deadline moved to 25 December.', 'merged'],
		['项目验收日期为12月25日。', '项目验收日定于12/25。', 'merged'],
		['本项目截止日是 12 月 25 日。', '本项目截止日期改为 12/29。', 'conflict-auto'],
		['项目验收日为 12 月 25 日。', '项目验收日为12/29。', 'conflict-auto'],
		['本项目交付在 2026-12-25。', '本项目交付在 2026/12/25。', 'merged'],
	]) {
		const p = await setup(t, { 'MEMORY.md': bullet('日期', a), 'AUTO_MEMORY.md': HEADER + bullet('日期', b) });
		const plan = await planMigration(p.root, p.config);
		assert.equal(plan.imported.length, 1);
		assert.equal(plan.imported[0].text, a);
		assert.equal(plan.mapping[1].reason, reason);
	}
	assert.notEqual(canonical('see docs/12/25'), canonical('see docs/12/29'));
	assert.notEqual(canonical('v1-2'), canonical('v1-3'));
});

test('adjacent headings and a case variant of a hidden configured index do not create phantom notes', async (t) => {
	const p = await setup(
		t,
		{
			'.old.md': '\uFEFF# Project Memory\r\n\r\n## Preferences\r\n' + explicit,
			'AUTO_MEMORY.md': automatic.replaceAll('\n', '\r\n'),
		},
		{ indexFile: '.OLD.md' }
	);
	const info = await p.upgrade();
	assert.equal(info.count, 2);
	assert.equal(info.imported, 2);
	assert.equal(info.archived, 0);
	assert.ok((await p.book()).index.includes('紫色'));
});

test('unsafe source layout is separate from a failed backup and is not previewed', async (t) => {
	for (const name of ['topics', 'project', 'linked-topics']) {
		const p = await setup(t);
		if (name === 'linked-topics')
			await symlink(p.home, join(p.memory, 'topics'), process.platform === 'win32' ? 'junction' : 'dir');
		else await write(p.memory, name, 'reserved directory collision');
		const r = runtime(p);
		await r.upgrades.started;
		assert.equal(r.upgrades.status(p.root).issue, 'migration-unsafe');
		const preview = await library(p.loc, r.config);
		assert.equal(preview.items.length, 0);
		await missing(join(p.root, STATE));
		await r.dispose();
	}
});

test('a damaged pending index blocks rollback, and a broken or empty restored library retains the independent ZIP', async (t) => {
	const p = await setup(t);
	const m = await p.upgrade();
	const temp = 'TEMP_MEMORY/TEMP_MEMORY.md';
	const restore = () => withProject(p.loc, null, async (root) => rollback(root, await readLocked(root, p.config)));
	await write(p.root, temp, Buffer.from([0xff]));
	await assert.rejects(restore(), /rollback-changed/u);
	assert.equal((await p.state()).migration.rolledBack, undefined);
	assert.deepEqual(await readFile(join(p.root, temp)), Buffer.from([0xff]));
	await rm(join(p.root, temp));
	await restore();
	await write(p.memory, 'MEMORY.md', Buffer.from([0xff]));
	for (const reason of ['migration-unsafe', 'migration-mixed', 'migration-index']) {
		if (reason === 'migration-mixed') await write(p.memory, 'MEMORY.md', explicit + '- [project](project/a.md)\n');
		if (reason === 'migration-index') {
			await rm(join(p.memory, 'MEMORY.md'));
			await rm(join(p.memory, 'AUTO_MEMORY.md'));
		}
		const after = await p.book();
		assert.equal(after.migration.rolledBack, true);
		assert.equal(after.migration.issue, reason);
		assert.equal(after.migration.zip.name, m.zip.name);
		assert.equal(after.migration.id, undefined);
		assert.equal(after.items.length, 0);
	}
});

test('foreground access coordinates recovery when both the state and unfinished journal exist on startup', async (t) => {
	const p = await setup(t);
	await p.upgrade();
	await write(p.root, INTENT, 'broken transaction');
	const r = runtime(p);
	const page = await library(p.loc, r.config);
	await r.upgrades.started;
	assert.equal(page.migration.issue, 'recovery');
	assert.equal(page.items.length, 0);
	assert.equal(r.upgrades.status(p.root).issue, 'recovery');
	assert.equal(await readFile(join(p.root, INTENT), encoding), 'broken transaction');
	await r.dispose();
});

test('a stale retry leaves the original migration error and retry handle intact', async (t) => {
	const p = await setup(t);
	await write(p.home, 'backups', 'blocked');
	const r = runtime(p);
	await r.upgrades.started;
	const before = await library(p.loc, r.config);
	assert.equal(before.migration.issue, 'backup-failed');
	await rm(join(p.home, 'backups'));
	for (const code of ['stale', 'forbidden']) {
		let calls = 0;
		await assert.rejects(
			r.upgrades.run(p.loc, 'retry-migration', before.migration.id, async () => {
				if (++calls === 2) invalid(code);
			}),
			(e) => e.message === code
		);
		const next = await library(p.loc, r.config);
		assert.equal(next.migration.id, before.migration.id);
		assert.equal(next.migration.issue, 'backup-failed');
		assert.equal(next.items.length, 2);
	}
	await r.upgrades.run(p.loc, 'retry-migration', before.migration.id, async () => {});
	assert.equal((await p.book()).items.length, 2);
	await r.dispose();
});

test('on headless exit, abort an unrelated background lock waiter while finishing the active project', async (t) => {
	const p = await setup(t);
	const old = await setup(t, defaultFiles, {}, p.home, 'zother');
	const hold = Promise.withResolvers(),
		entered = Promise.withResolvers();
	const blocked = withDirectoryLock(await backupDirectory(old.root, true), async () => {
		entered.resolve();
		await hold.promise;
	});
	await entered.promise;
	const r = runtime(p, true);
	const timeout = setTimeout(() => hold.resolve(), 4000);
	try {
		for (let i = 0; i < 200 && r.upgrades.status(old.root).phase !== 'backing-up'; i++)
			await new Promise((resolve) => setTimeout(resolve, 10));
		assert.equal(r.upgrades.status(old.root).phase, 'backing-up');
		const at = performance.now();
		await r.dispose();
		assert.ok(performance.now() - at < 1500);
		assert.equal((await p.state()).migration.imported, 2);
		await missing(join(old.root, STATE));
	} finally {
		clearTimeout(timeout);
		hold.resolve();
		await blocked;
	}
	const resumed = runtime(p);
	await resumed.upgrades.started;
	assert.equal((await old.state()).migration.imported, 2);
	await resumed.dispose();
});

test(
	'external volume case aliases are ambiguous even without probing the offline volume',
	{ skip: !['win32', 'darwin'].includes(process.platform) },
	async (t) => {
		const p = await setup(t);
		const other =
			process.platform === 'win32'
				? p.home.toLowerCase().startsWith('d:')
					? 'E:\\Archive\\Demo'
					: 'D:\\Archive\\Demo'
				: '/Volumes/SyntheticOffline/Work/Demo';
		const alias = other.toLowerCase();
		const names = [other, alias].map(
			(path, i) => encodeProjectSlug(path) + (i ? '-' + sha1Hex(path).slice(0, 8) : '')
		);
		for (const [i, path] of [other, alias].entries()) {
			const root = join(p.home, 'projects', names[i]);
			await write(root, '.project.json', JSON.stringify({ path }));
			await write(root, 'memory/MEMORY.md', explicit);
		}
		const reg = await migrationRegistry(p.home);
		for (const name of names) assert.ok(!reg.get(join(p.home, 'projects', name)).verified);
	}
);

test('an offline case collision is checked again when the actual case-sensitive macOS workspace is opened',
	{ skip: process.platform !== 'darwin' }, async t => {
		const p = await setup(t, {});
		const disk = '/Volumes/SyntheticCaseSensitive/';
		const paths = [disk + 'Demo', disk + 'demo'];
		for (const [i, path] of paths.entries()) {
			const slug = encodeProjectSlug(path) + (i ? '-' + sha1Hex(path).slice(0, 8) : '');
			const root = join(p.home, 'projects', slug);
			await write(root, '.project.json', JSON.stringify({ path }));
			await write(root, 'memory/MEMORY.md', i ? explicit : bullet('交付', '验收由交付人确认。'));
		}
		const realpath = fs.realpath;
		const touched = [];
		fs.realpath = async (path, ...args) => {
			if (!String(path).startsWith(disk)) return realpath(path, ...args);
			touched.push(path);
			return path;
		};
		syncBuiltinESMExports();
		const host = runtime(p);
		try {
			await host.upgrades.started;
			assert.deepEqual(touched, [], 'startup must not touch an unrelated drive');
			const results = [];
			for (const projectRoot of paths) {
				const loc = await resolveProjectLocation({ dshHome: p.home, projectRoot, create: false });
				assert.equal(loc.projectRoot, projectRoot);
				const book = await library(loc, host.config);
				assert.equal(book.migration.imported, 1);
				results.push(book.items[0].text);
			}
			assert.match(results[0], /验收/u);
			assert.match(results[1], /紫色/u);
			assert.ok(touched.length > 0);
		} finally {
			await host.dispose();
			fs.realpath = realpath;
			syncBuiltinESMExports();
		}
	});

test('a bad ZIP timestamp does not stop migration and pre-commit rejection discards only its own private JSON', async (t) => {
	const p = await setup(t);
	const dir = await backupDirectory(p.root, true);
	const strange = 'memory-v0.7.0-20269999T999999Z-000000000000.zip';
	await write(dir, strange, 'user archive');
	let n = 0;
	await assert.rejects(
		p.upgrade({
			verify: async () => {
				if (++n === 3) await write(p.memory, 'new.bin', 'changed');
			},
		}),
		/migration-changed/u
	);
	assert.equal(n, 3);
	assert.deepEqual(await readdir(join(p.root, '.memory-state/migration')), []);
	assert.equal(await readFile(join(dir, strange), encoding), 'user archive');
	const m = await p.upgrade();
	await verifyArchive(p.root, m.zip);
	assert.equal(m.imported, 2);
});

// Return a full destination only for this project's test backup.
function fullDestination(t, p) {
	const original = fs.statfs;
	let count = 0,
		full = true;
	t.mock.method(fs, 'statfs', async (path, flags) => {
		if (full && String(path).startsWith(join(p.home, 'backups'))) {
			count++;
			return { bsize: 1n, bavail: 0n };
		}
		return original(path, flags);
	});
	syncBuiltinESMExports();
	t.after(() => {
		t.mock.restoreAll();
		syncBuiltinESMExports();
	});
	return {
		attempts: () => count,
		release: () => {
			full = false;
		},
	};
}

test('temporary failure backs off, polling stays read-only and a real request recovers silently', async (t) => {
	const p = await setup(t);
	const disk = fullDestination(t, p);
	let time = 1_800_000_000_000;
	t.mock.method(Date, 'now', () => time);
	const r = runtime(p);
	try {
		await r.upgrades.started;
		const paused = await library(p.loc, r.config);
		assert.equal(paused.migration.issue, 'backup-space');
		assert.equal(disk.attempts(), 1);
		time += 29_999;
		assert.equal((await library(p.loc, r.config)).migration.id, paused.migration.id);
		assert.equal(disk.attempts(), 1);
		time++;
		assert.equal((await library(p.loc, r.config)).migration.issue, 'backup-space');
		assert.equal(disk.attempts(), 2);
		assert.equal(r.logs.length, 1);
		disk.release();
		time += 119_999;
		assert.equal((await library(p.loc, r.config)).migration.issue, 'backup-space');
		time++;
		assert.equal(
			(await library(p.loc, r.config, null, { owner: true, passive: true })).migration.issue,
			'backup-space'
		);
		await missing(join(p.root, STATE));
		await Promise.all([library(p.loc, r.config), library(p.loc, r.config)]);
		assert.equal((await p.state()).migration.imported, 2);
		assert.equal((await p.zips()).length, 1);
		assert.equal(r.upgrades.stats().paused, 0);
		assert.equal(r.logs.length, 1);
	} finally {
		await r.dispose();
	}
});

test('only three transient retries are automatic and a manual retry resets the budget', async (t) => {
	const p = await setup(t);
	const disk = fullDestination(t, p);
	let time = 1_800_000_000_000;
	t.mock.method(Date, 'now', () => time);
	const r = runtime(p);
	try {
		await r.upgrades.started;
		for (const ms of [30000, 120000, 600000]) {
			const prior = disk.attempts();
			time += ms - 1;
			await library(p.loc, r.config);
			assert.equal(disk.attempts(), prior);
			time++;
			await library(p.loc, r.config);
			assert.equal(disk.attempts(), prior + 1);
		}
		time += 86_400_000;
		const paused = await library(p.loc, r.config);
		assert.equal(disk.attempts(), 4);
		await assert.rejects(
			r.upgrades.run(p.loc, 'retry-migration', paused.migration.id, async () => {}),
			/backup-space/u
		);
		assert.equal(disk.attempts(), 5);
		disk.release();
		time += 30000;
		assert.equal((await library(p.loc, r.config)).items.length, 2);
		assert.equal((await p.state()).migration.imported, 2);
		assert.equal(r.logs.length, 1);
	} finally {
		await r.dispose();
	}
});

test('structural backup errors need an explicit retry even long after the issue clears', async (t) => {
	const p = await setup(t);
	const blocker = join(p.home, 'backups');
	await writeFile(blocker, 'an existing user file');
	let time = 1_800_000_000_000;
	t.mock.method(Date, 'now', () => time);
	const r = runtime(p);
	try {
		await r.upgrades.started;
		const paused = await library(p.loc, r.config);
		assert.equal(paused.migration.issue, 'backup-failed');
		await rm(blocker);
		time += 86_400_000;
		assert.equal((await library(p.loc, r.config)).migration.id, paused.migration.id);
		await missing(join(p.root, STATE));
		await r.upgrades.run(p.loc, 'retry-migration', paused.migration.id, async () => {});
		assert.equal((await p.state()).migration.imported, 2);
	} finally {
		await r.dispose();
	}
});

for (const [phase, code] of [
	['denied', 'backup-access'],
	['full', 'backup-space'],
])
	test('rollback stops before any changes when the new ZIP write fails: ' + phase, async (t) => {
		const p = await setup(t);
		const m = await p.upgrade();
		const before = await scanMemory(p.root, undefined, { rollback: true });
		assert.equal((await launch(p, 'rollback-' + phase)).stdout.trim(), code);
		assert.deepEqual(await scanMemory(p.root, undefined, { rollback: true }), before);
		assert.deepEqual(
			(await p.zips()).map((path) => basename(path)),
			[m.zip.name]
		);
		await missing(join(p.root, INTENT));
		assert.equal((await p.book()).items.length, 2);
	});

test('an old ZIP cannot be substituted or removed to authorize rollback', async (t) => {
	const p = await setup(t);
	await p.upgrade();
	const [file] = await p.zips();
	const data = await readFile(file);
	const before = await scanMemory(p.root, undefined, { rollback: true });
	const damaged = Buffer.from(data);
	damaged[42] ^= 1;
	await writeFile(file, damaged);
	assert.equal((await launch(p, 'rollback-normal')).stdout.trim(), 'rollback-changed');
	await rm(file);
	assert.equal((await launch(p, 'rollback-normal')).stdout.trim(), 'rollback-changed');
	assert.deepEqual(await scanMemory(p.root, undefined, { rollback: true }), before);
	assert.equal((await p.book()).items.length, 2);
	await writeFile(file, data);
	assert.equal((await launch(p, 'rollback-normal')).stdout.trim(), 'restored');
	assert.equal((await p.state()).migration.rolledBack, true);
});

for (const kind of ['v0.7.0-', 'v0.8.0-rollback-'])
	test('rollback crash recovery revalidates the ' + kind + ' archive before replay', async (t) => {
		const p = await setup(t);
		await p.upgrade();
		await assert.rejects(launch(p, 'rollback-committed'), (e) => e.code === 86);
		const journal = await readFile(join(p.root, INTENT));
		const archives = await p.zips();
		assert.equal(archives.length, 2);
		const target = archives.find((path) => basename(path).startsWith('memory-' + kind));
		const raw = await readFile(target);
		await writeFile(target, 'damaged');
		await assert.rejects(p.upgrade(), /recovery/u);
		assert.deepEqual(await readFile(join(p.root, INTENT)), journal);
		await writeFile(target, raw);
		await p.upgrade();
		await missing(join(p.root, INTENT));
		const { migration } = await p.state();
		assert.equal(migration.rolledBack, true);
		await verifyArchive(p.root, migration.zip);
		await verifyArchive(p.root, migration.preservedZip);
		assert.equal(await readFile(join(p.memory, 'MEMORY.md'), encoding), explicit);
		assert.equal(await readFile(join(p.memory, 'AUTO_MEMORY.md'), encoding), automatic);
	});

test('legacy dates never guess customers or years, and explicitly distinct customers stay independent', async (t) => {
	for (const [first, second, heading, imported] of [
		['首批验收日 3月25日', '首批验收日 3月29日', 'A 客户', 0],
		['首批验收日 3月25日', '首批验收日 3月29日', '客户甲', 0],
		['A客户首批验收日 3月25日', '首批验收日 3月29日', 'B客户', 2],
		['A客户首批验收日 3月25日', '首批验收日 3月29日', 'A 客户', 1],
		['A客户首批验收日 2026-03-25', 'A 客户首批验收日为 2026 年 3 月 29 日。', '', 1],
		['项目截止日期为 2026-12-25。', '项目截止日期为 2027-12-29。', '', 0],
		['项目截止日期为 2026-12-25。', '项目截止日期为 12月29日。', '', 0],
		['2026 年度项目截止日期为 2026-12-25。', '2027 年度项目截止日期为 2027-12-29。', '', 2],
	]) {
		const p = await setup(t, {
			'MEMORY.md': bullet('日期', first),
			'AUTO_MEMORY.md': HEADER + (heading ? '## ' + heading + '\n' : '') + bullet('日期', second),
		});
		const plan = await planMigration(p.root, p.config);
		assert.equal(plan.imported.length, imported, JSON.stringify([first, second, heading, plan.mapping]));
		const info = migrationSummary(plan);
		assert.equal(info.imported + info.archived + info.merged, 2);
		if (imported === 1) assert.equal(plan.imported[0].text, first);
	}
});

test('legacy detail merging ignores typography without discarding distinct constraints or changing original wording', async (t) => {
	for (const [description, detail, expected] of [
		['项目验收日为3月25日。', '只限 A  组', [1, 1, 0]],
		['项目验收日为3月25日。', '只限 B 组。', [0, 0, 2]],
		['项目验收日为3月29日。', null, [1, 0, 1]],
		['项目验收日为3月29日。', '晚间执行。', [0, 0, 2]],
	]) {
		const source = '只限 Ａ 组。';
		const p = await setup(t, {
			'MEMORY.md': bullet('日期', '项目验收日为3月25日。', 'topics/explicit.md'),
			'AUTO_MEMORY.md': HEADER + bullet('日期', description, detail ? 'topics/auto.md' : undefined),
			'topics/explicit.md': source,
			...(detail ? { 'topics/auto.md': detail } : {}),
		});
		const { imported, merged, archived } = await p.upgrade();
		assert.deepEqual([imported, merged, archived], expected);
		const book = await p.book();
		if (imported) assert.equal(book.items[0].detail, source);
		assert.deepEqual(book.pending, []);
	}
});

test('migration accounting rejects missing and duplicate anchors even if the totals happen to match', async (t) => {
	const p = await setup(t, { ...defaultFiles, 'topics/other.md': '未引用的旧资料。' });
	const plan = await planMigration(p.root, p.config);
	assert.equal(migrationSummary(plan).archived, 1);
	assert.throws(() => migrationSummary({ ...plan, imported: plan.imported.slice(1) }), /migration-changed/u);
	const copy = structuredClone(plan);
	copy.mapping[1].destination = copy.mapping[0].destination;
	assert.throws(() => migrationSummary(copy), /migration-changed/u);
	plan.mapping[0].reason = 'merged';
	assert.throws(() => migrationSummary(plan), /migration-changed/u);
});

for (const kind of ['late hand edit', 'late attachment', 'late old ZIP change', 'late new ZIP change'])
	test('rollback refuses a ' + kind + ' between ZIP verification and transaction publication', async (t) => {
		const p = await setup(t);
		const info = await p.upgrade();
		const before = await scanMemory(p.root, null, { rollback: true });
		const file = before.find((row) => row.path.startsWith('memory/Character/')).path;
		const current = await readFile(join(p.root, file), 'utf8');
		const previous = fs.open;
		let injected = false;
		t.mock.method(fs, 'open', async (path, flags, ...args) => {
			if (!injected && flags === 'wx' && dirname(path) === dirname(join(p.root, INTENT))) {
				injected = true;
				const both = await p.zips();
				assert.equal(both.length, 2);
				if (kind === 'late hand edit') await write(p.root, file, current + 'manual note\n');
				if (kind === 'late attachment') await write(p.memory, 'notes/late.bin', Buffer.from([255, 8, 0]));
				if (kind.includes('ZIP')) {
					const name =
						kind === 'late old ZIP change'
							? info.zip.name
							: basename(both.find((path) => basename(path).startsWith('memory-v0.8.0-rollback-')));
					await truncate(join(await backupDirectory(p.root), name), 16);
				}
			}
			return previous(path, flags, ...args);
		});
		syncBuiltinESMExports();
		try {
			await assert.rejects(
				withProject(p.loc, null, async (root) => rollback(root, await readLocked(root, p.config))),
				/rollback-changed/u
			);
		} finally {
			t.mock.restoreAll();
			syncBuiltinESMExports();
		}
		assert.equal(injected, true);
		await missing(join(p.root, INTENT));
		await missing(join(p.memory, 'AUTO_MEMORY.md'));
		assert.equal((await p.state()).migration.rolledBack, undefined);
		const after = await scanMemory(p.root, null, { rollback: true });
		const changed = kind === 'late attachment' ? 'memory/notes/late.bin' : kind === 'late hand edit' ? file : null;
		assert.deepEqual(
			after.filter((row) => row.path !== changed),
			before.filter((row) => row.path !== changed)
		);
		if (kind === 'late hand edit')
			assert.equal(await readFile(join(p.root, file), 'utf8'), current + 'manual note\n');
		if (kind === 'late attachment')
			assert.deepEqual(await readFile(join(p.root, changed)), Buffer.from([255, 8, 0]));
	});

test('automatic migration notices an old writer after ZIP verification, stays clean and retries on real use', async (t) => {
	const p = await setup(t);
	const original = fs.open;
	let injected = false;
	const next = automatic + bullet('评审', '评审时先列风险的方法有效。');
	t.mock.method(fs, 'open', async (path, ...args) => {
		if (!injected && String(path).startsWith(p.home) && String(path).endsWith('.zip')) {
			injected = true;
			await write(p.memory, 'AUTO_MEMORY.md', next);
		}
		return original(path, ...args);
	});
	syncBuiltinESMExports();
	let time = 1_800_000_000_000;
	t.mock.method(Date, 'now', () => time);
	const r = runtime(p);
	try {
		await r.upgrades.started;
		assert.equal(injected, true);
		assert.equal(r.upgrades.status(p.root).issue, 'migration-changed');
		await missing(join(p.root, INTENT));
		await missing(join(p.root, STATE));
		assert.equal(await readFile(join(p.memory, 'AUTO_MEMORY.md'), encoding), next);
		for (const type of ['Character', 'project', 'experience', 'reference']) await missing(join(p.memory, type));
		assert.equal((await p.zips()).length, 1);
		time += 30000;
		const preview = await library(p.loc, r.config, null, { passive: true });
		assert.equal(preview.migration.issue, 'migration-changed');
		await missing(join(p.root, STATE));
		const completed = await library(p.loc, r.config);
		assert.equal(completed.items.length, 3);
		assert.equal((await p.zips()).length, 2);
		for (const type of ['Character', 'project', 'experience', 'reference'])
			assert.ok((await stat(join(p.memory, type))).isDirectory());
	} finally {
		await r.dispose();
		t.mock.restoreAll();
		syncBuiltinESMExports();
	}
});

test('a late migration verification failure never populates empty category folders', async (t) => {
	const p = await setup(t);
	let n = 0;
	await assert.rejects(
		p.upgrade({
			verify: async () => {
				if (++n === 3) invalid('migration-changed');
			},
		}),
		/migration-changed/u
	);
	assert.equal(n, 3);
	for (const type of ['Character', 'project', 'experience', 'reference']) await missing(join(p.memory, type));
	await missing(join(p.root, INTENT));
	await missing(join(p.root, STATE));
	assert.equal(await readFile(join(p.memory, 'MEMORY.md'), encoding), explicit);
});

test('rollback keeps a disk-space preflight error and leaves current content untouched', async (t) => {
	const p = await setup(t);
	await p.upgrade();
	const before = await scanMemory(p.root, null, { rollback: true });
	const disk = fullDestination(t, p);
	await assert.rejects(
		withProject(p.loc, null, async (root) => rollback(root, await readLocked(root, p.config))),
		/backup-space/u
	);
	assert.equal(disk.attempts(), 1);
	assert.deepEqual(await scanMemory(p.root, null, { rollback: true }), before);
	await missing(join(p.root, INTENT));
	assert.equal((await p.zips()).length, 1);
});

test('a changed source while streaming a new ZIP is retryable and never replaces the original index', async (t) => {
	const p = await setup(t);
	const files = await scanMemory(p.root);
	await write(p.memory, 'AUTO_MEMORY.md', automatic + bullet('评审', '评审先看风险。'));
	await assert.rejects(archiveMemory(p.root, files, 'MEMORY.md', null), /migration-changed/u);
	assert.deepEqual(await p.zips(), []);
	await missing(join(p.root, INTENT));
	await missing(join(p.root, STATE));
	assert.equal(await readFile(join(p.memory, 'MEMORY.md'), encoding), explicit);
});

// Opt in explicitly. The three uncompressed ZIPs alone need over 1.5 GiB.
// The automatic suite keeps its small fixtures for ordinary development.
if (process.env.DSH_TEST_LARGE_UPGRADE === '1')
	test('full legacy byte budget with 16382 entries can upgrade, roll back and migrate again', async (t) => {
		const p = await setup(t, { 'MEMORY.md': explicit });
		const notes = join(p.memory, 'notes');
		await mkdir(notes);
		for (let i = 0; i < 16380; i += 70) {
			await Promise.all(
				Array.from({ length: Math.min(70, 16380 - i) }, (_, j) =>
					writeFile(join(notes, 'item-' + (i + j) + '.bin'), Buffer.from([(i + j) % 256]), { flag: 'wx' })
				)
			);
		}
		const payload = join(notes, 'item-0.bin');
		const size = 512 * 1024 * 1024 - Buffer.byteLength(explicit) - 16379;
		await truncate(payload, size);
		const initial = await p.upgrade();
		assert.equal(initial.imported, 1);
		assert.equal(initial.zip.fileCount, 16381);
		await withProject(p.loc, null, async (root) => rollback(root, await readLocked(root, p.config)));
		const restored = await p.book();
		assert.ok(restored.migration.rolledBack);
		assert.equal(await readFile(join(p.memory, 'MEMORY.md'), encoding), explicit);
		const next = await p.upgrade({ id: restored.migration.id });
		assert.equal(next.imported, 1);
		assert.equal((await stat(payload)).size, size);
		assert.equal((await readdir(notes)).length, 16380);
		const generations = [initial.zip, restored.migration.preservedZip, next.zip];
		assert.equal(new Set(generations.map((z) => z.name)).size, 3);
		for (const zip of generations) await verifyArchive(p.root, zip);
		t.diagnostic(
			JSON.stringify({
				legacyBytes: 512 * 1024 * 1024,
				sourceEntries: 16382,
				attachments: 16380,
				verified: generations.map(({ bytes, fileCount, sha256 }) => ({ bytes, fileCount, sha256 })),
			})
		);
	});

test('migration respects fixed file and generated index budgets before writing anything', async (t) => {
	const compact = Array.from({ length: 1050 }, (_, i) => bullet('项目' + i, '第 ' + i + ' 批交付由客户确认。')).join('');
	assert.ok(Buffer.byteLength(compact) <= 65536);
	for (const [files, reason] of [
		[{ 'MEMORY.md': 'x'.repeat(65537) }, /index-limit/u],
		[{ 'MEMORY.md': compact }, /index-full/u],
		[{ ...defaultFiles, 'topics/large.md': 'x'.repeat(65537) }, /source-limit/u],
	]) {
		const p = await setup(t, files, { maxSourceBytes: 1e9 });
		await assert.rejects(p.upgrade(), reason);
		await missing(join(p.root, STATE));
		assert.deepEqual(await p.zips(), []);
		for (const [name, value] of Object.entries(files)) assert.equal(await readFile(join(p.memory, name), encoding), value);
	}
});

test('rollback archives a pre-existing over-limit migrated index without truncation', async (t) => {
	const p = await setup(t);
	await p.upgrade();
	const file = join(p.memory, 'MEMORY.md');
	const prev = await readFile(file, encoding);
	await writeFile(file, prev + ' '.repeat(65537 - Buffer.byteLength(prev)));
	const limited = await p.book();
	assert.ok(limited.issues.includes('index-limit'));
	await withProject(p.loc, null, root => rollback(root, limited));
	assert.equal(await readFile(file, encoding), explicit);
	assert.equal((await p.state()).migration.rolledBack, true);
	assert.equal((await p.zips()).length, 2);
});

test('an older verified ZIP restores oversized originals byte for byte without enabling new oversized writes', async t => {
	const originals = {
		...defaultFiles,
		'MEMORY.md': explicit + ' '.repeat(80 * 1024),
		'topics/old.md': '旧材料'.repeat(8000),
	};
	const p = await setup(t, originals);
	const snapshot = await scanMemory(p.root);
	const zip = await archiveMemory(p.root, snapshot, 'MEMORY.md', null);
	const ranges = sourceRanges(snapshot, Object.entries(originals));
	// Reconstruct the metadata of a 0.8 migration, which accepted larger
	// originals. Keep the actual original ZIP and its independently verified ranges.
	await write(p.memory, 'MEMORY.md', explicit);
	await rm(join(p.memory, 'topics/old.md'));
	await p.upgrade();
	const state = await p.state();
	const info = state.migration;
	const file = join(p.root, '.memory-state/migration', info.backup + '.json');
	const metadata = JSON.stringify({ ...JSON.parse(await readFile(file, encoding)), zip, ranges });
	await writeFile(file, metadata);
	info.zip = zip;
	info.backupHash = hash(metadata);
	await writeFile(join(p.root, STATE), JSON.stringify(state));
	await withProject(p.loc, null, async root => rollback(root, await readLocked(root, p.config)));
	for (const [name, raw] of Object.entries(originals)) {
		const restored = await readFile(join(p.memory, name));
		assert.equal(hash(restored), hash(raw));
		assert.deepEqual(restored, Buffer.from(raw));
	}
	const restored = await p.book();
	assert.equal(restored.migration.rolledBack, true);
	assert.equal(restored.migration.issue, 'index-limit');
	await write(p.memory, 'MEMORY.md', explicit);
	assert.equal((await p.book()).migration.issue, 'source-limit');
	await write(p.memory, 'topics/old.md', '旧资料');
	assert.equal((await p.book()).migration.issue, undefined);
});
