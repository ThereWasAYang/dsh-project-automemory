import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createAutoDream } from '../lib/dream.js';
import { crossSite, dreamHandler } from '../lib/dream-api.js';
import { createDreamSchedule, IDLE, INTERVAL } from '../lib/dream-schedule.js';
import { createUsageLedger } from '../lib/usage.js';
import { createExtractionUsage } from '../lib/extraction-usage.js';
import { createReplacements } from '../lib/replacements.js';
import { dreamSnapshot } from '../lib/dream-store.js';
import { Edition, readLocked } from '../lib/library.js';
import { record } from '../lib/records.js';
import { withProject } from '../lib/transactions.js';
import { fixture, sample, signal } from '../fixtures/v09/workspace.js';

const route = { provider: 'fixed', model: 'a', timeout: 4000 };
const key = 'ws:w1';
async function until(check) {
	for (let i = 0; i < 200; i++) {
		const value = await check();
		if (value) return value;
		await delay(10);
	}
	assert.fail('condition not reached');
}

function makeClock() {
	let time = Date.now() + 5000;
	const tasks = new Set(), now = () => time;
	return { now, mono: now, timer(fn, ms) { const task = { fn, at: time + ms }; tasks.add(task); return task; },
		clear: task => tasks.delete(task),
		async advance(ms) {
			await Promise.resolve();
			time += ms;
			for (const task of [...tasks]) if (task.at <= time && tasks.delete(task)) task.fn();
			await delay(5);
		},
	};
}
async function host(t, { notes, ask, dream = route } = {}) {
	let release;
	const f = await fixture({ after(callback) { release = callback; } }, notes);
	const { ctx, services } = f;
	const clock = makeClock(), listeners = {}, agents = [], active = [], paused = new Set();
	ctx.on = (name, fn) => { listeners[name] = fn; };
	ctx.inject = (_, fn) => fn({ ...services, effect: fn => fn() });
	ctx.workingDirectory = { get: () => f.path };
	ctx.sessions = services.sessions = { list: () => agents.map(a => a.session), get: id => agents.find(a => a.session.id === id)?.session };
	services.agents = { list: () => agents, get: id => agents.find(a => a.session.id === id) };
	services.jobs = { list: id => active.filter(job => job.owner === id),
		events: { subscribe(_, fn) { listeners.jobs = fn; return () => {}; } } };
	services.llm = { isModelInCatalog: (p, m) => !!p && m !== 'absent' };
	for (const id of ['s1', 's2']) agents.push({ session: { id, header: {}, surface: { nodes: [] } }, status: 'idle',
		inbox: { nextTurn: [], nextStep: [] }, model: { current: () => ({ provider: 'chat', model: id }) } });
	const opts = { clock, usage: createExtractionUsage(createUsageLedger(f.home, { registry: () => f.rows, now: clock.now })),
		paused, replacements: createReplacements(), optsOut: s => s.includes('勿记'), ask: ask ?? (() => assert.fail('unexpected dispatch')) };
	const d = createAutoDream(ctx, { dshHome: f.home, dream }, opts);
	const schedule = createDreamSchedule(f.home, { now: clock.now });
	const peek = () => schedule.peek(key);
	const history = () => d.history({ sessionId: 's1', signal });
	const request = async () => ({ sessionId: 's1', requestId: randomUUID(), actionToken: (await history()).actionToken });
	const start = async () => d.manual(await request(), signal);
	t.after(async () => { await d.close(); await opts.usage.ledger.close(); await schedule.close(); await release(); });
	let turn = 0;
	function task(text = '做个测试', completed = true, agent = agents[0]) {
		const session = agent.session;
		const send = (type, data) => d.observe(session, { type, surfaceOp: 'append', data: { turn, ...data } });
		turn++;
		agent.status = 'running';
		listeners['agent/status']({ agent, status: 'running' });
		send('turn/start');
		send('user/message', { source: { kind: 'user' }, content: [{ type: 'text', text }] });
		send('assistant/message', { message: { source: { kind: 'model', provider: 'origin', model: session.id },
			content: [{ type: 'text', text: '完成了' }] } });
		send('turn/end', { reason: { kind: completed ? 'completed' : 'cancelled' } });
		agent.status = 'idle';
		listeners['agent/status']({ agent, status: 'idle' });
	}
	async function add(n) {
		const edit = new Edition(f.root, await readLocked(f.root, {}, signal));
		edit.set(record({ ...sample, key: '构建' + n, text: '构建序号为' + n }, { sessionId: 's1', extractedAt: new Date().toISOString() }));
		await withProject(f.loc, signal, () => edit.save(signal));
	}
	const finished = n => until(async () => {
		// While a run is active, lease renewal and settlement can replace the
		// schedule twice during one read. Wait for the host's terminal update
		// before checking the independently persisted result for the same run.
		const { current, last } = d.status({ sessionId: 's1' });
		if (current || !last) return;
		const state = await peek();
		if (state.history.length !== n || state.active || state.history[0]?.runId !== last.runId) return;
		if (!(await history()).reason?.includes('publishing')) return state;
	});
	return { ...f, d, clock, schedule, history, task, listeners, active, agents, request, start, add, peek, finished, ...opts };
}

test('auto waits for the last memory operation and full idle interval, uses post-state and never loops', async t => {
	const h = await host(t);
	await h.clock.advance(2 * INTERVAL);
	assert.equal((await h.peek()).rev, 0);
	h.task();
	const leave = h.d.enter(key);
	await h.clock.advance(IDLE);
	assert.equal((await h.peek()).rev, 0);
	leave();
	await h.clock.advance(IDLE - 1);
	assert.equal((await h.peek()).rev, 0);
	await h.clock.advance(1);
	const state = await h.finished(1);
	assert.equal(state.history[0].outcome, 'completed');
	assert.equal(state.history[0].groups.length, 1);
	assert.equal(state.baseline.digest, (await dreamSnapshot(h.loc, signal)).memoryDigest);
	h.task();
	await h.clock.advance(IDLE);
	await until(() => h.d.status({}).nextPollMs > 600000);
	await h.clock.advance(INTERVAL - IDLE - 1);
	assert.equal((await h.peek()).history.length, 1);
	await h.clock.advance(1);
	await until(async () => (await h.history()).lastAutoCheck);
	assert.equal((await h.peek()).lastEndedAt, state.lastEndedAt);
	await h.clock.advance(4 * INTERVAL);
	assert.equal((await h.peek()).history.length, 1);
	await h.add(1);
	h.task();
	await h.clock.advance(IDLE);
	assert.equal((await h.finished(2)).history[0].outcome, 'completed');
});

test('manual bypasses idle, unchanged and cooldown, is idempotent and never queues busy requests', async t => {
	const h = await host(t, { notes: [sample] });
	const body = await h.request();
	const [one, two] = await Promise.all([h.d.manual(body, signal), h.d.manual(body, signal)]);
	assert.deepEqual(one, two);
	const state = await h.finished(1);
	assert.equal(state.history[0].trigger, 'manual');
	assert.equal((await h.d.manual(body, signal)).runId, one.runId);
	await h.start();
	assert.equal((await h.finished(2)).baseline.digest, state.baseline.digest);
	for (const kind of ['running', 'job', 'queued', 'memory-write', 'approval']) {
		const click = await h.request(), agent = h.agents[1];
		let done;
		if (kind === 'running') agent.status = 'running';
		if (kind === 'job') h.active.push({ owner: 's2', status: 'stopping' });
		if (kind === 'queued') agent.inbox.nextTurn.push({ source: { kind: 'user' } });
		if (kind === 'memory-write') done = h.d.enter(key);
		if (kind === 'approval') h.d.observe(agent.session, { type: 'approval/asked', data: { id: 3 } });
		assert.equal((await h.history()).reason, kind);
		await assert.rejects(h.d.manual(click, signal), { message: kind });
		done?.();
		agent.status = 'idle';
		h.active.length = agent.inbox.nextTurn.length = 0;
		h.d.observe(agent.session, { type: 'approval/decided', data: { id: 3 } });
	}
	assert.equal((await h.peek()).history.length, 2);
	await h.clock.advance(INTERVAL);
	assert.equal((await h.peek()).history.length, 2);
});

test('real new input from a second session detaches a hung provider and preserves earlier digest', async t => {
	const started = Promise.withResolvers(), late = Promise.withResolvers();
	const h = await host(t, { notes: [sample, { ...sample, text: sample.text.slice(0, -1) }], ask: async args => {
		await args.beforeDispatch();
		started.resolve(args);
		return late.promise;
	} });
	const before = (await dreamSnapshot(h.loc, signal)).memoryDigest;
	await h.start();
	const { signal: current } = await started.promise;
	assert.ok((await h.history()).current);
	assert.equal(h.d.status({ sessionId: 's2' }).current.stage, 'judge');
	assert.ok(!current.aborted);
	h.listeners['agent/inbox/inserted']({ agent: h.agents[1], message: { source: { kind: 'user' } } });
	assert.deepEqual(h.d.status().runs, []);
	const state = await h.finished(1);
	assert.equal(state.history[0].outcome, 'interrupted');
	assert.equal(state.baseline.kind, 'never');
	assert.equal(state.nextAutoAt, state.lastEndedAt + INTERVAL);
	assert.ok(current.aborted);
	late.resolve({ reply: '{"relation":"keep"}', cost: 1 });
	assert.equal((await dreamSnapshot(h.loc, signal)).memoryDigest, before);
});

test('unknown activity, disabled, partial, unavailable and vetoed routes never grant a manual token', async t => {
	const h = await host(t, { dream: { disabled: 'off' } });
	assert.equal((await h.history()).reason, 'off');
	h.d.configure({ disabled: 'config-invalid' });
	assert.equal((await h.history()).reason, 'config-invalid');
	h.d.configure({ provider: 'a', model: 'absent' });
	assert.equal((await h.history()).reason, 'route-unavailable');
	h.d.configure({ provider: '', model: '', timeout: 1000 });
	assert.deepEqual((await h.history()).effectiveRoute, { provider: 'chat', model: 's1' });
	h.task('勿记');
	assert.equal((await h.history()).reason, 'privacy');
	h.task('正常', false);
	h.paused.add('s1');
	assert.equal((await h.history()).reason, 'privacy');
	h.paused.clear();
	h.services.jobs.list = undefined;
	assert.equal((await h.history()).reason, 'activity-unknown');
	assert.equal((await h.peek()).rev, 0);
});

test('shared automatic budget is persistent and has an exact rolling cutoff', async t => {
	const h = await host(t);
	for (let i = 0; i < 12; i++) assert.ok(await h.schedule.autoBudget(signal, randomUUID()));
	const peer = createDreamSchedule(h.home, { now: h.clock.now });
	await h.clock.advance(2 * INTERVAL - 1);
	assert.ok(!await peer.autoBudget(signal, randomUUID()));
	await h.clock.advance(1);
	assert.ok(await peer.autoBudget(signal, randomUUID()));
	await peer.register(key);
	await assert.rejects(h.start(), /other-host/u);
	await peer.close();
	await h.start();
	await h.finished(1);
});

test('owner routes reject origin changes, arbitrary parameters, stale menus and action replay across workspaces', async t => {
	const internal = origin => new Request('http://dsh.internal/api/project-memory/dream-start',
		{ headers: { origin, host: 'localhost:4001', 'sec-fetch-site': 'same-origin' } });
	assert.equal(crossSite(internal('http://localhost:4001')), false);
	assert.equal(crossSite(internal('http://localhost:4002')), true);
	assert.equal(crossSite(internal('null')), true);
	const h = await host(t);
	const post = dreamHandler('dream-start', h.d, h.usage.ledger, signal);
	const send = (body, origin = 'http://localhost') => post(new Request('http://localhost/api/project-memory/dream-start',
		{ method: 'POST', headers: { 'Content-Type': 'application/json', origin }, body: JSON.stringify(body) }));
	const body = await h.request();
	assert.equal((await send(body, 'https://evil.example')).status, 403);
	assert.equal((await send({ ...body, force: true })).status, 400);
	h.task();
	assert.equal((await send(body)).status, 409);
	assert.equal((await send(await h.request())).status, 202);
	await h.finished(1);
	const get = dreamHandler('usage', h.d, h.usage.ledger, signal);
	for (const q of ['window=1h&window=7d', 'workspace=w1', 'dir=/secret'])
		assert.equal((await get(new Request('http://localhost/?' + q))).status, 400);
	const status = dreamHandler('dream-status', h.d, h.usage.ledger, signal);
	assert.equal((await status(new Request('http://localhost/', { headers: { origin: 'https://evil.example' } }))).status, 403);
	assert.equal((await status(new Request('http://localhost/?sessionId=s1&sessionId=s2'))).status, 400);
	const response = await status(new Request('http://localhost/'));
	assert.equal(response.headers.get('cache-control'), 'private, no-store');
	assert.deepEqual(Object.keys(await response.json()).sort(), ['enabled', 'hostInstance', 'nextPollMs', 'runs', 'seq', 'updatedAt']);
});

const equivalent = [sample, { ...sample, text: sample.text.slice(0, -1) }];

test('only a verified action may observe a current manual run, replay rechecks privacy and settings', async t => {
	const first = Promise.withResolvers(), late = Promise.withResolvers();
	const h = await host(t, { notes: equivalent, ask: async args => {
		await args.beforeDispatch();
		first.resolve();
		return late.promise;
	} });
	const menu = await h.request(), second = await h.request();
	const { runId } = await h.d.manual(menu, signal);
	await first.promise;
	await assert.rejects(h.d.manual({ ...second, actionToken: randomUUID() }, signal), /stale-action/u);
	assert.deepEqual(await h.d.manual(second, signal), { runId, running: true });
	await assert.rejects(h.d.manual(second, signal), /stale-action/u);
	h.paused.add('s1');
	await assert.rejects(h.d.manual(menu, signal), /privacy/u);
	h.paused.clear();
	h.d.configure({ disabled: 'off' });
	await assert.rejects(h.d.manual(menu, signal), /off/u);
	late.resolve({ reply: '{"relation":"keep"}', cost: 1 });
	assert.equal((await h.finished(1)).history[0].outcome, 'interrupted');
});

test('a detached agent and status reads do not cancel an accepted manual recipient', async t => {
	const started = Promise.withResolvers(), resume = Promise.withResolvers();
	const h = await host(t, { notes: equivalent, dream: { provider: '', model: '', timeout: 1000 }, ask: async args => {
		started.resolve(args);
		await resume.promise;
		await args.beforeDispatch();
		return { reply: '{"relation":"keep"}', cost: 1 };
	} });
	const { runId } = await h.start();
	const received = await started.promise;
	h.listeners['agent/disposed']({ agent: h.agents[0] });
	h.services.agents.get = () => undefined;
	assert.equal(h.d.status({ sessionId: 's2' }).current.runId, runId);
	assert.deepEqual(received.route, { provider: 'chat', model: 's1' });
	assert.ok(!received.signal.aborted);
	resume.resolve();
	assert.equal((await h.finished(1)).history[0].outcome, 'completed');
});

test('a newer ordinary turn cannot reenable earlier denied material or implicitly dispatch it', async t => {
	let sent = 0;
	const h = await host(t, { notes: equivalent, ask: () => { sent++; } });
	h.task('勿记');
	assert.equal((await h.history()).reason, 'privacy');
	h.task('继续');
	await h.clock.advance(IDLE);
	assert.equal((await h.finished(1)).history[0].groups.length, 0);
	assert.equal(sent, 0);
});

test('an unclaimed queued message is not an accepted turn and a real tool event still revokes the run', async t => {
	const h = await host(t), agent = h.agents[0], send = h.listeners['session/event'];
	assert.equal(typeof send, 'function');
	const emit = (type, data) => send(agent.session, { type, data: { turn: 48, ...data }, surfaceOp: 'append' });
	emit('turn/start');
	emit('user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: '继续' }] });
	const message = { source: { kind: 'user' } };
	h.listeners['agent/inbox/inserted']({ agent, message });
	h.listeners['agent/inbox/discarded']({ agent, message });
	emit('assistant/message', { message: { source: { kind: 'model', ...route }, content: [{ type: 'text', text: '完成' }] } });
	emit('approval/asked', { id: 'a' });
	assert.equal((await h.history()).reason, 'approval');
	emit('approval/decided', { id: 'a' });
	emit('turn/end', { reason: { kind: 'completed' } });
	await h.clock.advance(IDLE);
	assert.equal((await h.finished(1)).history[0].trigger, 'auto');
});

test('an overdue wakeup observes idle again without adding another twelve hours', async t => {
	const h = await host(t, { notes: [sample] });
	await h.start();
	await h.finished(1);
	await h.clock.advance(INTERVAL);
	await h.add(2);
	h.task();
	await h.clock.advance(IDLE + 61000);
	assert.equal((await h.peek()).history.length, 1);
	await h.clock.advance(IDLE);
	assert.equal((await h.finished(2)).history[0].trigger, 'auto');
});

test('a last-second change to the source bytes never reaches the dispatch boundary', async t => {
	let dispatched = 0;
	const h = await host(t, { notes: equivalent, ask: async args => {
		const item = (await dreamSnapshot(h.loc, signal)).items[0];
		await writeFile(join(h.loc.memoryDir, item.path), item.raw + 'changed');
		await args.beforeDispatch();
		dispatched++;
	} });
	await h.start();
	assert.equal((await h.finished(1)).history[0].outcome, 'failed');
	assert.equal(dispatched, 0);
});

test('an orphaned stream quarantines that provider with a specific reason until it drains', async t => {
	const drain = Promise.withResolvers();
	const h = await host(t, { notes: equivalent, ask: async args => {
		await args.beforeDispatch();
		args.context.onStream(drain.promise);
		return { reply: '{"relation":"unknown"}', cost: 1 };
	} });
	await h.start();
	await h.finished(1);
	assert.equal((await h.history()).reason, 'stream-closing');
	drain.resolve();
	assert.ok((await h.history()).canStartManually);
});

test('default port normalization and cross-origin reads use the Host authority', async t => {
	const h = await host(t);
	const get = dreamHandler('dream-history', h.d, h.usage.ledger, signal);
	for (const [origin, expected] of [['https://example.test', 200], ['https://example.test:443', 200],
		['https://example.test:444', 403], ['https://foreign.test', 403], ['null', 403]]) {
		const req = new Request('http://dsh.internal/?sessionId=s1', { headers: { host: 'example.test:443', origin } });
		assert.equal((await get(req)).status, expected);
	}
});


for (const type of ['memory', 'rule', 'busy']) test('overlapping roots only cancel actual evidence dependencies ' + type, async t => {
	const reached = Promise.withResolvers(), resume = Promise.withResolvers();
	const h = await host(t, {
		notes: type === 'memory' ? equivalent : [{ ...sample, text: '订单服务提交前一律运行 npm test。' }],
		ask: async args => {
			assert.notEqual(type, 'busy');
			await args.beforeDispatch();
			reached.resolve();
			return resume.promise;
		},
	});
	const text = '订单服务提交前必须运行 pnpm test。';
	await writeFile(join(h.path, 'AGENTS.md'), text);
	const session = h.agents[0].session;
	session.surface.nodes = [1];
	session.eventAt = () => ({ type: 'user/message', data: { source: { kind: 'agent-instructions', baseline: true,
		changes: [{ action: 'set', scope: '.\0AGENTS.md', path: 'AGENTS.md', digest: createHash('sha1').update(text).digest('hex') }] },
		content: [{ type: 'text', text }] } });
	h.ws.sessionIds = ['s1'];
	h.rows.push({ id: 'w2', title: 'test', path: h.path, sessionIds: ['s2'] });
	if (type === 'busy') h.agents[1].status = 'running';
	await h.start();
	if (type !== 'busy') {
		await reached.promise;
		assert.ok(h.d.status().runs[0].name.startsWith('test · '));
		h.listeners['agent/inbox/inserted']({ agent: h.agents[1], message: { source: { kind: 'user' } } });
		assert.equal(h.d.status().runs.length, type === 'memory' ? 1 : 0);
		resume.resolve({ reply: '{"relation":"keep"}', cost: 1 });
	}
	const result = (await h.finished(1)).history[0];
	assert.equal(result.outcome, type === 'rule' ? 'interrupted' : 'completed');
	assert.equal(result.groups.length, 0);
});

test('an active subagent or stopping child job prevents manual execution and an empty turn does not start one', async t => {
	const h = await host(t);
	const agent = { session: { id: 's3', header: { origin: 'subagent', parentSession: 's2' } },
		status: 'running', inbox: { nextTurn: [], nextStep: [] } };
	h.agents.push(agent);
	assert.equal((await h.history()).reason, 'running');
	agent.status = 'idle';
	h.active.push({ owner: 's3', status: 'stopping' });
	assert.equal((await h.history()).reason, 'job');
	h.active.length = 0;
	h.listeners['session/event'](h.agents[0].session, { type: 'turn/start', data: { turn: 1 } });
	assert.ok((await h.history()).canStartManually);
	await h.clock.advance(IDLE);
	assert.equal((await h.peek()).history.length, 0);
});
