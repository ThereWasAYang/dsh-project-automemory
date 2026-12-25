/** Local workspace identity, independent of Git and the command execution directory. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { panelWorkspace, sessionWorkspace, startupWorkspaces } from '../lib/workspace.js';
import { encodeProjectSlug, resolveProjectLocation } from '../lib/paths.js';

async function fixture(t) {
	const home = await realpath(await mkdtemp(join(tmpdir(), 'dsh-workspaces-')));
	t.after(() => rm(home, { recursive: true, force: true }));
	const parent = join(home, 'app');
	const child = join(parent, 'web');
	await mkdir(child, { recursive: true });
	const session = { id: 'demo', header: { cwd: parent } };
	const signal = new AbortController().signal;
	const services = {};
	const ctx = {
		get: (key) => services[key],
		workingDirectory: { get: () => child, defaultDirectory: parent },
		sessions: new Map(),
	};
	return { home, parent, child, session, signal, services, ctx };
}

test('the DSH workspace browser owns a session even when its header and current working tree point elsewhere', async t => {
	const { home, parent, child, session, signal, services, ctx } = await fixture(t);
	const other = join(home, 'other');
	await mkdir(other);
	session.header.cwd = other;
	const owner = { path: parent, id: 'owner', sessionIds: [session.id] };
	const execution = { path: child, id: 'shell', sessionIds: ['unrelated'] };
	services.workspaceRegistry = { list: () => [execution, owner] };
	services.profileContext = { name: 'web' };
	let reads = 0;
	services.sessionQuery = { observeSession() { reads++; } };
	assert.equal(await sessionWorkspace(ctx, session), 'ws:owner');
	assert.equal(await panelWorkspace(ctx, session.id, signal), 'ws:owner');
	ctx.sessions.set(session.id, session);
	assert.equal(await panelWorkspace(ctx, session.id, signal), 'ws:owner');
	assert.equal(reads, 0);
	assert.deepEqual(await startupWorkspaces(ctx), { current: parent, roots: new Set([parent, 'ws:owner', 'ws:shell']) });
	owner.sessionIds = [];
	assert.equal(await sessionWorkspace(ctx, session), undefined);
	execution.sessionIds.push(session.id);
	assert.equal(await sessionWorkspace(ctx, session), 'ws:shell');
	owner.sessionIds.push(session.id);
	assert.equal(await sessionWorkspace(ctx, session), undefined, 'two conflicting memberships cannot authorize access');
});

for (const name of ['desktop', 'web']) test('ungrouped ' + name + ' sessions stay unbound even if the shell matches a registered path', async t => {
	const { child, session, signal, services, ctx } = await fixture(t);
	services.profileContext = { name };
	services.sessionQuery = { observeSession: () => ({ header: { cwd: child } }) };
	for (const registry of [undefined, {}, { list() { throw Error('not ready'); } },
		{ list: () => [{ path: child, sessionIds: [] }] }]) {
		services.workspaceRegistry = registry;
		assert.equal(await sessionWorkspace(ctx, session), undefined);
		assert.equal(await panelWorkspace(ctx, session.id, signal), undefined);
	}
});

test('a global default alone, invalid paths, vanished directories and remote host paths are never memory roots', async t => {
	const { parent, child, session, services, ctx } = await fixture(t);
	const file = join(parent, 'plain');
	await writeFile(file, 'demo');
	session.header = {};
	for (const path of ['', '.', 'relative', '/bad\0name', '//server/share', file, join(parent, 'lost'), parent]) {
		ctx.workingDirectory.get = () => path;
		assert.equal(await sessionWorkspace(ctx, session), undefined);
	}
	services.sessionProjections = { getProjections: () => ({ values: { workingDirectory: parent } }) };
	assert.equal(await sessionWorkspace(ctx, session), parent, 'a real selection may equal the default');
	ctx.workingDirectory.get = () => child;
	ctx.workingDirectory.host = () => 'remote';
	assert.equal(await sessionWorkspace(ctx, session), undefined);
	ctx.workingDirectory.host = () => undefined;
	assert.equal(await sessionWorkspace(ctx, session), child);
	ctx.workingDirectory.get = () => { throw Error('unavailable'); };
	assert.equal(await sessionWorkspace(ctx, session), undefined);
});

test('without the workspace browser, a saved session uses its projection then its own header and disposes observations', async t => {
	const { parent, child, session, signal, services, ctx } = await fixture(t);
	let observation, releases = 0;
	services.sessionQuery = { observeSession: async () => ({ ...observation, [Symbol.dispose]() { releases++; } }) };
	const read = () => panelWorkspace(ctx, session.id, signal);
	assert.equal(await read(), undefined);
	observation = { header: session.header };
	assert.equal(await read(), parent);
	observation.projections = { values: { workingDirectory: child } };
	assert.equal(await read(), child);
	observation.projections.values.workingDirectoryHost = 'remote';
	assert.equal(await read(), undefined);
	observation.projections.values = { workingDirectory: 'invalid' };
	assert.equal(await read(), undefined);
	assert.equal(releases, 5);
	delete services.sessionQuery;
	assert.equal(await read(), undefined);
});

test('a path or membership change during filesystem checks cancels the lookup', async t => {
	const { parent, child, session, signal, services, ctx } = await fixture(t);
	let current = child;
	ctx.workingDirectory.get = () => current;
	const live = sessionWorkspace(ctx, session);
	current = parent;
	assert.equal(await live, undefined);
	const workspace = { sessionIds: [session.id], path: parent };
	services.workspaceRegistry = { list: () => [workspace] };
	const cold = panelWorkspace(ctx, session.id, signal);
	workspace.path = child;
	assert.equal(await cold, undefined);
	const next = sessionWorkspace(ctx, session);
	workspace.sessionIds = [];
	assert.equal(await next, undefined);
});

test('DSH canonical aliases reuse a verified 0.7 library while a replaced UI path cannot redirect the session', async t => {
	const { home, child, parent, services, ctx, session } = await fixture(t);
	const alias = join(home, 'web-alias');
	const link = process.platform === 'win32' ? 'junction' : 'dir';
	await symlink(child, alias, link);
	const oldDir = join(home, 'projects', encodeProjectSlug(alias));
	await mkdir(join(oldDir, 'memory'), { recursive: true });
	await writeFile(join(oldDir, '.project.json'), JSON.stringify({ path: alias }));
	const owner = { path: child, sessionIds: [session.id] };
	services.workspaceRegistry = { list: () => [owner] };
	for (const projectRoot of [alias, child]) {
		const location = await resolveProjectLocation({ dshHome: home, projectRoot });
		assert.equal(location.projectDir, oldDir);
		assert.equal(location.projectRoot, child);
	}
	await rename(child, join(parent, 'retired'));
	await symlink(join(parent, 'retired'), child, link);
	assert.equal(await sessionWorkspace(ctx, session), undefined);
});

test('manual copies and multiple matching legacy aliases cannot silently take over another workspace', async t => {
	const { home, child } = await fixture(t);
	const locate = (create = false) => resolveProjectLocation({ dshHome: home, projectRoot: child, create });
	const add = async (slug, path) => {
		const dir = join(home, 'projects', slug);
		await mkdir(join(dir, 'memory'), { recursive: true });
		await writeFile(join(dir, '.project.json'), JSON.stringify({ path }));
		await writeFile(join(dir, 'memory/MEMORY.md'), 'manual copy');
		return dir;
	};
	await add('manual-copy', child);
	assert.equal(await locate(), undefined);
	for (const name of ['one', 'two']) {
		const alias = join(home, name);
		await symlink(child, alias, process.platform === 'win32' ? 'junction' : 'dir');
		const dir = await add(encodeProjectSlug(alias), alias);
		if (name === 'one') assert.equal((await locate()).projectDir, dir);
	}
	await assert.rejects(locate(), /ambiguous legacy project ownership/u);
	await assert.rejects(locate(true), /ambiguous legacy project ownership/u);
});

test('unrelated unreadable identities cannot disable fresh workspaces, while an owned read error remains fatal', async t => {
	const { home, child, parent } = await fixture(t);
	const foreign = await resolveProjectLocation({ dshHome: home, projectRoot: parent });
	const locate = (create = false) => resolveProjectLocation({ dshHome: home, projectRoot: child, create, preview: true });
	const open = fs.open;
	fs.open = async (file, ...args) => {
		if (file === foreign.projectFile) throw Object.assign(Error('unavailable'), { code: 'EIO' });
		return open(file, ...args);
	};
	syncBuiltinESMExports();
	try {
		await assert.rejects(resolveProjectLocation({ dshHome: home, projectRoot: parent }), { code: 'EIO' });
		assert.equal((await locate()).memoryDir, undefined);
		const created = await locate(true);
		assert.equal(created.projectRoot, child);
		assert.equal((await locate()).memoryDir, created.memoryDir);
	} finally {
		fs.open = open;
		syncBuiltinESMExports();
	}
});

test('unchanged status polling shares a bounded alias scan, while real access always discovers newly added identities', async t => {
	const { home, child, parent } = await fixture(t);
	await resolveProjectLocation({ dshHome: home, projectRoot: parent });
	const projects = join(home, 'projects');
	const alias = join(home, 'old-frontend');
	await symlink(child, alias, process.platform === 'win32' ? 'junction' : 'dir');
	const candidate = join(projects, encodeProjectSlug(alias));
	await mkdir(candidate);
	const pollCache = new Map();
	const locate = (create = false) => resolveProjectLocation({ dshHome: home, projectRoot: child, create, preview: true, pollCache });
	const list = fs.readdir;
	let scans = 0;
	fs.readdir = async (path, ...args) => {
		if (path === projects) scans++;
		return list(path, ...args);
	};
	syncBuiltinESMExports();
	try {
		for (let i = 0; i < 6; i++) assert.equal((await locate()).memoryDir, undefined);
		assert.equal(scans, 1);
		await writeFile(join(candidate, '.project.json'), JSON.stringify({ path: alias }));
		const created = await locate(true);
		assert.equal(created.projectDir, candidate, 'a cached miss never permits a fresh allocation');
		assert.equal((await locate()).projectDir, candidate);
		const afterChange = scans;
		assert.equal((await locate()).projectDir, candidate);
		assert.equal(scans, afterChange);
		await writeFile(join(candidate, '.project.json'), JSON.stringify({ path: parent }));
		assert.equal((await locate()).memoryDir, undefined, 'cached hits must recheck the identity');
	} finally {
		fs.readdir = list;
		syncBuiltinESMExports();
	}
});
