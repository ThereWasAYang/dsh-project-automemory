/**
 * Run the real plugin entry point with a small host adapter. DSH provides the
 * peer modules when installed, so CI supplies only the interfaces used here.
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { resolveProjectLocation } from '../lib/paths.js';

const peers = {
	'@deepseek-ai/dsh-tools': 'export const defineTool = tool => tool',
	'@deepseek-ai/dsh-llm': 'export const createUserMessage = data => ({type: "user/message", data})',
	'@deepseek-ai/dsh-home-paths': 'export const resolveDshHome = () => process.env.DSH_HOME, dshHomeDisplay = () => "~/.dsh"',
	'@deepseek-ai/schemastery': 'const field = () => ({default: value => value}); export default {object: value => value, array: field, string: field, number: field}',
};
const hooks = registerHooks({
	resolve(specifier, context, next) {
		if (!Object.hasOwn(peers, specifier)) return next(specifier, context);
		return { url: 'data:text/javascript,' + encodeURIComponent(peers[specifier]), shortCircuit: true };
	},
});
const { apply } = await import('../index.js');
hooks.deregister();

async function simulate(context, config = {}) {
	const dshHome = await mkdtemp(join(tmpdir(), 'dsh-host-'));
	context.after(() => rm(dshHome, { recursive: true, force: true }));
	const oldHome = process.env.DSH_HOME;
	let tool, preStep;
	const history = [];
	const session = {
		surface: { nodes: [] },
		eventAt: (id) => history[id],
	};
	const agent = { session };
	let cwd;
	const ctx = {
		workingDirectory: { get: (current) => { assert.equal(current, session); return cwd; } },
		effect: (fn) => fn(),
		tools: { register: (value) => { tool = value; } },
		on: (name, fn) => { assert.equal(name, 'agent/pre-step'); preStep = fn; },
		logger: { warn: (_message, error) => { throw error; } },
	};
	try {
		process.env.DSH_HOME = dshHome;
		apply(ctx, config);
	} finally {
		if (oldHome === undefined) delete process.env.DSH_HOME;
		else process.env.DSH_HOME = oldHome;
	}
	assert.equal(tool.name, 'memory');
	async function select(name) {
		cwd = join(dshHome, name);
		await mkdir(join(cwd, '.git'), { recursive: true });
	}
	await select('first');
	return {
		tool, preStep, select,
		memoryDir: async () => (await resolveProjectLocation({ dshHome, projectRoot: cwd })).memoryDir,
		execute: (args) => tool.execute(args, { agent }),
		compact() { session.surface.nodes.length = 0; },
		async turn({ step = 1, reject = false, empty = false } = {}) {
			const messages = empty ? [] : [{ type: 'user/message', data: { content: 'hello' } }];
			const decision = { kind: reject ? 'reject' : 'continue', messages };
			const result = await preStep({ agent, messages, step, signal: new AbortController().signal }, async () => decision);
			for (const message of result.messages) session.surface.nodes.push(history.push(message) - 1);
			const reminder = result.messages[messages.length];
			if (!reminder) return undefined;
			assert.equal(reminder.data.source.kind, 'project-memory');
			return { source: reminder.data.source, text: reminder.data.content[0].text };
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
