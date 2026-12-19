/**
 * Run the real plugin entry point with a small host adapter. DSH provides the
 * peer modules when installed, so CI supplies only the interfaces used here.
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { resolveProjectLocation } from '../lib/paths.js';

const peers = {
	'@deepseek-ai/dsh-tools': 'export const defineTool = tool => tool',
	'@deepseek-ai/dsh-llm': `
		export const createUserMessage = data => ({role: 'user', ...data});
		export class BlockAssembler {
			parts = [];
			push(chunk) {
				if (chunk.type === 'block-end') this.parts[chunk.index] = chunk.block;
				if (chunk.type === 'text-delta') {
					const part = this.parts[chunk.index] ??= { type: 'text', text: '' };
					part.text += chunk.text;
				}
				if (chunk.type === 'finish') this.finish = chunk.reason;
			}
			blocks() { return this.parts; }
		}`,
	'@deepseek-ai/dsh-home-paths': 'export const resolveDshHome = () => process.env.DSH_HOME, dshHomeDisplay = () => "~/.dsh"',
	'@deepseek-ai/schemastery': `
		const field = () => ({ min: field, max: field, step: field, default: value => value });
		export default {object: value => value, array: field, string: field, number: field, boolean: field}`,
};
const hooks = registerHooks({
	resolve(specifier, context, next) {
		if (!Object.hasOwn(peers, specifier)) return next(specifier, context);
		return { url: 'data:text/javascript,' + encodeURIComponent(peers[specifier]), shortCircuit: true };
	},
});
const { apply } = await import('../index.js');
hooks.deregister();

async function simulate(context, config = {}, { web = true } = {}) {
	const dshHome = await mkdtemp(join(tmpdir(), 'dsh-host-'));
	context.after(() => rm(dshHome, { recursive: true, force: true }));
	const oldHome = process.env.DSH_HOME;
	let tool, route, turn = 0;
	const history = [];
	const listeners = {};
	const disposers = [];
	const requests = [];
	const warnings = [];
	let respond = () => '{"memories":[]}';
	const llm = {
		async prepareCall(route, signal, configure) {
			signal.throwIfAborted();
			const { provider, model, ...controls } = route;
			return {
				config: { provider, model, ...configure(controls, { reasoning: { efforts: [{ id: 'low' }] } }) },
				async *stream(options) {
					requests.push(options);
					const output = await respond(options);
					if (Array.isArray(output)) return yield* output;
					yield { type: 'text-delta', index: 0, text: output.slice(0, 4) };
					yield { type: 'text-delta', index: 0, text: output.slice(4) };
					yield { type: 'finish', reason: { kind: 'stop' } };
				},
			};
		},
	};
	let session = {
		id: 'test-session',
		header: {},
		surface: { nodes: [] },
		eventAt: (id) => history[id],
	};
	const agent = { get session() { return session; } };
	let cwd;
	const opened = [];
	const desktopFiles = {
		canOpen: () => true,
		open: async ({ path }, signal) => { signal.throwIfAborted(); opened.push(path); },
	};
	const services = { llm, desktopFiles };
	const ctx = {
		workingDirectory: { get: (current) => { assert.equal(current, session); return cwd; } },
		sessions: { get: (id) => id === session.id ? session : undefined },
		connection: { fetch: { register(value) {
			assert.equal(value.path, '/api/project-memory/recent');
			assert.deepEqual(value.methods, ['GET', 'POST']);
			route = value;
			return () => { route = undefined; };
		} } },
		inject: (keys, fn) => { if (keys.every(key => key in ctx)) fn(ctx); },
		effect: (fn) => { const dispose = fn(); if (dispose) disposers.push(dispose); },
		get: (name) => services[name],
		tools: { register: (value) => { tool = value; } },
		on: (name, fn) => { listeners[name] = fn; },
		logger: { warn: (message, ...args) => { warnings.push([message, ...args].join(' ')); } },
	};
	if (!web) delete ctx.connection;
	try {
		process.env.DSH_HOME = dshHome;
		apply(ctx, config);
	} finally {
		if (oldHome === undefined) delete process.env.DSH_HOME;
		else process.env.DSH_HOME = oldHome;
	}
	assert.equal(tool.name, 'memory');
	const preStep = listeners['agent/pre-step'];
	function emit(type, data, surfaceOp) {
		const event = { type, data, surfaceOp };
		const id = history.push(event) - 1;
		if (surfaceOp === 'append') session.surface.nodes.push(id);
		return listeners['session/event']?.(session, event);
	}
	function reply(content, fields = {}) {
		const source = { kind: 'model', provider: 'test-provider', model: 'test-model' };
		const message = { role: 'assistant', source, content };
		emit('assistant/message', { turn, step: 1, message, ...fields }, 'append');
	}
	function end(kind = 'completed') {
		return emit('turn/end', { turn, reason: { kind } });
	}
	async function dispose() {
		for (const callback of disposers.splice(0)) await callback();
	}
	context.after(dispose);
	async function select(name) {
		cwd = join(dshHome, name);
		await mkdir(join(cwd, '.git'), { recursive: true });
	}
	await select('first');
	return {
		tool, preStep, select, requests, warnings, emit, reply, end, dispose, llm,
		services, opened, dshHome,
		get cwd() { return cwd; },
		get route() { return route; },
		panel(params = {}, options = {}) {
			const query = new URLSearchParams({ sessionId: session.id, ...params });
			return route.fetch(new Request('http://localhost' + route.path + '?' + query, options));
		},
		get session() { return session; },
		respond: (callback) => { respond = callback; },
		complete: (text, kind) => { reply([{ type: 'text', text }]); return end(kind); },
		newSession() {
			session = { ...session, id: session.id + '-new', header: {}, surface: { nodes: [] } };
			turn = 0;
		},
		memoryDir: async () => (await resolveProjectLocation({ dshHome, projectRoot: cwd })).memoryDir,
		execute: (args) => tool.execute(args, { agent }),
		compact() { session.surface.nodes.length = 0; },
		async turn({ modelSelection, step = 1, reject = false, empty = false, text = 'hello', source = 'user', blocks = [] } = {}) {
			if (step === 1) emit('turn/start', { turn: ++turn });
			const messages = empty ? [] : [{ role: 'user', source: { kind: source }, content: [{ type: 'text', text }, ...blocks] }];
			const decision = { kind: reject ? 'reject' : 'enter', messages };
			const result = await preStep({ agent, messages, turn, step, modelSelection, signal: new AbortController().signal }, async () => decision);
			if (result.kind === 'reject') return;
			for (const message of result.messages) emit('user/message', message, 'append');
			const reminder = result.messages[messages.length];
			if (!reminder) return undefined;
			assert.equal(reminder.source.kind, 'project-memory');
			return { source: reminder.source, text: reminder.content[0].text };
		},
	};
}

test('the loader observes turn boundaries, deduplicates and restores compacted history', async (context) => {
	const host = await simulate(context);
	assert.equal(await host.turn({ empty: true }), undefined);
	assert.equal(await host.turn({ step: 2 }), undefined);
	assert.equal(await host.turn({ reject: true }), undefined);
	assert.deepEqual((await host.turn()).source.files, []);
	assert.equal(await host.turn(), undefined);
	await host.execute({ command: 'create', path: 'MEMORY.md', file_text: 'current' });
	assert.match((await host.turn()).text, /current/u);
	assert.equal(await host.turn(), undefined);
	host.compact();
	assert.match((await host.turn()).text, /current/u);
	await host.execute({ command: 'delete', path: 'MEMORY.md' });
	assert.match((await host.turn()).text, /empty snapshot replaced/u);
	assert.equal(await host.turn(), undefined);
});

test('switching projects replaces equal or empty snapshots and refreshes preserved timestamps', async (context) => {
	const host = await simulate(context);
	const first = await host.turn();
	await host.select('second');
	const empty = await host.turn();
	assert.notEqual(empty.source.memoryDirectory, first.source.memoryDirectory);
	assert.match(empty.text, /active project has changed/u);
	const stamp = new Date('2026-01-01T00:00:00Z');
	for (const project of ['second', 'first']) {
		await host.select(project);
		await host.execute({ command: 'create', path: 'MEMORY.md', file_text: 'same' });
		await utimes(join(await host.memoryDir(), 'MEMORY.md'), stamp, stamp);
		const snapshot = await host.turn();
		assert.match(snapshot.text, /same/u);
		assert.equal(await host.turn(), undefined);
	}
	const file = join(await host.memoryDir(), 'MEMORY.md');
	await writeFile(file, 'edit');
	await utimes(file, stamp, stamp);
	assert.match((await host.turn()).text, /## MEMORY.md\n\nedit/u);
	await host.select('second');
	assert.match((await host.turn()).text, /## MEMORY.md\n\nsame/u);
	assert.match(await host.execute({ command: 'view', path: 'MEMORY.md' }), /same$/u);
});

test('tool hints use the configured index, limits and actual auto-load rules', async (context) => {
	const host = await simulate(context, { indexFile: 'START.md', maxSourceBytes: 8 });
	assert.match(host.tool.description, /START\.md/u);
	assert.match(host.tool.parameters.path.description, /START\.md/u);
	assert.match(await host.execute({ command: 'view' }), /START\.md/u);
	assert.match((await host.turn()).text, /START\.md/u);
	const create = (path, file_text) => host.execute({ command: 'create', path, file_text });
	assert.match(await create('topics/db.md', 'topic'), /Use "view"/u);
	assert.match(await create('guide.txt', 'plain'), /Use "view"/u);
	assert.match(await create('large.md', '中'.repeat(3)), /exceeds/u);
	assert.equal(await host.turn(), undefined);
	assert.match(await create('START.md', 'index'), /Eligible/u);
	await create('aaa.MD', 'body');
	assert.deepEqual((await host.turn()).source.files, ['START.md', 'aaa.MD']);
});

test('disabled loader leaves the tool available and bounds the whole UTF-8 view', async (context) => {
	const host = await simulate(context, { maxBytes: 0 });
	assert.equal(host.preStep, undefined);
	assert.match(host.tool.description, /disabled/u);
	const path = 'MEMORY.md';
	const result = await host.execute({ command: 'create', path, file_text: '汉'.repeat(40000) });
	assert.match(result, /disabled/u);
	const view = await host.execute({ command: 'view', path });
	assert.ok(Buffer.byteLength(view) <= 65536);
	assert.match(view, /view truncated/u);
	assert.ok(!view.includes('\uFFFD'));
});

const note = (key, text, relations = []) => JSON.stringify({ memories: [{ key, text }], relations });
const review = (relations, expired = []) => JSON.stringify({ memories: [], relations, expired });
const status = async host => (await (await host.panel({ updates: 1 })).json());
const modelSelection = { provider: 'test-provider', model: 'test-model' };
const inputOf = (options) => JSON.parse(options.messages[0].content[0].text);

test('a completed multi-step turn learns project facts without a memory call, then refreshes existing and new sessions', async (context) => {
	const host = await simulate(context);
	await host.execute({ command: 'create', path: 'MEMORY.md', file_text: 'private handwritten index' });
	await host.turn({ text: '这个项目使用 pnpm。', blocks: [{ type: 'file', name: 'attachment' }] });
	host.reply([{ type: 'text', text: 'intermediate plan' }, { type: 'tool-call', arguments: 'raw tool call' }]);
	host.emit('tool/result', { content: [{ type: 'text', text: 'raw output' }] }, 'append');
	await host.turn({ step: 2, source: 'runtime-context', text: 'synthetic reminder' });
	host.emit('user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'old summary' }] }, { op: 'replace' });
	await host.turn({ step: 3, text: '用 test:ci。' });
	host.reply([{ type: 'reasoning', text: 'hidden thoughts' }, { type: 'text', text: 'pnpm test:ci 已通过。' }]);
	assert.equal(host.requests.length, 0);
	host.respond(() => note('测试命令', '使用 pnpm test:ci。'));
	await host.end();
	await host.end(); // no replay of the same turn
	assert.deepEqual(host.warnings, []);
	assert.equal(host.requests.length, 1);
	const [options] = host.requests;
	assert.equal(options.sessionId, 'test-session');
	assert.equal(options.purpose, 'project-memory');
	assert.equal(options.provider, 'test-provider');
	assert.equal(options.model, 'test-model');
	assert.equal(options.reasoningEffort, 'low');
	assert.equal(options.tools, undefined);
	assert.equal(options.messages.length, 1);
	assert.deepEqual(inputOf(options), { user: '这个项目使用 pnpm。\n用 test:ci。', answer: 'pnpm test:ci 已通过。', workspace: [], previous: [], automatic: [],
		saved: [{ id: 'm0', key: 'MEMORY.md', text: 'private handwritten index' }] });
	const dir = await host.memoryDir();
	assert.equal(await readFile(join(dir, 'MEMORY.md'), 'utf8'), 'private handwritten index');
	assert.match((await host.turn()).text, /replaced[\s\S]+使用 pnpm test:ci。/u);
	assert.equal(await host.turn(), undefined);
	host.newSession();
	const loaded = await host.turn();
	assert.deepEqual(loaded.source.files, ['MEMORY.md', 'AUTO_MEMORY.md']);
	assert.match(loaded.text, /使用 pnpm test:ci。/u);
	assert.match(await host.execute({ command: 'view', path: 'AUTO_MEMORY.md' }), /测试命令/u);
});

test('new turns correct a stable key, deduplicate, and tolerate no new facts', async (context) => {
	const host = await simulate(context);
	for (const [key, value, kind] of [['manager', 'npm'], ['manager', 'pnpm', 'conflict'], ['runner', 'pnpm', 'duplicate'], ['manager', 'pnpm', 'duplicate']]) {
		host.respond(() => note(key, value, kind ? [[kind, 'n0', 'a0']] : []));
		await host.turn({ text: 'Please use ' + value });
		await host.complete('Done.');
	}
	assert.deepEqual(inputOf(host.requests[1]).automatic, [{ id: 'a0', key: 'manager', text: 'npm' }]);
	assert.deepEqual(inputOf(host.requests[3]).automatic, [{ id: 'a0', key: 'manager', text: 'pnpm' }]);
	assert.equal(await host.turn(), undefined);
	host.respond(() => '{"memories":[]}');
	await host.complete('No changes.');
	assert.equal(await host.turn(), undefined);
	assert.equal(host.requests.length, 5);
	assert.deepEqual(host.warnings, []);
});

test('no extraction for rejected, synthetic, incomplete, opted-out, secret or manually edited turns', async (context) => {
	const host = await simulate(context);
	for (const kind of ['aborted', 'error', 'blocked', 'max-tokens', 'interrupted', 'forked']) {
		await host.turn();
		await host.complete('result', kind);
	}
	for (const options of [
		{ empty: true }, { reject: true }, { source: 'project-memory' }, { source: 'runtime-context' },
		{ text: ' ' }, { text: '不要记住这次对话' }, { text: 'Please do not save this.' },
		{ text: 'my api_key = sample' }, { text: '令牌是 abc' }, { text: 'sk-1234567890abcdef' },
	]) {
		await host.turn(options);
		await host.complete('done');
	}
	await host.turn();
	await host.complete('Authorization: Bearer example');
	await host.turn();
	host.reply([{ type: 'text', text: 'partial' }], { interrupted: true });
	await host.end();
	await host.turn();
	host.reply([{ type: 'reasoning', text: 'private' }]);
	await host.end();
	await host.turn();
	host.emit('tool/call', { name: 'memory', arguments: '{"command":"delete"}' });
	await host.complete('Deleted notes.');
	host.session.header.origin = 'subagent';
	await host.turn();
	await host.complete('done');
	assert.deepEqual(host.requests, []);
	assert.deepEqual(await readdir(await host.memoryDir()), []);
});

test('project switch mid-turn drops the mixed turn, a switch after completion never redirects a pending write', async (context) => {
	const host = await simulate(context);
	const first = await host.memoryDir();
	await host.turn();
	await host.select('second');
	await host.complete('mixed');
	await host.turn();
	host.emit('workspace-root/change', { cwd: 'third' });
	await host.complete('also mixed');
	assert.deepEqual(host.requests, []);
	const second = await host.memoryDir();
	const response = Promise.withResolvers();
	host.respond(() => response.promise);
	await host.turn({ text: 'use SQLite' });
	const work = host.complete('use SQLite');
	await host.select('first');
	response.resolve(note('db', 'SQLite'));
	await work;
	assert.deepEqual(await readdir(first), []);
	assert.match(await readFile(join(second, 'AUTO_MEMORY.md'), 'utf8'), /SQLite/u);
	assert.doesNotMatch((await host.turn()).text, /SQLite/u);
});

test('automatic extraction is optional and does not affect manual tools or loading', async (context) => {
	const host = await simulate(context, { autoExtract: false });
	await host.turn();
	await host.complete('Use yarn.');
	assert.deepEqual(host.requests, []);
	assert.deepEqual(await readdir(await host.memoryDir()), []);
	await host.execute({ command: 'create', path: 'user.md', file_text: 'manual only' });
	assert.match((await host.turn()).text, /manual only/u);
	assert.doesNotMatch(host.tool.description, /AUTO_MEMORY/u);
	for (const [key, value] of [['autoExtract', 'false'], ['autoExtractTimeoutMs', 0], ['autoExtractTimeoutMs', 2 ** 31], ['maxAutoMemoryBytes', 0.5]]) {
		assert.throws(() => apply({}, { [key]: value }), new RegExp(key));
	}
});

test('failed, incomplete, or unsafe responses leave no file or transcript in diagnostics, then the next turn can succeed', async (context) => {
	const host = await simulate(context);
	const sensitive = 'PRIVATE_PROVIDER_TEXT';
	const payload = note('runner', 'pnpm');
	for (const invalid of [
		() => { throw new Error(sensitive); },
		() => 'response: ' + sensitive,
		() => note('db', 'password=' + sensitive),
		() => [{ type: 'text-delta', index: 0, text: payload }],
		() => [{ type: 'text-delta', index: 0, text: payload }, { type: 'finish', reason: { kind: 'max-tokens' } }],
		() => [{ type: 'block-end', index: 0, block: { type: 'tool-call' } }, { type: 'finish', reason: { kind: 'stop' } }],
	]) {
		host.respond(invalid);
		await host.turn({ text: sensitive });
		await host.complete('done');
	}
	assert.equal(host.warnings.length, 6);
	assert.ok(!JSON.stringify(host.warnings).includes(sensitive));
	assert.deepEqual(await readdir(await host.memoryDir()), []);
	host.respond(() => [
		{ type: 'block-end', index: 0, block: { type: 'reasoning', text: sensitive } },
		{ type: 'block-end', index: 1, block: { type: 'text', text: payload } },
		{ type: 'finish', reason: { kind: 'stop' } },
	]);
	await host.turn();
	await host.complete('done');
	assert.match((await host.turn()).text, /pnpm/u);
});

test('the background queue preserves correction order, never locks the tool during a model request, and honors intervening edits', async (context) => {
	const host = await simulate(context);
	const started = Promise.withResolvers();
	const response = Promise.withResolvers();
	host.respond(() => { started.resolve(); return response.promise; });
	await host.turn();
	const first = host.complete('npm');
	await started.promise;
	await host.execute({ command: 'create', path: 'manual.md', file_text: 'manual' });
	await host.turn();
	host.respond(() => note('manager', 'pnpm', [['conflict', 'n0', 'a0']]));
	const second = host.complete('pnpm');
	assert.equal(host.requests.length, 1);
	response.resolve(note('manager', 'npm'));
	await Promise.all([first, second]);
	assert.deepEqual(inputOf(host.requests[1]).automatic, [{ id: 'a0', key: 'manager', text: 'npm' }]);
	const path = 'AUTO_MEMORY.md';
	for (const command of ['str_replace', 'delete']) {
		const ready = Promise.withResolvers();
		const later = Promise.withResolvers();
		host.respond(() => { ready.resolve(); return later.promise; });
		await host.turn();
		const delayed = host.complete('npm');
		await ready.promise;
		await host.execute({ command, path, old_str: 'pnpm', new_str: 'yarn' });
		later.resolve(note('manager', 'npm', [['conflict', 'n0', 'a0']]));
		await delayed;
		if (command === 'str_replace') assert.match(await host.execute({ command: 'view', path }), /yarn/u);
	}
	assert.deepEqual(await readdir(await host.memoryDir()), ['manual.md']);
	assert.deepEqual(host.warnings, []);
});

test('an adapter that ignores cancellation cannot hold the queue or publish late after timeout or disposal', async context => {
	for (const dispose of [true, false]) {
		const host = await simulate(context, { autoExtractTimeoutMs: dispose ? 20000 : 150 });
		const started = Promise.withResolvers();
		const response = Promise.withResolvers();
		host.respond(() => { started.resolve(); return response.promise; });
		await host.turn();
		const work = host.complete('done');
		await started.promise;
		if (dispose) await host.dispose();
		await work;
		assert.ok(host.requests[0].signal.aborted);
		if (!dispose) assert.match(host.warnings[0], /timed out/u);
		response.resolve(note('late', 'late text'));
		assert.deepEqual(await readdir(await host.memoryDir()), []);
	}
});

test('long turn fields retain complete UTF-8 characters and both ends, while secret detection runs before clipping', async context => {
	const host = await simulate(context);
	const long = '开始' + '🙂中'.repeat(1500) + '结束';
	await host.turn({ text: long + ' password=unseen ' + long });
	await host.complete(long);
	assert.equal(host.requests.length, 0);
	await host.turn({ text: long });
	await host.complete(long);
	const { user, answer } = inputOf(host.requests[0]);
	for (const text of [user, answer]) {
		assert.ok(Buffer.byteLength(text) <= 4096);
		assert.ok(text.startsWith('开始') && text.endsWith('结束'));
		assert.ok(!text.includes('\uFFFD'));
	}
});

test('a user-owned AUTO_MEMORY.md is neither overwritten nor sent for extraction', async context => {
	const host = await simulate(context);
	const path = 'AUTO_MEMORY.md';
	await host.execute({ command: 'create', path, file_text: 'my handwritten log' });
	await host.turn();
	await host.complete('done');
	assert.deepEqual(host.requests, []);
	assert.equal(await readFile(join(await host.memoryDir(), path), 'utf8'), 'my handwritten log');
	assert.match(host.warnings[0], /AUTO_MEMORY.md/u);
});

test('recheck project ownership before a late response writes to disk', async context => {
	const host = await simulate(context);
	const ready = Promise.withResolvers();
	const later = Promise.withResolvers();
	host.respond(() => { ready.resolve(); return later.promise; });
	await host.turn();
	const dir = await host.memoryDir();
	const pending = host.complete('completed');
	await ready.promise;
	const identity = join(dir, '..', '.project.json');
	const changed = JSON.stringify({ path: join(dir, 'different-owner') });
	await writeFile(identity, changed);
	later.resolve(note('runner', 'private to the original project'));
	await pending;
	assert.deepEqual(await readdir(dir), []);
	assert.equal(await readFile(identity, 'utf8'), changed);
	assert.match(host.warnings[0], /saving/u);
});

test('skip unusable file budgets and ambiguous memory commands, allow read-only tool use', async context => {
	const small = await simulate(context, { maxSourceBytes: 8 });
	await small.turn();
	await small.complete('done');
	assert.deepEqual(small.requests, []);
	const host = await simulate(context);
	for (const args of ['malformed', '{"command":"view"}']) {
		await host.turn();
		host.emit('tool/call', { name: 'memory', arguments: args });
		await host.complete('done');
	}
	assert.equal(host.requests.length, 1);
	assert.deepEqual(host.warnings, []);
});

const openFolder = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' };

test('a profile without Web services keeps extraction and the memory tool', async context => {
	const host = await simulate(context, {}, { web: false });
	assert.equal(host.route, undefined);
	host.respond(() => note('db', 'SQLite'));
	await host.turn();
	await host.complete('Use SQLite.');
	assert.match(await host.execute({ command: 'view', path: 'AUTO_MEMORY.md' }), /SQLite/u);
});

test('panel shows explicit memory tool writes, including separate bullets under the same heading, without extraction', async context => {
	const host = await simulate(context);
	await host.turn({ text: '记住这两条项目约定' });
	assert.deepEqual((await (await host.panel()).json()).items, []);
	const path = 'MEMORY.md';
	const file_text = '# 项目记忆\r\n\r\n## 协作约定\r\n\r\n- 提交前运行测试。\r\n- 变更需要评审。\r\n';
	const args = { command: 'create', path, file_text };
	host.emit('tool/call', { name: 'memory', arguments: JSON.stringify(args) });
	await host.execute(args);
	await host.complete('已保存到项目记忆。');
	assert.equal(host.requests.length, 1);
	assert.equal(inputOf(host.requests[0]).user, undefined);
	assert.equal(inputOf(host.requests[0]).answer, undefined);
	const entries = [
		{ key: '协作约定', text: '变更需要评审。', file: path },
		{ key: '协作约定', text: '提交前运行测试。', file: path },
	];
	assert.deepEqual((await (await host.panel()).json()).items, entries);
	assert.deepEqual((await (await host.panel({ count: 1 })).json()).items, entries.slice(0, 1));
	const dir = await host.memoryDir();
	assert.deepEqual(await readdir(dir), [path]);
	assert.equal(await readFile(join(dir, path), 'utf8'), file_text);
	await host.execute({ command: 'delete', path });
	assert.deepEqual((await (await host.panel()).json()).items, []);
});

test('panel combines saved and automatic entries, honors both count settings and follows project changes', async context => {
	const host = await simulate(context, { recentMemoryCount: 2 });
	const empty = await host.panel();
	assert.equal(empty.status, 200);
	assert.match(empty.headers.get('cache-control'), /no-store/u);
	assert.deepEqual(await empty.json(), { items: [], defaultCount: 2, pending: false });
	assert.deepEqual(await readdir(host.dshHome), ['first'], 'viewing the panel is read-only');
	await host.execute({ command: 'create', path: 'MEMORY.md', file_text: '## Project\nhandwritten' });
	const first = await host.memoryDir();
	const stamp = new Date('2026-01-01T00:00:00Z');
	await utimes(join(first, 'MEMORY.md'), stamp, stamp);
	const entries = [{ key: 'db', text: 'SQLite' }, { key: '构建', text: '使用 pnpm' }, { key: '测试', text: 'node --test' }];
	host.respond(() => JSON.stringify({ memories: entries, relations: [] }));
	await host.turn();
	await host.complete('done');
	const read = async params => (await (await host.panel(params)).json()).items;
	assert.deepEqual(await read(), entries.slice(0, 2));
	assert.deepEqual(await read({ count: 1 }), entries.slice(0, 1));
	const saved = { key: 'Project', text: 'handwritten', file: 'MEMORY.md' };
	assert.deepEqual(await read({ count: 20 }), [...entries, saved]);
	assert.equal(host.requests.length, 1);
	await host.select('other');
	assert.deepEqual(await read({ path: first, cwd: first }), []);
	await host.select('first');
	host.newSession();
	assert.deepEqual(await read({ count: 3 }), entries);
	await utimes(join(first, 'AUTO_MEMORY.md'), stamp, stamp);
	await host.execute({ command: 'insert', path: 'MEMORY.md', insert_line: 2, insert_text: '- newest' });
	assert.deepEqual(await read(), [{ ...saved, text: 'newest' }, saved]);
	assert.deepEqual(await read({ count: 3 }), [{ ...saved, text: 'newest' }, saved, entries[0]]);
	await host.dispose();
	assert.equal(host.route, undefined);
});

test('the panel reads the configured index as plain text and skips metadata, secrets, fences and unrelated files', async context => {
	const host = await simulate(context, { indexFile: 'START.md', autoExtract: false });
	const file = 'START.md';
	const file_text = [
		'\uFEFF---', 'title: hidden metadata', '---', '# Project', '<!-- private', 'comment -->',
		'## Build', '', 'Run the full', 'test suite.', '', '1. **Package manager**: pnpm', '2. **Tests**：pnpm test',
		'- password: hidden', '- **token**: private-value', '~~~json', '- not a note', '~~~', '## Empty heading',
	].join('\r\n');
	for (const path of ['MEMORY.md', 'topics/notes.md', 'other.md', file]) {
		await host.execute({ command: 'create', path, file_text: path === file ? file_text : '- unrelated' });
	}
	assert.deepEqual((await (await host.panel()).json()).items, [
		{ key: 'Tests', text: 'pnpm test', file },
		{ key: 'Package manager', text: 'pnpm', file },
		{ key: 'Build', text: 'Run the full test suite.', file },
	]);
	assert.equal(host.requests.length, 0);
});

test('the most recent copy of a note wins across files, without hiding other topics with the same value', async context => {
	const host = await simulate(context);
	const file = 'MEMORY.md';
	await host.execute({ command: 'create', path: file, file_text: '- **lint**: enabled\n- **tests**: enabled\n- **lint**: enabled' });
	await host.execute({ command: 'create', path: 'AUTO_MEMORY.md', file_text: '<!-- dsh-project-automemory:v1 -->\n- **lint**: enabled\n- **runner**: pnpm\n' });
	const old = new Date('2025-01-01T00:00:00Z');
	await utimes(join(await host.memoryDir(), 'AUTO_MEMORY.md'), old, old);
	assert.deepEqual((await (await host.panel({ count: 3 })).json()).items, [
		{ key: 'lint', text: 'enabled', file },
		{ key: 'tests', text: 'enabled', file },
		{ key: 'runner', text: 'pnpm' },
	]);
});

test('one unreadable source cannot hide the other or bypass normal file checks', async context => {
	const host = await simulate(context, { maxSourceBytes: 100 });
	const dir = await host.memoryDir();
	const path = 'MEMORY.md';
	const saved = { key: 'Runtime', text: 'Node.js', file: path };
	await host.execute({ command: 'create', path, file_text: '# Runtime\n- Node.js' });
	await writeFile(join(dir, 'AUTO_MEMORY.md'), 'unmanaged and private');
	assert.deepEqual(await (await host.panel()).json(), {
		items: [saved], partial: true, pending: false, defaultCount: 5,
	});
	await writeFile(join(dir, 'AUTO_MEMORY.md'), '<!-- dsh-project-automemory:v1 -->\n- **runner**: pnpm\n');
	const verifyAutomaticOnly = async () => {
		assert.deepEqual(await (await host.panel()).json(), {
			items: [{ key: 'runner', text: 'pnpm' }], partial: true, pending: false, defaultCount: 5,
		});
	};
	await writeFile(join(dir, path), 'sensitive'.repeat(20));
	await verifyAutomaticOnly();
	await writeFile(join(dir, path), Buffer.from([0xff]));
	await verifyAutomaticOnly();
	await host.execute({ command: 'delete', path });
	await symlink(host.dshHome, join(dir, path), process.platform === 'win32' ? 'junction' : 'dir');
	await verifyAutomaticOnly();
	const alias = await simulate(context, { indexFile: 'AUTO_MEMORY.md' });
	await alias.execute({ command: 'create', path: 'AUTO_MEMORY.md', file_text: '- this is not a managed file' });
	assert.equal((await alias.panel()).status, 503);
});

test('panel reports pending extraction through publication and displays a corrected topic first', async context => {
	const host = await simulate(context);
	const response = Promise.withResolvers();
	host.respond(() => response.promise);
	await host.turn();
	const work = host.complete('remember this');
	assert.deepEqual(await (await host.panel()).json(), { items: [], pending: true, defaultCount: 5 });
	response.resolve(note('runner', 'npm'));
	await work;
	for (const [key, text] of [['db', 'SQLite'], ['runner', 'pnpm']]) {
		host.respond(() => note(key, text, key === 'runner' ? [['conflict', 'n0', 'a1']] : []));
		await host.turn();
		await host.complete(text);
	}
	assert.deepEqual(await (await host.panel()).json(), {
		items: [{ key: 'runner', text: 'pnpm' }, { key: 'db', text: 'SQLite' }], pending: false, defaultCount: 5,
	});
});

test('panel uses a saved session’s projected directory and releases the observation', async context => {
	const host = await simulate(context, { autoExtract: false, projectRootMarkers: ['.root'] });
	const projectRoot = host.cwd;
	await mkdir(join(projectRoot, '.root'));
	await mkdir(join(projectRoot, 'nested'));
	const dir = await host.memoryDir();
	await host.execute({ command: 'create', path: 'AUTO_MEMORY.md', file_text: '<!-- dsh-project-automemory:v1 -->\n- **runner**: npm\n' });
	await host.select('other');
	let releases = 0;
	host.services.sessionQuery = {
		async observeSession(id, { signal }) {
			signal.throwIfAborted();
			assert.equal(id, 'saved');
			return {
				header: { cwd: host.cwd },
				projections: { values: { workingDirectory: join(projectRoot, 'nested') } },
				[Symbol.dispose]() { releases++; },
			};
		},
	};
	const params = { sessionId: 'saved' };
	assert.deepEqual((await (await host.panel(params)).json()).items, [{ key: 'runner', text: 'npm' }]);
	assert.deepEqual(await (await host.panel(params, openFolder)).json(), { opened: true });
	assert.deepEqual(host.opened, [dir]);
	assert.equal(releases, 2);
});

test('opening creates only the verified memory folder even with automatic loading off', async context => {
	const host = await simulate(context, { maxBytes: 0 });
	assert.equal((await host.panel({}, { method: 'POST' })).status, 415);
	assert.equal((await host.panel({ sessionId: 'missing' }, openFolder)).status, 404);
	assert.deepEqual(host.opened, []);
	const supplied = join(host.dshHome, 'unrelated');
	const request = { ...openFolder, body: JSON.stringify({ path: supplied }) };
	assert.deepEqual(await (await host.panel({ path: supplied }, request)).json(), { opened: true });
	const dir = await host.memoryDir();
	assert.deepEqual(host.opened, [dir]);
	assert.deepEqual(await readdir(dir), []);
	host.services.desktopFiles.canOpen = () => false;
	assert.deepEqual(await (await host.panel({}, openFolder)).json(), { opened: false, directory: dir });
	assert.equal(host.opened.length, 1);
	await host.select('other');
	host.services.desktopFiles.canOpen = () => true;
	await host.panel({}, openFolder);
	assert.deepEqual(host.opened, [dir, await host.memoryDir()]);
	host.services.desktopFiles.open = () => { throw new Error('private diagnostic'); };
	assert.deepEqual(await (await host.panel({}, openFolder)).json(), { opened: false, directory: await host.memoryDir() });
});

test('panel rejects invalid counts, unsafe directories and unmanaged file contents', async context => {
	const host = await simulate(context);
	for (const count of [0, 21, -1, 'invalid', 1.5]) {
		assert.throws(() => apply({}, { recentMemoryCount: count }), /recentMemoryCount/u);
		assert.equal((await host.panel({ count })).status, 400);
	}
	assert.equal((await host.panel({ sessionId: '../outside' })).status, 400);
	await host.execute({ command: 'create', path: 'AUTO_MEMORY.md', file_text: 'sensitive handwritten text' });
	const result = await host.panel();
	assert.equal(result.status, 503);
	assert.doesNotMatch(await result.text(), /sensitive|handwritten/u);
	await host.select('other');
	const dir = await host.memoryDir();
	await symlink(host.dshHome, dir, process.platform === 'win32' ? 'junction' : 'dir');
	for (const options of [{}, openFolder]) {
		const response = await host.panel({}, options);
		assert.equal(response.status, 503);
		assert.ok(!(await response.text()).includes(host.dshHome));
	}
	assert.deepEqual(host.opened, []);
});

const autoHeader = '<!-- dsh-project-automemory:v1 -->\n';
const create = (host, path, file_text) => host.execute({ command: 'create', path, file_text });
const auto = (host, ...lines) => create(host, 'AUTO_MEMORY.md', autoHeader + lines.map(line => '- ' + line + '\n').join(''));
const contents = async (host, file = 'AUTO_MEMORY.md') => readFile(join(await host.memoryDir(), file), 'utf8');

test('semantic corrections replace differently named automatic facts, duplicates are silent and unrelated key collisions survive', async context => {
	const host = await simulate(context);
	await auto(host, '**package**: Install with npm.', '**style**: Indentation is two spaces.', '**database**: SQLite');
	await host.turn({ text: '新依赖统一用 pnpm 安装。缩进还是两个空格。' });
	host.respond(() => JSON.stringify({
		memories: [{ key: '工具链', text: '安装依赖使用 pnpm。' }, { key: '格式', text: '缩进为两格。' }, { key: 'database', text: 'Test data is synthetic.' }],
		relations: [['conflict', 'n0', 'a0'], ['duplicate', 'a1', 'n1']],
	}));
	await host.complete('已验证。');
	assert.deepEqual(host.warnings, []);
	assert.equal(await contents(host), autoHeader + '- **工具链**: 安装依赖使用 pnpm。\n- **database-2**: Test data is synthetic.\n- **style**: Indentation is two spaces.\n- **database**: SQLite\n');
	const { updates } = await status(host);
	assert.equal(updates.length, 1);
	assert.deepEqual(updates[0].changes, ['automatic']);
	assert.equal(updates[0].turn, 1);
	assert.doesNotMatch(JSON.stringify(updates), /npm|SQLite|project|[\\/]/u);
	assert.doesNotMatch((await host.turn()).text, /Install with npm/u);
});

test('workspace guidance and explicit facts veto automatic proposals silently, including collateral auto deletions', async context => {
	const host = await simulate(context);
	await create(host, 'MEMORY.md', '# Backend\n- **迁移**: 数据库用 SQLite。\n- Run tests before each commit.');
	await auto(host, '**other**: Keep demo data.');
	const reminder = await host.turn();
	assert.match(reminder.text, /AGENTS\.md.*MEMORY\.md.*AUTO_MEMORY\.md.*Newer/u);
	host.emit('user/message', { source: { kind: 'agent-instructions', baseline: true }, content: [{ type: 'text', text: 'AGENTS.md: docs go to loc_docs/' }] }, 'append');
	host.respond(() => JSON.stringify({
		memories: [{ key: 'driver', text: 'Use Postgres.' }, { key: '检查', text: '提交前测试。' }, { key: 'docs', text: 'Write docs to tmp.' }],
		relations: [['conflict', 'n0', 'm1'], ['conflict', 'n0', 'a0'], ['duplicate', 'n1', 'm0'], ['conflict', 'w0', 'n2']],
	}));
	await host.complete('done');
	const input = inputOf(host.requests[0]);
	assert.equal(input.workspace[0].text, 'AGENTS.md: docs go to loc_docs/');
	assert.equal(input.saved[1].heading, 'Backend');
	assert.deepEqual(host.warnings, []);
	assert.equal(await contents(host), autoHeader + '- **other**: Keep demo data.\n');
	assert.deepEqual((await status(host)).updates, []);
	assert.equal(await host.turn(), undefined);
});

test('an explicit create clears conflicts and duplicates in AUTO_MEMORY without blocking the next step', async context => {
	const host = await simulate(context);
	await auto(host, '**build**: Run npm ci.', '**locale**: Write comments in Chinese.', '**db**: SQLite');
	const ready = Promise.withResolvers();
	const answer = Promise.withResolvers();
	host.respond(() => { ready.resolve(); return answer.promise; });
	await host.turn({ text: '保存两条约定', modelSelection });
	const path = 'MEMORY.md';
	const args = { command: 'create', path, file_text: '- 安装依赖使用 pnpm。\n- 用中文写注释。\n' };
	host.emit('tool/call', { name: 'memory', arguments: JSON.stringify(args) });
	assert.match(await host.execute(args), /Created/u);
	await ready.promise;
	assert.equal((await status(host)).pending, true);
	assert.equal(await host.turn({ step: 2, empty: true }), undefined);
	await create(host, 'topic.md', 'concurrent');
	assert.deepEqual((await status(host)).updates, []);
	answer.resolve(review([['conflict', 'm1', 'a0'], ['duplicate', 'm0', 'a1']]));
	await host.complete('done');
	assert.equal(host.requests.length, 1);
	assert.deepEqual(host.warnings, []);
	assert.equal(await contents(host), autoHeader + '- **db**: SQLite\n');
	assert.equal(await contents(host, path), args.file_text);
	assert.deepEqual((await status(host)).updates[0].changes, ['promoted']);
	assert.equal(inputOf(host.requests[0]).user, undefined);
});

test('a prepended explicit correction wins, preserving Markdown, unrelated items, BOM and CRLF and marking that turn for the final footer', async context => {
	const host = await simulate(context, { indexFile: 'START.md' });
	const path = 'START.md';
	const header = '\uFEFF---\r\ntitle: private\r\n---\r\n## Build\r\n';
	const trailer = '<!-- do not change -->\r\n~~~\r\n- sample\r\n~~~\r\n- password: hidden\r\n- Keep this.\r\n';
	await create(host, path, header + '- **manager**: Use npm.\r\n- **语言**: 使用中文。\r\n' + trailer);
	await auto(host, '**old**: Install using yarn.');
	await host.turn({ text: '记住新的偏好', modelSelection });
	host.respond(() => review([['conflict', 'm1', 'm4'], ['duplicate', 'm0', 'm3'], ['conflict', 'm1', 'a0']]));
	const insert_text = '- 依赖改用 pnpm。\r\n- Chinese is preferred.\r';
	await host.execute({ command: 'insert', path: '/memories/START.md', insert_line: 4, insert_text });
	await host.complete('Saved.');
	const input = inputOf(host.requests[0]);
	assert.deepEqual(input.saved.map(item => item.text), ['Chinese is preferred.', '依赖改用 pnpm。', 'Keep this.', '使用中文。', 'Use npm.']);
	assert.doesNotMatch(JSON.stringify(input), /private|sample|do not change|hidden/u);
	assert.deepEqual(host.warnings, []);
	assert.equal(await contents(host, path), header + insert_text + '\n' + trailer);
	assert.equal(await contents(host), autoHeader);
	const { updates } = await status(host);
	assert.equal(updates.length, 1);
	assert.deepEqual(updates[0].changes, ['saved', 'promoted']);
	assert.equal(updates[0].turn, 1);
	await host.turn();
	assert.equal((await status(host)).updates[0].turn, 1);
	await host.select('other');
	assert.deepEqual((await status(host)).updates, []);
	host.newSession();
	assert.deepEqual((await status(host)).updates, []);
});

test('an in-place correction compares the removed fact with the final edited entry and distinguishes rewording', async context => {
	const host = await simulate(context);
	const path = 'MEMORY.md';
	await create(host, path, '## Tests\n- Execute npm test before merging.\n');
	await host.turn();
	host.reply([{ type: 'tool-call' }]);
	host.respond(() => review([['conflict', 'p0', 'm0']]));
	await host.execute({ command: 'str_replace', path, old_str: 'npm test', new_str: 'vitest run' });
	await host.complete('Corrected.');
	const { previous, saved } = inputOf(host.requests[0]);
	assert.equal(previous[0].text, 'Execute npm test before merging.');
	assert.equal(saved[0].text, 'Execute vitest run before merging.');
	assert.deepEqual((await status(host)).updates[0].changes, ['saved']);
	await host.turn();
	host.respond(() => review([]));
	await host.execute({ command: 'str_replace', path, old_str: 'Execute', new_str: 'Run' });
	await host.complete('Reworded.');
	assert.equal((await status(host)).updates.length, 1);
	assert.equal(await contents(host, path), '## Tests\n- Run vitest run before merging.\n');
});

test('clean obsolete and duplicate history without extracting a new note', async context => {
	const host = await simulate(context);
	await auto(host, '**legacy**: Use old proxy.', '**new**: 用中文写注释。', '**language**: Comments in Chinese.');
	await host.turn({ text: '旧代理已经下线。' });
	host.respond(() => review([['duplicate', 'a1', 'a2']], [['a0', '旧代理已经下线']]));
	await host.complete('收到。');
	assert.deepEqual(host.warnings, []);
	assert.equal(await contents(host), autoHeader + '- **new**: 用中文写注释。\n');
	assert.deepEqual((await status(host)).updates[0].changes, ['expired']);
});

test('invalid model decisions and injected deletion instructions cannot alter either file or announce success', async context => {
	const host = await simulate(context);
	const path = 'MEMORY.md';
	await create(host, path, '- first\n- second\n');
	await auto(host, '**legacy**: Old note.');
	for (const output of [
		review([['conflict', 'a0', 'm1'], ['conflict', 'm0', 'unknown']]),
		review([['conflict', 'a0', 'a0']]), review([['delete', 'm0', 'm1']]),
		review([['duplicate', 'm0', 'a0'], ['conflict', 'a0', 'm0']]),
		review([], [['m0', 'hello']]), review([], [['a0', 'fabricated evidence']]),
		'{"memories":[],"delete":"MEMORY.md"}', '{"memories":[{"key":"legacy","text":"replacement"}]}',
	]) {
		await host.turn();
		host.respond(() => output);
		await host.complete('done');
	}
	assert.equal(host.warnings.length, 8);
	await host.turn();
	host.respond(() => review([['conflict', 'm0', 'm1']]));
	await host.complete('do not delete explicit history based on an automatic proposal');
	assert.equal(await contents(host, path), '- first\n- second\n');
	assert.equal(await contents(host), autoHeader + '- **legacy**: Old note.\n');
	assert.deepEqual((await status(host)).updates, []);
});

test('a concurrent index change invalidates both files of a pending review and suppresses notices', async context => {
	const host = await simulate(context);
	const path = 'MEMORY.md';
	await create(host, path, '- Use npm.\n');
	await auto(host, '**manager**: Use yarn.');
	const ready = Promise.withResolvers();
	const response = Promise.withResolvers();
	host.respond(() => { ready.resolve(); return response.promise; });
	await host.turn({ modelSelection });
	await host.execute({ command: 'insert', path, insert_line: 1, insert_text: '- Use pnpm.' });
	await ready.promise;
	const external = '- Decided externally.\n';
	await writeFile(join(await host.memoryDir(), path), external);
	response.resolve(review([['conflict', 'm0', 'm1'], ['conflict', 'm0', 'a0']]));
	await host.complete('Saved.');
	assert.equal(await contents(host, path), external);
	assert.equal(await contents(host), autoHeader + '- **manager**: Use yarn.\n');
	assert.deepEqual((await status(host)).updates, []);
});

test('a later edit during an earlier review retains the real order of both edits instead of file order', async context => {
	const host = await simulate(context);
	const path = 'MEMORY.md';
	await create(host, path, '- npm installs packages.\n');
	const started = Promise.withResolvers();
	const slow = Promise.withResolvers();
	host.respond(() => { started.resolve(); return slow.promise; });
	await host.turn({ modelSelection });
	await host.execute({ command: 'insert', path, insert_line: 0, insert_text: '- Install using pnpm.' });
	await started.promise;
	await host.execute({ command: 'insert', path, insert_line: 0, insert_text: '- Use SQLite.' });
	host.respond(() => review([['conflict', 'm1', 'm2']]));
	slow.resolve(review([['conflict', 'm0', 'm1']]));
	await host.complete('done');
	assert.deepEqual(host.warnings, []);
	assert.equal(await contents(host, path), '- Use SQLite.\n- Install using pnpm.\n');
	assert.deepEqual((await status(host)).updates.map(item => item.changes), [['saved']]);
});

test('new explicit notes added outside the tool take priority on the next review', async context => {
	const host = await simulate(context);
	const path = 'MEMORY.md';
	await create(host, path, '- Use npm.\n- Keep tests.\n');
	await host.turn();
	await host.complete('hello');
	await writeFile(join(await host.memoryDir(), path), '- 改用 pnpm 安装依赖。\n- Use npm.\n- Keep tests.\n');
	await host.turn();
	host.respond(() => note('installer', 'Use yarn.', [['conflict', 'n0', 'm0'], ['conflict', 'm0', 'm2']]));
	await host.complete('done');
	assert.deepEqual(host.warnings, []);
	assert.equal(inputOf(host.requests[1]).saved[0].changed, true);
	assert.equal(await contents(host, path), '- 改用 pnpm 安装依赖。\n- Keep tests.\n');
	assert.deepEqual(await readdir(await host.memoryDir()), [path]);
	assert.deepEqual((await status(host)).updates[0].changes, ['saved']);
});

test('an oversized replacement cannot delete the automatic fact it would replace or announce success', async context => {
	const host = await simulate(context, { maxAutoMemoryBytes: 55 });
	await auto(host, '**old**: npm');
	await host.turn();
	host.respond(() => note('manager', 'This project now uses pnpm instead of npm.', [['conflict', 'n0', 'a0']]));
	await host.complete('done');
	assert.equal(await contents(host), autoHeader + '- **old**: npm\n');
	assert.deepEqual((await status(host)).updates, []);
	assert.deepEqual(host.warnings, []);
});

test('independent proposals can share a topic key, equivalent proposals collapse, and a replay is idempotent', async context => {
	const host = await simulate(context);
	const key = '构'.repeat(48);
	const memories = [{ key, text: 'Web uses pnpm.' }, { key, text: 'Backend uses uv.' }, { key: '前端', text: '前端使用 pnpm。' }];
	await host.turn();
	host.respond(() => JSON.stringify({ memories, relations: [['duplicate', 'n0', 'n2']] }));
	await host.complete('done');
	const before = await contents(host);
	assert.equal(before, autoHeader + '- **' + key + '**: Web uses pnpm.\n- **' + '构'.repeat(46) + '-2**: Backend uses uv.\n');
	await host.turn();
	host.respond(() => note(key, 'Web uses pnpm.'));
	await host.complete('repeated');
	assert.equal(await contents(host), before);
	assert.deepEqual((await status(host)).updates, []);
	assert.deepEqual(host.warnings, []);
});

test('a disabled or opted-out turn never sends explicit notes to a reviewer', async context => {
	for (const config of [{ autoExtract: false }, {}]) {
		const host = await simulate(context, config);
		await host.turn({ text: config.autoExtract === false ? 'save' : '不要记住这个对话', modelSelection });
		await create(host, 'MEMORY.md', '- First.\n- Second.\n');
		await host.complete('done');
		assert.equal(host.requests.length, 0);
	}
});

test('a semantic review cannot reintroduce deleted active notes or save freeform model edits', async context => {
	const host = await simulate(context);
	const path = 'MEMORY.md';
	await create(host, path, '- demo\n');
	await host.turn({ modelSelection });
	host.respond(() => note('extra', 'unwanted automatic fact', [['conflict', 'm0', 'm1']]));
	await host.execute({ command: 'insert', path, insert_text: '- other', insert_line: 1 });
	await host.complete('done');
	assert.equal(host.warnings.length, 1);
	assert.deepEqual(await readdir(await host.memoryDir()), [path]);
	assert.equal(await contents(host, path), '- demo\n- other\n');
	assert.deepEqual((await status(host)).updates, []);
});

test('inserting an unlabelled line still compares it with a previously unlabelled paragraph', async context => {
	const host = await simulate(context);
	const path = 'MEMORY.md';
	await create(host, path, 'Documents go in docs.');
	await host.turn({ modelSelection });
	host.respond(() => review([['conflict', 'm0', 'm1']]));
	await host.execute({ command: 'insert', path, insert_line: 0, insert_text: '文档统一放在 loc_docs/。' });
	await host.complete('done');
	assert.deepEqual(host.warnings, []);
	assert.equal(await contents(host, path), '文档统一放在 loc_docs/。\n');
	assert.deepEqual((await status(host)).updates[0].changes, ['saved']);
});

test('duplicate-only explicit saves consolidate quietly and skip every unrelated file', async context => {
	const host = await simulate(context);
	const path = 'MEMORY.md';
	await create(host, path, '- Run tests before pushing.\n');
	await auto(host, '**test**: Test before a push.');
	await create(host, 'private.md', '- Do not send this topic.');
	await host.turn({ modelSelection });
	host.respond(() => review([['duplicate', 'm0', 'm1'], ['duplicate', 'm0', 'a0']]));
	await host.execute({ command: 'insert', path, insert_line: 1, insert_text: '- 推送前先跑测试。' });
	await host.complete('done');
	assert.deepEqual(host.warnings, []);
	assert.equal(await contents(host, path), '- 推送前先跑测试。\n');
	assert.equal(await contents(host), autoHeader);
	assert.doesNotMatch(JSON.stringify(host.requests), /Do not send/u);
	assert.deepEqual((await status(host)).updates, []);
});

test('a timed out manual review preserves the explicit write and never publishes a late removal', async context => {
	const host = await simulate(context, { autoExtractTimeoutMs: 180 });
	const start = Promise.withResolvers();
	const answer = Promise.withResolvers();
	await auto(host, '**pm**: Use yarn.');
	await host.turn({ modelSelection });
	host.respond(() => { start.resolve(); return answer.promise; });
	await create(host, 'MEMORY.md', '- Use pnpm.\n');
	await start.promise;
	await host.complete('done');
	answer.resolve(review([['conflict', 'm0', 'a0']]));
	assert.match(host.warnings[0], /timed out/u);
	assert.equal(await contents(host, 'MEMORY.md'), '- Use pnpm.\n');
	assert.match(await contents(host), /yarn/u);
	assert.deepEqual((await status(host)).updates, []);
});

test('malformed, linked or over-budget explicit input does not weaken the saved-note veto', async context => {
	const host = await simulate(context);
	const dir = await host.memoryDir();
	const path = join(dir, 'MEMORY.md');
	await auto(host, '**pm**: Use yarn.');
	for (const content of [Buffer.from([0xff]), 'a'.repeat(65537)]) {
		await writeFile(path, content);
		await host.turn();
		await host.complete('done');
	}
	await host.execute({ command: 'delete', path: 'MEMORY.md' });
	await symlink(host.dshHome, path, process.platform === 'win32' ? 'junction' : 'dir');
	await host.turn();
	await host.complete('done');
	assert.equal(host.requests.length, 0);
	assert.match(await contents(host), /yarn/u);
	assert.deepEqual((await status(host)).updates, []);
});
