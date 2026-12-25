/** The workspace registry supplies identity. Disk names and cwd never do. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs, { cp, link, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { backupDirectory, backupKey } from '../lib/backup.js';
import { withDirectoryLock } from '../lib/filesystem.js';
import { readIdentity, workspaceKey, workspaceSlugs } from '../lib/identity.js';
import { encodeProjectSlug, migrationRegistry, resolveProjectLocation } from '../lib/paths.js';
import { STATE, withProject } from '../lib/transactions.js';
import { installUpgrades } from '../lib/upgrade.js';
import { ownerLocation } from '../lib/workspace-store.js';
import { panelWorkspace, sameLocation, sessionWorkspace, startupWorkspaces, turnWorkspace } from '../lib/workspace.js';

const missing = path => assert.rejects(stat(path), { code: 'ENOENT' });
const json = async path => JSON.parse(await readFile(path, 'utf8'));
const directoryLink = (to, file) => symlink(to, file, process.platform === 'win32' ? 'junction' : 'dir');
const exec = promisify(execFile);

async function fixture(t) {
	const home = await realpath(await mkdtemp(join(tmpdir(), 'workspace-store-')));
	t.after(() => rm(home, { recursive: true, force: true }));
	const projects = join(home, 'projects');
	const main = join(home, 'first'), other = join(home, 'second');
	await Promise.all([mkdir(main), mkdir(other)]);
	const session = { id: 's1', header: { cwd: other } };
	const first = { id: 'unique-id', title: '小说创作平台', path: main, sessionIds: [session.id, 'inactive'] };
	const list = [first];
	const environments = new Map();
	function update(workspace, ...paths) {
		delete workspace.path;
		const id = 'env-' + environments.size;
		workspace.defaultEnvironmentId = id;
		environments.set(id, { id, resources: paths.map(path => ({ kind: 'dir', path })) });
	}
	const services = {
		profileContext: { name: 'web' },
		workspaceRegistry: {
			list: () => list,
			resolveBySession: id => list.find(row => row.sessionIds.includes(id)),
			environments: {
				mainDirectory: id => environments.get(id).resources[0].path,
				require: id => environments.get(id),
			},
		},
	};
	const ctx = {
		get: name => services[name],
		workingDirectory: { get: () => other, defaultDirectory: other },
		sessions: new Map([[session.id, session]]),
	};
	const locate = (options, workspace = first) =>
		ownerLocation(ctx, { dshHome: home, ownerKey: workspaceKey(workspace.id), ...options });
	const legacy = async (path = main, slug = encodeProjectSlug(path)) => {
		const dir = join(projects, slug);
		const file = join(dir, '.project.json');
		const record = { path, createdAt: '2026-06-01T00:00:00Z', extra: 'retained' };
		await mkdir(join(dir, 'memory'), { recursive: true });
		await writeFile(file, JSON.stringify(record));
		return { dir, file, record };
	};
	return { home, main, other, projects, first, session, services, ctx, list, update, locate, legacy };
}

test('0.3 path and 0.4 environment APIs name one workspace across title, main, cwd and resource changes', async t => {
	const { ctx, first, update, main, other, session, locate, projects, services, home } = await fixture(t);
	const key = 'ws:' + first.id;
	assert.equal(turnWorkspace(ctx, session.id), key);
	assert.equal(await sessionWorkspace(ctx, session), key);
	const empty = await locate();
	assert.equal(empty.ownerKey, key);
	assert.match(empty.slug, /^小说创作平台--[a-f0-9]{8}$/u);
	assert.deepEqual(await locate({ pollCache: new Map() }), { ownerKey: key });
	await missing(projects);
	const created = await locate({ create: true });
	assert.ok(sameLocation(empty, created));
	const original = await readFile(created.projectFile, 'utf8');
	const metadata = JSON.parse(original);
	assert.equal(metadata.kind, 'workspace');
	assert.equal(metadata.workspaceId, first.id);
	assert.equal(metadata.path, undefined);
	assert.deepEqual(metadata.directories, [main]);
	assert.equal(metadata.title, first.title);
	assert.equal(metadata.dirName, created.slug);
	for (const dirs of [[main, other], [other, main], [other]]) {
		update(first, ...dirs);
		first.title += ' 新';
		assert.equal(await panelWorkspace(ctx, 'inactive'), key);
		assert.equal(await sessionWorkspace(ctx, session), key);
		assert.deepEqual(await locate(), created);
		assert.deepEqual(await locate({ create: true }), created);
	}
	await rename(other, join(home, 'offline'));
	services.workspaceRegistry.environments.mainDirectory = () => { throw Error('unavailable'); };
	assert.equal(await sessionWorkspace(ctx, session), key);
	assert.deepEqual(await locate(), created);
	assert.equal(await readFile(created.projectFile, 'utf8'), original);
	assert.deepEqual(await readdir(projects), [created.slug]);
});

test('missing, duplicate or contradictory workspace ownership never falls through to cwd', async t => {
	const { first, main, other, ctx, services, list, update, session, locate, projects } = await fixture(t);
	update(first, main, other);
	const { id } = first;
	for (const invalid of [undefined, null, 0, '', '  ', 'bad\nid', 'a'.repeat(4097), '\ud800']) {
		first.id = invalid;
		assert.equal(await sessionWorkspace(ctx, session), undefined);
		assert.equal(await panelWorkspace(ctx, 'inactive'), undefined);
	}
	first.id = id;
	list.push({ ...first, sessionIds: [] });
	assert.equal(await sessionWorkspace(ctx, session), undefined);
	list[1].id = 'second';
	list[1].sessionIds.push(session.id);
	assert.equal(await sessionWorkspace(ctx, session), undefined);
	list.pop();
	services.workspaceRegistry.resolveBySession = () => ({ id: 'conflicting' });
	assert.equal(await sessionWorkspace(ctx, session), undefined);
	assert.equal(await panelWorkspace(ctx, 'inactive'), undefined);
	services.workspaceRegistry.environments.mainDirectory = () => join(main, 'unregistered');
	await assert.rejects(locate({ create: true }));
	assert.deepEqual(await readdir(projects), []);
});

test('full IDs isolate identical titles, resources and main paths, including delete and recreate', async t => {
	const { ctx, first, list, main, other, update, locate, home, projects } = await fixture(t);
	update(first, main, other);
	const second = { ...first, id: 'unique-id-2', sessionIds: ['other'] };
	update(second, main, other);
	list.push(second);
	const a = await locate({ create: true });
	const b = await locate({ create: true }, second);
	assert.notEqual(a.projectDir, b.projectDir);
	assert.ok(!sameLocation(a, b));
	assert.match(b.slug, /^小说创作平台--/u);
	assert.deepEqual((await json(b.projectFile)).directories, [main, other]);
	await mkdir(a.memoryDir);
	await mkdir(b.memoryDir);
	const byDir = await migrationRegistry(home);
	assert.equal(byDir.get(a.projectDir).verified, true);
	assert.equal(byDir.get(b.projectDir).verified, true);
	const keys = await startupWorkspaces(ctx);
	assert.deepEqual(keys.roots, new Set([other, 'ws:' + first.id, 'ws:' + second.id]));
	list.splice(0, 1);
	const third = { ...first, id: 'recreated' };
	list.push(third);
	assert.ok(!(await locate({}, third)).projectDir);
	const c = await locate({ create: true }, third);
	assert.equal(new Set([a.slug, b.slug, c.slug]).size, 3);
	assert.equal((await readdir(projects)).length, 3);
	assert.equal((await json(a.projectFile)).workspaceId, first.id);
});

test('portable Unicode names, full-ID digest collisions and the historical ZIP key are independent', async t => {
	const { first, projects, locate, home } = await fixture(t);
	first.title = ' ⛔️../工\\作:Café✓' + '方案𠮷'.repeat(260);
	const slugs = workspaceSlugs(first);
	const suffix = createHash('sha256').update(first.id).digest('hex');
	assert.deepEqual(slugs.map(s => s.split('--').at(-1)), [8,16,32,64].map(n => suffix.slice(0,n)));
	assert.ok(slugs.every(name => Buffer.byteLength(name) <= 192 && name.length <= 100 && name.isWellFormed()));
	assert.match(slugs[0], /^工-作-Café-/u);
	assert.equal(workspaceSlugs({ ...first, title: ' ../🔥' })[0], 'workspace--' + suffix.slice(0,8));
	const preview = await locate();
	await mkdir(join(projects, slugs[0]), { recursive: true });
	await writeFile(join(projects, slugs[0], 'owner.txt'), 'unrelated');
	const location = await locate({ create: true });
	assert.equal(location.slug, slugs[1]);
	assert.ok(sameLocation(preview, location));
	const backup = await backupDirectory(location.projectDir, true);
	assert.equal(basename(backup), backupKey(location.projectDir));
	assert.equal(backupKey(location.projectDir.normalize('NFD')), basename(backup));
	assert.ok(basename(backup).isWellFormed());
	assert.equal((await locate()).slug.normalize('NFC'), location.slug);
	const old = 'path-'.repeat(30);
	assert.equal(backupKey(join(home, 'projects', old)), old.slice(0,33) + '-' +
		createHash('sha256').update(old).digest('hex').slice(0,14));
});

test('only the unique primary path claims a v1 store, preserving all bytes except the single descriptor', async t => {
	const { home, first, main, other, update, legacy, locate, projects } = await fixture(t);
	const a = await legacy(), b = await legacy(other);
	const file = join(a.dir, 'memory', 'unrelated.raw');
	await writeFile(file, 'do not rewrite\r\n');
	const raw = await readFile(a.file);
	update(first, main, other);
	for (const options of [{ verifyOnly: true }, { pollCache: new Map() }]) {
		assert.ok(!(await locate(options)).projectDir);
		assert.deepEqual(await readFile(a.file), raw);
	}
	const bound = await locate();
	assert.equal(bound.projectDir, a.dir);
	const record = await json(a.file);
	assert.equal(record.createdAt, a.record.createdAt);
	assert.equal(record.workspaceId, first.id);
	assert.deepEqual(record.legacy, a.record);
	assert.equal(record.path, undefined);
	assert.deepEqual(await json(b.file), b.record);
	update(first, other);
	assert.deepEqual(await locate(), bound);
	assert.deepEqual(await json(b.file), b.record);
	assert.equal(await readFile(file, 'utf8'), 'do not rewrite\r\n');
	assert.equal((await migrationRegistry(home)).get(a.dir).ownerKey, 'ws:' + first.id);
	assert.equal((await readdir(projects)).length, 2);
});

test('CLI fallback cannot enter a bound workspace, and new path stores are never captured by Web', async t => {
	const { ctx, main, home, locate, legacy, other, update, first } = await fixture(t);
	const old = await legacy();
	const path = (ownerKey, create) => ownerLocation(ctx, { dshHome: home, ownerKey, create });
	const former = await path(main);
	assert.equal(former.projectDir, old.dir);
	const assigned = await locate();
	assert.equal(assigned.projectDir, old.dir);
	await assert.rejects(withProject(former, null, () => assert.fail('stale path replay')), /migration-owner/u);
	assert.equal((await path(main)).projectDir, undefined);
	const after = await path(main, true);
	assert.notEqual(after.projectDir, old.dir);
	assert.equal((await json(after.projectFile)).kind, 'path');
	assert.deepEqual(await locate(), assigned);
	const cli = await resolveProjectLocation({ dshHome: home, projectRoot: other });
	first.id = 'different';
	update(first, other);
	assert.equal((await locate()).projectDir, undefined);
	const next = await locate({ create: true });
	assert.notEqual(next.projectDir, cli.projectDir);
	assert.equal((await json(cli.projectFile)).path, other);
});

test('no first-come claim is allowed when two workspaces share an old primary directory', async t => {
	const { first, list, legacy, locate, projects } = await fixture(t);
	const old = await legacy();
	const second = { ...first, id: 'second-id', sessionIds: [] };
	list.push(second);
	for (const ws of list) assert.equal((await locate({}, ws)).projectDir, undefined);
	const [a,b] = await Promise.all(list.map(ws => locate({ create: true }, ws)));
	assert.equal(new Set([a.projectDir, b.projectDir, old.dir]).size, 3);
	assert.deepEqual(await json(old.file), old.record);
	assert.equal((await readdir(projects)).length, 3);
});

test('multiple legacy aliases, manual copies, unsafe identities and moved main directories are left alone', async t => {
	const { first, main, other, projects, legacy, locate } = await fixture(t);
	const old = await legacy();
	const copy = join(projects, 'manual-copy');
	await cp(old.dir, copy, { recursive: true });
	await assert.rejects(locate({ create: true }));
	await rm(copy, { recursive: true });
	const alias = join(dirname(main), 'alias');
	await directoryLink(main, alias);
	const also = await legacy(alias);
	await assert.rejects(locate());
	await rm(also.dir, { recursive: true });
	await rename(main, main + '-orig');
	await directoryLink(other, main);
	await assert.rejects(locate({ create: true }));
	assert.deepEqual(await json(old.file), old.record);
	first.path = other;
	await rm(main);
	await rename(main + '-orig', main);
	const own = await locate({ create: true });
	assert.notEqual(own.projectDir, old.dir);
	await cp(own.projectDir, copy, { recursive: true });
	await assert.rejects(locate(), /migration-owner/u);
	await rm(copy, { recursive: true });
	for (const makeLink of process.platform === 'win32' ? [link] : [link, symlink]) {
		const saved = own.projectFile + '.copy';
		await rename(own.projectFile, saved);
		await makeLink(saved, own.projectFile);
		await assert.rejects(locate({ create: true }), /migration-owner/u);
		await rm(own.projectFile);
		await rename(saved, own.projectFile);
	}
	await writeFile(own.projectFile, '{');
	await assert.rejects(locate({ create: true }), /migration-owner/u);
	assert.equal((await readdir(projects)).length, 2);
});

test('a cancelled or stale identity publication cannot replace an external edit or rewrite the legacy library', async t => {
	const { legacy, list, first, locate, projects } = await fixture(t);
	const old = await legacy();
	for (const cause of ['abort', 'ambiguous', 'edited']) {
		const cancel = new AbortController();
		let checks = 0;
		const edited = { ...old.record, extra: 'manually edited' };
		await assert.rejects(locate({ signal: cancel.signal, async beforeClaim() {
			if (++checks !== 2) return;
			if (cause === 'abort') cancel.abort();
			if (cause === 'ambiguous') list.push({ ...first, id: 'new' });
			if (cause === 'edited') await writeFile(old.file, JSON.stringify(edited));
		} }));
		assert.equal(checks, 2);
		assert.deepEqual(await json(old.file), cause === 'edited' ? edited : old.record);
		list.splice(1);
	}
	assert.equal((await readdir(projects)).length, 1);
	assert.deepEqual((await readdir(old.dir)).sort(), ['.project.json','memory']);
	assert.equal((await locate()).projectDir, old.dir);
});

test('an unreadable descriptor cannot cause a new allocation or hide an already bound independent ID', async t => {
	const { legacy, locate, first, list, main, other, projects } = await fixture(t);
	const otherWorkspace = { ...first, path: other, id: 'other', sessionIds: [] };
	list.push(otherWorkspace);
	const own = await locate({ create: true }, otherWorkspace);
	const old = await legacy(main);
	const open = fs.open;
	fs.open = async (path, ...args) => {
		if (path === old.file) throw Object.assign(Error('read failed'), { code: 'EIO' });
		return open(path, ...args);
	};
	syncBuiltinESMExports();
	try {
		await assert.rejects(locate({ create: true }), /migration-owner/u);
		assert.deepEqual(await locate({}, otherWorkspace), own);
		assert.equal((await readdir(projects)).length, 2);
	} finally {
		fs.open = open;
		syncBuiltinESMExports();
	}
});

test('simultaneous processes allocate once by full ID even when titles disagree', async t => {
	const { home, main, first, locate, projects } = await fixture(t);
	const script = [
		'const {ownerLocation} = await import(' + JSON.stringify(new URL('../lib/workspace-store.js', import.meta.url).href) + ');',
		'const [dshHome,path,id,title]=process.argv.slice(1);',
		'const ctx={get:()=>({list:()=>[{id,title,path}]})};',
		'const result=await ownerLocation(ctx,{dshHome,ownerKey:"ws:"+id,create:true});',
		'console.log(result.projectDir);',
	].join('\n');
	const dirs = await Promise.all(Array.from({ length: 5 }, (_, i) =>
		exec(process.execPath, ['--input-type=module','-e',script,home,main,first.id,'标题-' + i]).then(r => r.stdout.trim())));
	assert.equal(new Set(dirs).size, 1);
	assert.equal((await locate()).projectDir, dirs[0]);
	assert.equal((await readdir(projects)).length, 1);
});

for (const profile of ['desktop', 'web']) test(profile + ' waits for the workspace registry before upgrading an unbound library', async t => {
	const { ctx, services, home, legacy, first, locate } = await fixture(t);
	services.profileContext.name = profile;
	const { workspaceRegistry } = services;
	delete services.workspaceRegistry;
	const old = await legacy();
	const index = join(old.dir, 'memory', 'MEMORY.md');
	await writeFile(index, '- Project notes stay with this workspace.\n');
	let ready, dispose;
	ctx.inject = (keys, run) => { assert.deepEqual(keys, ['workspaceRegistry']); ready = run; };
	ctx.effect = fn => { dispose = fn(); };
	ctx.logger = { warn: text => assert.fail(text) };
	const runtime = installUpgrades(ctx, { dshHome: home, indexFile: 'MEMORY.md' });
	try {
		await runtime.started;
		assert.deepEqual(await json(old.file), old.record);
		assert.equal(await readFile(index, 'utf8'), '- Project notes stay with this workspace.\n');
		await missing(join(old.dir, STATE));
		services.workspaceRegistry = workspaceRegistry;
		ready();
		await runtime.started;
		assert.equal((await json(old.file)).workspaceId, first.id);
		assert.equal((await locate()).projectDir, old.dir);
		assert.ok(await stat(join(old.dir, STATE)));
		const prior = await readIdentity(old.dir);
		ready();
		await runtime.started;
		assert.deepEqual(await readIdentity(old.dir), prior);
	} finally {
		await dispose();
	}
});

for (const phase of ['before','after']) {
	test('process exit immediately ' + phase + ' identity rename resumes with one intact store', async t => {
		const { home, main, first, locate, projects, legacy } = await fixture(t);
		const old = await legacy();
		const sentinel = join(old.dir, 'memory', 'kept.md');
		await writeFile(sentinel, 'untouched\n');
		const script = [
			'import fs from "node:fs/promises"; import {syncBuiltinESMExports} from "node:module";',
			'const [dshHome,path,id,title,phase]=process.argv.slice(1);',
			'const rename=fs.rename;',
			'fs.rename=async(from,to)=>{if(!to.endsWith(".project.json"))return rename(from,to);',
			'if(phase==="after")await rename(from,to);process.exit(75)};syncBuiltinESMExports();',
			'const {ownerLocation} = await import(' + JSON.stringify(new URL('../lib/workspace-store.js', import.meta.url).href) + ');',
			'await ownerLocation({get:()=>({list:()=>[{id,title,path}]})},{dshHome,ownerKey:"ws:"+id});',
		].join('\n');
		await assert.rejects(exec(process.execPath, ['--input-type=module','-e',script,home,main,first.id,first.title,phase]),
			{ code: 75 });
		const record = await json(old.file);
		if (phase === 'before') assert.deepEqual(record, old.record);
		else assert.equal(record.workspaceId, first.id);
		const recovered = await locate({ create: true });
		assert.equal(recovered.projectDir, old.dir);
		assert.deepEqual((await json(old.file)).legacy, old.record);
		await withProject(recovered, null, async () => assert.equal(await readFile(sentinel, 'utf8'), 'untouched\n'));
		assert.deepEqual((await readdir(projects)).filter(name => !name.startsWith('.')), [basename(old.dir)]);
	});
}

test('a copied descriptor without a memory tree still blocks migration, including folder names with spaces', async t => {
	const { home, projects, locate } = await fixture(t);
	const owned = await locate({ create: true });
	await mkdir(owned.memoryDir);
	const copy = join(projects, 'copy of project');
	await mkdir(copy);
	await cp(owned.projectFile, join(copy, '.project.json'));
	assert.equal((await migrationRegistry(home)).get(owned.projectDir).verified, false);
	await assert.rejects(locate({ create: true }), /migration-owner/u);
	await rm(copy, { recursive: true });
	assert.ok((await migrationRegistry(home)).get(owned.projectDir).verified);
});

test('a replaced project directory or lost identity must not redirect or duplicate a non-empty library', async t => {
	const { home, first, projects, locate } = await fixture(t);
	const owned = await locate({ create: true });
	await mkdir(owned.memoryDir);
	const external = join(home,'external');
	await rename(owned.projectDir, external);
	await directoryLink(external, owned.projectDir);
	first.title = 'different';
	await assert.rejects(locate({ create: true }), /migration-owner/u);
	await rm(owned.projectDir, { recursive: true });
	await rename(external, owned.projectDir);
	await rm(owned.projectFile);
	await assert.rejects(locate({ create: true }), /migration-owner/u);
	await writeFile(owned.projectFile,'{}');
	await assert.rejects(locate({ create: true }), /migration-owner/u);
	assert.equal((await readdir(projects)).length, 1);
});

test('a polling hint cannot substitute for a changed ID or authorize an allocation', async t => {
	const { first, projects, locate } = await fixture(t);
	const pollCache = new Map();
	const own = await locate({ create: true });
	assert.equal((await locate({ pollCache })).memoryDir, own.memoryDir);
	await assert.rejects(locate({ pollCache, create: true }), /stale/u);
	await assert.rejects(locate({ verifyOnly: true, create: true }), /stale/u);
	await writeFile(own.projectFile, JSON.stringify({ ...await json(own.projectFile), workspaceId: first.id + '-other' }));
	assert.equal((await locate({ pollCache })).projectDir, undefined);
	assert.equal((await readdir(projects)).length, 1);
});

test('long Unicode primary paths and opaque IDs are separate, including adapters using a path as the ID', async t => {
	const { home, ctx, first, main, other, session, locate, update, legacy, projects } = await fixture(t);
	const path = join(home, ...Array(4).fill('多目录工作区'.repeat(4)));
	await mkdir(path, { recursive: true });
	const canonical = await realpath(path);
	assert.ok(Buffer.byteLength(canonical) > 256);
	first.path = canonical;
	const old = await legacy(canonical);
	assert.equal(await sessionWorkspace(ctx, session), 'ws:' + first.id);
	assert.equal((await locate()).projectDir, old.dir);
	first.id = canonical;
	first.path = main;
	const another = await legacy(main);
	assert.equal(await sessionWorkspace(ctx, session), 'ws:' + canonical);
	const next = await locate();
	assert.equal(next.projectDir, another.dir);
	update(first, other, main);
	assert.deepEqual(await locate(), next);
	first.id = canonical + '/another';
	const fresh = await locate({ create: true });
	assert.equal((await json(fresh.projectFile)).workspaceId, first.id);
	assert.equal((await readdir(projects)).length, 3);
});

test('two old path-only APIs must actually name the same owner', async t => {
	const { first, session, services, ctx, main, other } = await fixture(t);
	delete first.id;
	for (const value of [undefined, { path: other }, { id: 'new', path: main }]) {
		services.workspaceRegistry.resolveBySession = () => value;
		assert.equal(await sessionWorkspace(ctx, session), undefined);
	}
	services.workspaceRegistry.resolveBySession = () => ({ path: main });
	assert.equal(await sessionWorkspace(ctx, session), main);
});

test('allocation preserves empty aliases and uses the exact spelling returned by directory enumeration', async t => {
	const { first, projects, locate } = await fixture(t);
	first.title = 'CAFÉ';
	const empty = join(projects, workspaceSlugs(first)[0].toLowerCase());
	await mkdir(empty, { recursive: true });
	const move = fs.rename;
	const mock = t.mock.method(fs, 'rename', (from, to) =>
		move(from, dirname(to) === projects ? to.normalize('NFD') : to));
	syncBuiltinESMExports();
	try {
		const saved = await locate({ create: true });
		assert.deepEqual(await readdir(empty), []);
		assert.deepEqual(await locate(), saved);
		assert.deepEqual(await locate({ verifyOnly: true }), saved);
		assert.equal((await json(saved.projectFile)).dirName, saved.slug.normalize('NFC'));
		assert.ok((await readdir(projects)).includes(saved.slug));
		assert.ok(sameLocation(saved, await locate()));
	} finally {
		mock.mock.restore();
		syncBuiltinESMExports();
	}
});

test('a copied workspace descriptor quarantines only that ID and never freezes other assignments', async t => {
	const { home, projects, first, main, other, list, legacy, locate, ctx } = await fixture(t);
	const a = await locate({ create: true });
	await mkdir(a.memoryDir);
	await cp(a.projectDir, join(projects, 'backup-copy'), { recursive: true });
	await assert.rejects(locate({ create: true }), /migration-owner/u);
	const second = { ...first, path: main, id: 'second', sessionIds: [] };
	const third = { ...first, path: other, id: 'third', sessionIds: [] };
	list.push(second, third);
	assert.ok((await locate({ create: true }, second)).memoryDir);
	const old = await legacy(other);
	let stop;
	ctx.effect = fn => { stop = fn(); };
	ctx.logger = { warn() {} };
	const runtime = installUpgrades(ctx, { dshHome: home, indexFile: 'MEMORY.md' });
	try {
		await runtime.started;
		assert.equal((await json(old.file)).workspaceId, third.id);
		await assert.rejects(locate(), /migration-owner/u);
	} finally {
		await stop();
	}
});

test('publishing a new directory never exposes a two-link descriptor or waits for its own allocation lock', async t => {
	const { projects, home, locate } = await fixture(t);
	const move = fs.rename;
	let observed = false;
	const mock = t.mock.method(fs, 'rename', async (from,to) => {
		if (dirname(to) !== projects) return move(from, to);
		assert.match(basename(from), /^\.dsh-automemory-tmp-/u);
		assert.equal((await stat(join(from, '.project.json'))).nlink, 1);
		assert.equal((await locate({ verifyOnly: true })).projectDir, undefined);
		assert.equal((await locate({ pollCache: new Map() })).projectDir, undefined);
		assert.equal((await migrationRegistry(home)).size, 0);
		await move(from, to);
		assert.equal((await stat(join(to, '.project.json'))).nlink, 1);
		assert.equal((await locate({ verifyOnly: true })).projectDir, to);
		observed = true;
	});
	syncBuiltinESMExports();
	try {
		await locate({ create: true });
		assert.ok(observed);
	} finally {
		mock.mock.restore();
		syncBuiltinESMExports();
	}
});

for (const kind of ['workspace', 'path']) {
	test('interruption before and after new ' + kind + ' directory publication never traps the next allocation', async t => {
		for (const phase of ['before','after']) {
			const { home, main, first, projects, ctx, locate, list, other } = await fixture(t);
			const script = [
				'import fs from "node:fs/promises"; import {syncBuiltinESMExports} from "node:module";',
				'import {dirname,join} from "node:path";',
				'const [dshHome,path,id,title,phase,kind]=process.argv.slice(1);',
				'const rename=fs.rename;',
				'fs.rename=async(from,to)=>{if(dirname(to)!==join(dshHome,"projects"))return rename(from,to);',
				'if(phase==="after")await rename(from,to);process.exit(76)};syncBuiltinESMExports();',
				'const {ownerLocation} = await import(' + JSON.stringify(new URL('../lib/workspace-store.js', import.meta.url).href) + ');',
				'await ownerLocation({get:()=>({list:()=>[{id,title,path}]})},',
				'{dshHome,ownerKey:kind==="path"?path:"ws:"+id,create:true});',
			].join('\n');
			await assert.rejects(exec(process.execPath, ['--input-type=module','-e',script,home,main,first.id,first.title,phase,kind]),
				{ code: 76 });
			const read = create => ownerLocation(ctx, { dshHome: home, ownerKey: kind === 'path' ? main : 'ws:' + first.id, create });
			assert.equal(!!(await read(false)).projectDir, phase === 'after');
			const actual = await read(true);
			assert.equal((await stat(actual.projectFile)).nlink, 1);
			assert.equal((await json(actual.projectFile)).kind, kind);
			const next = { ...first, id: 'other', path: other, sessionIds: [] };
			list.push(next);
			assert.notEqual((await locate({ create: true }, next)).projectDir, actual.projectDir);
			assert.equal((await readdir(projects)).filter(name => !name.startsWith('.')).length, 2);
		}
	});
}

test('a newly bound store cannot inherit a previous path upgrade preview or a cached ownership failure', async t => {
	const { home, main, ctx, locate, legacy } = await fixture(t);
	const { dir } = await legacy();
	await writeFile(join(dir, 'memory','MEMORY.md'), '- **验收**: 首批交付在春季验收。\n');
	let stop;
	ctx.effect = fn => { stop = fn(); };
	ctx.logger = { warn() {} };
	const profiles = ctx.get;
	ctx.get = name => name === 'workspaceRegistry' ? undefined : profiles(name);
	const config = { dshHome: home, indexFile: 'MEMORY.md', homeDisplay: '~/.dsh' };
	const upgrades = installUpgrades(ctx, config);
	const locked = Promise.withResolvers(), release = Promise.withResolvers();
	const blocker = withDirectoryLock(await backupDirectory(dir, true), () => {
		locked.resolve();
		return release.promise;
	});
	try {
		await upgrades.started;
		await locked.promise;
		const path = await ownerLocation(ctx, { dshHome: home, ownerKey: main });
		const preview = await upgrades.before(path, undefined, { allowPreview: true });
		assert.equal(preview.items.length, 1);
		assert.equal(preview.migration.phase, 'backing-up');
		const pathWork = upgrades.before(path);
		ctx.get = profiles;
		const next = await locate();
		assert.notEqual(next.identity, path.identity);
		const pending = await upgrades.before(next, undefined, { allowPreview: true });
		assert.deepEqual(pending.items, []);
		assert.equal(pending.migration.phase, 'checking');
		release.resolve();
		const previous = await pathWork;
		assert.equal(previous.migration.issue, 'migration-owner');
		assert.equal(upgrades.status(dir, next.identity).issue, undefined);
		assert.equal(await upgrades.before(next, undefined, { passive: true }), undefined);
		assert.equal(upgrades.stats().paused, 0);
		assert.equal((await json(join(dir,'.memory-state','state.json'))).migration.imported, 1);
	} finally {
		release.resolve();
		await blocker;
		await stop();
	}
});
