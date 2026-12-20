/** Smoke-test the published browser entry against the DSH module and slot contracts. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import pkg from '../package.json' with { type: 'json' };

async function browser(react = {}, globals = {}) {
	assert.equal(pkg.dsh.client.platform, 'web');
	const file = new URL('../' + pkg.exports['./client'], import.meta.url);
	let entry, dictionaries;
	const slots = new Map();
	const loader = { load: value => { entry = value; } };
	runInNewContext(await readFile(file, 'utf8'), { window: { __ModuleLoader__: loader }, ...globals });
	assert.equal(entry.id, pkg.name);
	const plugin = entry.factory(id => {
		if (id === 'react') return { createElement: (type, props, ...children) => ({ type, props, children }), ...react };
		assert.ok(pkg.dsh.client.inject.includes(id.replace(/\/client$/u, '')));
		return {};
	});
	let language = 'zh';
	plugin.apply({
		effect: fn => fn(),
		locale: {
			register: (_, values) => { dictionaries = values; },
			bind: () => key => dictionaries[language][key],
		},
		slots: {
			inject: (_, fn) => fn(),
			register: (options, component) => { slots.set(options.name, { options, component }); },
		},
	});
	return { slots, dictionaries, english() { language = 'en'; } };
}

test('the browser entry contributes a localized section after background jobs and resets it on project changes', async () => {
	const { slots, dictionaries, english } = await browser();
	const { options, component: Section } = slots.get('conversation.session.panel.section');
	assert.equal(options.name, 'conversation.session.panel.section');
	assert.equal(options.id, 'project-memory');
	assert.ok(options.order > 300);
	assert.equal(options.label(), '项目记忆');
	english();
	assert.equal(options.label(), 'Project memory');
	assert.deepEqual(Object.keys(dictionaries.en).sort(), Object.keys(dictionaries.zh).sort());
	const key = (sessionId, cwd) => Section({
		sessionId, useSession: select => select({ running: false }),
		useProjection: name => { assert.equal(name, 'workingDirectory'); return cwd; },
	}).props.key;
	assert.notEqual(key('session', 'one'), key('session', 'two'));
	assert.notEqual(key('first', 'one'), key('second', 'one'));
});

test('a non-blocking status and a separate completed-turn footer work with the panel closed', async () => {
	const effects = [];
	const listeners = new Map();
	let latest;
	const ref = { current: {} };
	const data = { enabled: true, pending: false, updates: [{ turn: 4, changes: ['saved', 'promoted'], at: Date.now() }] };
	const { slots, dictionaries } = await browser({
		useEffect: effect => effects.push(effect),
		useState: () => [latest, value => { latest = value; }],
		useRef: () => ref,
		useSyncExternalStore: (_, snapshot) => snapshot(),
	}, {
		fetch: async (url, { signal, cache }) => {
			assert.match(url, /updates=1&sessionId=test%20id/u);
			assert.equal(cache, 'no-store');
			signal.throwIfAborted();
			return Response.json(data);
		},
		AbortController, document: {
			hidden: false,
			addEventListener: (name, fn) => listeners.set(name, fn),
			removeEventListener: name => listeners.delete(name),
		}, clearTimeout, setTimeout,
	});
	const props = { sessionId: 'test id', useSession: read => read({ running: false }), useProjection: () => 'project', t: key => dictionaries.zh[key] };
	const dock = slots.get('conversation.input.dock').component(props);
	const Summary = slots.get('conversation.chat.turnTail').component;
	const footer = (turn, kind = 'completed') => Summary({ ...props, turn: { turn, end: { data: { reason: { kind } } } } });
	assert.equal(footer(4), null);
	assert.equal(dock.type(dock.props), undefined);
	const cleanups = effects.map(effect => effect());
	await new Promise(resolve => setImmediate(resolve));
	const view = dock.type(dock.props);
	assert.equal(view.props.role, 'status');
	assert.equal(view.props['aria-live'], 'polite');
	assert.match(JSON.stringify(view), /项目记忆已更新.*最新的主动记忆.*自动记忆/u);
	assert.match(JSON.stringify(footer(4)), /项目记忆已更新/u);
	assert.equal(footer(3), null);
	assert.equal(footer(4, 'aborted'), null);
	data.updates.push({ turn: 5, changes: ['automatic'], at: ref.current.at + 1 });
	await listeners.get('visibilitychange')();
	assert.equal(footer(5), null);
	assert.match(JSON.stringify(dock.type(dock.props)), /已替换冲突的自动记忆/u);
	for (const cleanup of cleanups) cleanup?.();
	assert.equal(listeners.size, 0);
	assert.equal(footer(4), null);
});

test('switching subdirectories refreshes status without replaying a dismissed update or clearing the footer', async () => {
	const effects = [];
	const seen = { current: {} };
	let latest, cwd = 'repo/a', calls = 0, effectIndex;
	const data = { now: 1600, scope: 1, updates: [{ turn: 1, at: 1500, changes: ['saved'] }] };
	const { slots } = await browser({
		useEffect(effect, deps) {
			const i = effectIndex++;
			const previous = effects[i];
			if (previous && deps.every((value, j) => value === previous.deps[j])) return;
			previous?.cleanup?.();
			effects[i] = { cleanup: effect(), deps };
		},
		useState: () => [latest, value => { latest = value; }],
		useRef: () => seen,
		useSyncExternalStore: (_, snapshot) => snapshot(),
	}, {
		fetch: async () => { calls++; return Response.json(data); },
		AbortController, document: { addEventListener() {}, removeEventListener() {} }, setTimeout, clearTimeout,
	});
	const props = { sessionId: 's', useSession: fn => fn({ running: false }), useProjection: () => cwd, t: key => key };
	const Dock = slots.get('conversation.input.dock').component;
	const Summary = slots.get('conversation.chat.turnTail').component;
	const footer = () => Summary({ ...props, turn: { turn: 1, end: { data: { reason: { kind: 'completed' } } } } });
	const render = async () => {
		effectIndex = 0;
		const dock = Dock(props);
		assert.equal(dock.props.key, 's');
		dock.type(dock.props);
		await new Promise(resolve => setImmediate(resolve));
	};
	await render();
	assert.ok(latest && footer());
	latest = null; // The 10-second banner has already timed out.
	cwd = 'repo/b';
	const refresh = render();
	assert.ok(footer());
	await refresh;
	assert.equal(calls, 2);
	assert.equal(latest, null);
	assert.ok(footer());
	cwd = 'other';
	data.scope++;
	data.updates[0] = { turn: 2, at: 1500, changes: ['promoted'] };
	await render();
	assert.equal(footer(), null);
	assert.equal(latest[0], 'promoted');
	data.updates = [];
	cwd = 'empty';
	await render();
	assert.equal(latest, null);
	assert.equal(footer(), null);
	for (const effect of effects) effect.cleanup?.();
});

async function pollingDock(responses) {
	const effects = [];
	const timers = new Map();
	const seen = { current: {} };
	let latest, calls = 0;
	const { slots, dictionaries } = await browser({
		useEffect: effect => effects.push(effect),
		useState: () => [latest, value => { latest = value; }],
		useRef: () => seen,
		useSyncExternalStore: (_, snapshot) => snapshot(),
	}, {
		AbortController,
		document: { hidden: false, addEventListener() {}, removeEventListener() {} },
		fetch: async () => {
			calls++;
			const value = responses.shift();
			if (value instanceof Error) throw value;
			return value instanceof Response ? value : Response.json(value);
		},
		setTimeout: (fn, ms) => { timers.set(fn, ms); return fn; },
		clearTimeout: id => timers.delete(id),
	});
	const props = {
		sessionId: 'test', useSession: read => read({ running: false }),
		useProjection: () => 'cwd', t: key => dictionaries.en[key],
	};
	const dock = slots.get('conversation.input.dock').component(props);
	const render = () => dock.type(dock.props);
	render();
	const cleanups = effects.map(fn => fn());
	await new Promise(resolve => setImmediate(resolve));
	return {
		render,
		get calls() { return calls; },
		get timers() { return [...timers.values()]; },
		async tick() {
			const [fn] = timers.keys();
			assert.ok(fn);
			timers.delete(fn);
			await fn();
		},
		dispose() { for (const fn of cleanups) fn?.(); },
	};
}

test('a completed turn keeps polling through network and HTTP errors, using the Host clock for freshness', async () => {
	const dock = await pollingDock([
		{ enabled: true, pending: true, now: 90000, updates: [] },
		new Response(null, { status: 503 }),
		new Error('offline'),
		{ enabled: true, pending: true, now: 100000, updates: [{ at: 30000, turn: 1, changes: ['expired'] }] },
		{ enabled: true, pending: false, now: 110000, updates: [
			{ at: 30000, turn: 1, changes: ['expired'] },
			{ at: 109000, turn: 2, changes: ['automatic', 'unsupported', 'constructor'] },
		] },
	]);
	for (const ms of [750, 750, 1500, 750]) {
		assert.deepEqual(dock.timers, [ms]);
		assert.ok(!dock.render());
		await dock.tick();
	}
	assert.deepEqual(dock.timers, []);
	assert.equal(dock.calls, 5);
	const view = JSON.stringify(dock.render());
	assert.match(view, /Replaced conflicting automatic notes/u);
	assert.doesNotMatch(view, /obsolete|undefined|unsupported|constructor/u);
	dock.dispose();
});

test('the first status request after completion can recover, but repeated failures and authorization errors stop', async () => {
	const dock = await pollingDock(Array.from({ length: 6 }, () => new Error('offline')));
	for (const ms of [750, 1500, 3000, 6000, 6000]) {
		assert.deepEqual(dock.timers, [ms]);
		await dock.tick();
	}
	assert.equal(dock.calls, 6);
	assert.deepEqual(dock.timers, []);
	dock.dispose();
	for (const status of [400, 401, 403, 404]) {
		const rejected = await pollingDock([new Response(null, { status })]);
		assert.deepEqual(rejected.timers, []);
		rejected.dispose();
	}
});

test('the folder POST is cancelled on unmount and a late response cannot update the new project', async () => {
	const effects = [];
	const folderStates = [];
	const values = [5, {}, { items: [], defaultCount: 5 }, 0];
	const response = Promise.withResolvers();
	let signal;
	const { slots, dictionaries } = await browser({
		useEffect: effect => effects.push(effect),
		useState: () => [values.shift(), value => folderStates.push(value)],
		useRef: () => ({ current: null }),
	}, {
		AbortController, document: { hidden: true, addEventListener() {}, removeEventListener() {} },
		fetch: async (url, options) => {
			assert.equal(options.method, 'POST');
			signal = options.signal;
			return response.promise;
		},
	});
	const section = slots.get('conversation.session.panel.section').component({
		sessionId: 'old', useSession: fn => fn({ running: false }), useProjection: () => 'old',
		t: key => dictionaries.en[key],
	});
	const view = section.type(section.props);
	const dispose = effects[0]();
	const open = view.children.find(node => node?.children?.[0]?.props?.onClick).children[0];
	const pending = open.props.onClick();
	assert.equal(signal.aborted, false);
	dispose();
	assert.equal(signal.aborted, true);
	response.resolve(Response.json({ directory: 'old private directory' }));
	await pending;
	assert.equal(folderStates.length, 1);
	assert.equal(folderStates[0].busy, true);
});
