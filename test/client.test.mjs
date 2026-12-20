/** Smoke-test the published browser entry against the DSH module and slot contracts. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import pkg from '../package.json' with { type: 'json' };

async function browser(react = {}, globals = {}, primitives = {}) {
	assert.equal(pkg.dsh.client.platform, 'web');
	const file = new URL('../' + pkg.exports['./client'], import.meta.url);
	let entry, dictionaries;
	const slots = new Map();
	const loader = { load: value => { entry = value; } };
	runInNewContext(await readFile(file, 'utf8'), { ...globals, window: { ...globals.window, __ModuleLoader__: loader } });
	assert.equal(entry.id, pkg.name);
	const plugin = entry.factory(id => {
		if (id === 'react') return { createElement: (type, props, ...children) => ({ type, props, children }), useId: () => 'test', ...react };
		assert.ok(pkg.dsh.client.inject.includes(id.replace(/\/client$/u, '')));
		return primitives;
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
		useState: () => [latest, value => { latest = typeof value === 'function' ? value(latest) : value; }],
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
		useState: () => [latest, value => { latest = typeof value === 'function' ? value(latest) : value; }],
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
	assert.equal(latest.changes[0], 'promoted');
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
		useState: () => [latest, value => { latest = typeof value === 'function' ? value(latest) : value; }],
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
	const values = [5, { offset: 0 }, {}, {
		items: [], defaultCount: 5, totalCount: 0, offset: 0, counts: { saved: 0, automatic: 0 }, issues: [], context: { files: [] },
	}, 0];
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
	const open = view.children.find(node => node?.props?.className?.endsWith(' tools')).children[0];
	assert.ok(open.children.includes(dictionaries.en.open));
	const pending = open.props.onClick();
	assert.equal(signal.aborted, false);
	dispose();
	assert.equal(signal.aborted, true);
	response.resolve(Response.json({ directory: 'old private directory' }));
	await pending;
	assert.equal(folderStates.length, 1);
	assert.equal(folderStates[0].busy, true);
});

test('all 11 localized configuration fields stage edits against the displayed revision and reset to inherited values', async () => {
	const base = {
		autoExtract: true, extractToolTrace: false, extractProvider: '', extractModel: '', autoExtractTimeoutMs: 20000,
		maxBytes: 16384, maxSourceBytes: 262144, maxAutoMemoryBytes: 65536, recentMemoryCount: 5,
		indexFile: 'MEMORY.md', projectRootMarkers: ['.git'],
	};
	const languages = await Promise.all(['en', 'zh'].map(async lang =>
		JSON.parse(await readFile(new URL('../locale/' + lang + '.json', import.meta.url), 'utf8'))));
	for (const { config } of languages) {
		assert.deepEqual(Object.keys(config).sort(), Object.keys(base).sort());
		for (const key of Object.keys(base)) assert.ok(config[key]?.length > 5);
	}
	const states = [];
	let step;
	const { slots, dictionaries } = await browser({
		useState(value) {
			const i = step++;
			if (states.length === i) states.push(value);
			return [states[i], next => { states[i] = next; }];
		},
	});
	const { options, component } = slots.get('plugins.row.config');
	assert.equal(options.key, pkg.name + '#project-memory');
	const t = (key, vars) => dictionaries.zh[key].replace(/\{(\w+)\}/gu, (_, name) => vars[name]);
	assert.equal(component({ view: 'summary', t }), t('configSummary'));
	const calls = [];
	const state = { status: 'ready', value: base, base, user: { maxBytes: 16384 }, writable: true, revision: 10 };
	const view = component({ view: 'page', t, form: {
		state, mutate: async (ops, revision) => { calls.push(JSON.parse(JSON.stringify({ ops, revision }))); return true; },
	} });
	function render() {
		step = 0;
		return view.type(view.props).children.at(-1);
	}
	function nodes(node) {
		return node?.children ? [node, ...node.children.flat().flatMap(nodes)] : [];
	}
	function control(key) {
		return nodes(render()).find(node => node.props?.['aria-label'] === t(key)).props;
	}
	const change = (key, value) => control(key).onChange({ target: { value } });
	for (const name of Object.keys(base)) assert.ok(control(name));
	assert.equal(control('autoExtract')['aria-describedby'], 'test-autoExtract');
	assert.equal(control('extractToolTrace')['aria-describedby'], 'test-extractToolTrace');
	assert.equal(control('projectRootMarkers').rows, 2);
	assert.equal(render().props.state.dirty, false);
	const hasText = value => nodes(render()).some(node => node.children.includes(value));
	assert.ok(hasText('普通模型最多等待 20 秒，推理模型最多等待 40 秒。'));
	change('autoExtractTimeoutMs', '2147483647');
	assert.ok(hasText('普通模型最多等待 2147483.647 秒，推理模型最多等待 2147483.647 秒。'));
	change('autoExtractTimeoutMs', '20000');
	change('maxBytes', '0');
	change('maxAutoMemoryBytes', '0');
	assert.ok(hasText(t('positiveBytes')));
	assert.ok(nodes(render()).some(node => node.props?.code === 'loading-will-stop'));
	change('maxAutoMemoryBytes', '9007199254740992');
	assert.ok(hasText(t('bytesTooLarge')));
	change('maxBytes', '16384');
	change('maxAutoMemoryBytes', '45');
	assert.ok(nodes(render()).some(node => node.props?.code === 'capacity-too-small'));
	change('maxAutoMemoryBytes', '46');
	assert.ok(!nodes(render()).some(node => node.props?.code === 'capacity-too-small'));
	change('maxAutoMemoryBytes', '65536');
	change('indexFile', 'MEMORY.md ');
	assert.equal(render().props.state.invalid, false);
	assert.equal(render().props.state.dirty, false);
	control('extractToolTrace').onClick();
	change('extractProvider', 'example');
	change('extractModel', 'demo');
	change('projectRootMarkers', '.root\n.git\n.root');
	for (const [key, value] of [['maxAutoMemoryBytes', '-1'], ['autoExtractTimeoutMs', '2147483648'],
		['recentMemoryCount', '0'], ['maxBytes', '1.2'], ['indexFile', '../other.md'], ['indexFile', 'AUX.md'],
		['indexFile', ' AUTO_MEMORY.md'], ['indexFile', ' .md'], ['indexFile', ' CON.md']]) {
		change(key, value);
		assert.ok(render().props.state.invalid);
		await render().props.onSave();
		change(key, String(base[key]));
	}
	assert.equal(calls.length, 0);
	assert.ok(!render().props.state.invalid);
	state.revision = 11;
	assert.ok(render().props.state.invalid, 'an external write fences the draft');
	await render().props.onSave();
	assert.equal(calls.length, 0);
	state.revision = 10;
	await render().props.onSave();
	assert.equal(calls[0].revision, 10);
	assert.deepEqual(Object.fromEntries(calls[0].ops.map(op => [op.path[0], op.value])), {
		extractToolTrace: true, extractProvider: 'example', extractModel: 'demo', projectRootMarkers: ['.root', '.git'],
	});
	nodes(render()).find(node => node.children.includes(t('reset'))).props.onClick();
	await render().props.onSave();
	assert.deepEqual(calls[1].ops, [{ op: 'unset', path: ['maxBytes'] }]);
	state.user = {};
	assert.equal(nodes(render()).find(node => node.children.includes(t('reset'))).props.disabled, true);
	change('recentMemoryCount', '8');
	for (const mutate of [async () => false, async () => { throw new Error('write failed'); }]) {
		view.props.form.mutate = mutate;
		await render().props.onSave();
		assert.equal(render().props.state.failed, true);
		assert.equal(control('recentMemoryCount').value, '8');
		assert.equal(render().props.state.dirty, true);
	}
	render().props.onDiscard();
	assert.equal(render().props.state.failed, false);
	assert.equal(render().props.state.dirty, false);
	state.writable = false;
	assert.ok(control('autoExtract').disabled);
	assert.ok(control('indexFile').disabled);
});

// Exercise component interactions without adding a browser runtime to the package.
// Each mounted component owns its hook slots. Render after settling queued requests.
async function mountedClient(context, fetch, primitives) {
	const timers = new Map();
	const target = { addEventListener() {}, removeEventListener() {} };
	let active;
	function slot(create) {
		const index = active.index++;
		return active.hooks[index] ??= create();
	}
	const { slots } = await browser({
		useState(initial) {
			const state = slot(() => ({ value: typeof initial === 'function' ? initial() : initial }));
			return [state.value, next => { state.value = typeof next === 'function' ? next(state.value) : next; }];
		},
		useRef: current => slot(() => ({ current })),
		useEffect(fn, deps) {
			const effect = slot(() => ({}));
			if (effect.deps && deps.every((value, i) => Object.is(value, effect.deps[i]))) return;
			effect.deps = deps;
			active.effects.push(() => { effect.dispose?.(); effect.dispose = fn(); });
		},
	}, {
		fetch, AbortController, document: target, window: target,
		setTimeout: (fn, ms) => { timers.set(fn, ms); return fn; },
		clearTimeout: fn => timers.delete(fn),
	}, primitives);
	return {
		mount(name) {
			const state = { hooks: [] };
			const root = slots.get(name)?.component({
				sessionId: 'demo', useSession: read => read({ running: false }), useProjection: () => 'repo', t: key => key,
			});
			context.after(() => { for (const hook of state.hooks) hook.dispose?.(); });
			return (view = root) => {
				active = Object.assign(state, { index: 0, effects: [] });
				const result = view.type(view.props);
				for (const effect of state.effects) effect();
				return result;
			};
		},
		get delays() { return [...timers.values()]; },
		async tick(delay) {
			const [fn] = [...timers].find(([, ms]) => ms === delay) ?? [];
			assert.ok(fn, 'missing timer ' + delay);
			timers.delete(fn);
			await fn();
		},
	};
}

const settle = () => new Promise(resolve => setImmediate(resolve));
const descendants = node => node?.children ? [node, ...node.children.flat().flatMap(descendants)] : [];
const findButton = (node, key) => descendants(node).find(child => child.type === 'button'
	&& (child.props?.['aria-label'] === key || child.children.includes(key)));

test('a refresh triggered by undo preserves both success feedback and conflict explanations', async context => {
	for (const ok of [true, false]) {
		let changed = false, reads = 0;
		const client = await mountedClient(context, async (url, options) => {
			if (options.method === 'POST') {
				assert.deepEqual(JSON.parse(options.body), { action: 'undo', id: 'first' });
				changed = true;
				return ok ? Response.json({ ok }) : Response.json({ error: 'stale' }, { status: 409 });
			}
			reads++;
			return Response.json({
				now: 21, scope: 1, updates: changed ? [] : [{ at: 20, turn: 4, changes: ['added'], keys: [] }],
				undo: changed ? undefined : { id: 'first', at: 20 },
			});
		});
		const dock = client.mount('conversation.input.dock');
		const banner = client.mount();
		assert.equal(dock(), null);
		await settle();
		const render = () => banner(dock().children.at(-1));
		assert.equal(render().children[0].type, 'span', 'no disclosure for an empty list');
		await findButton(render(), 'undo').props.onClick();
		await settle();
		const view = render();
		assert.equal(reads, 2);
		assert.equal(findButton(view, 'undo'), undefined);
		if (ok) {
			assert.ok(view.children[0].children.includes('undone'));
			assert.deepEqual(client.delays, [3500]);
			await client.tick(3500);
		} else {
			assert.ok(descendants(view).some(node => node.props?.code === 'stale'));
			assert.deepEqual(client.delays, []);
			findButton(view, 'dismiss').props.onClick();
		}
		assert.equal(dock(), null);
	}
});

test('panel retains the last page on transient failure, follows a clamped offset and clears unauthorized data', async context => {
	const pages = [];
	const client = await mountedClient(context, async url => {
		const offset = Number(new URL(url, 'http://localhost/').searchParams.get('offset'));
		pages.push(offset);
		if (pages.length === 2) return new Response(null, { status: 503 });
		if (pages.length === 7) return new Response(null, { status: 403 });
		const start = Math.min(5, offset);
		return Response.json({
			items: Array.from({ length: 5 }, (_, i) => ({ id: String(start + i) })),
			offset: start, totalCount: pages.length < 5 ? 11 : 10, defaultCount: 5, pending: pages.length === 1,
			counts: { saved: 0, automatic: 10 }, context: { files: [], omitted: [], truncated: [] }, issues: [],
		});
	});
	const panel = client.mount('conversation.session.panel.section');
	assert.equal(panel(), null);
	await settle();
	await client.tick(1000);
	const stale = descendants(panel());
	assert.ok(stale.some(node => node.props?.code === 'reconnecting'));
	assert.equal(stale.filter(node => node.props?.item).length, 5);
	await client.tick(750);
	assert.ok(!descendants(panel()).some(node => node.props?.code === 'reconnecting'));
	findButton(panel(), 'next').props.onClick();
	panel();
	await settle();
	findButton(panel(), 'next').props.onClick();
	panel();
	await settle();
	panel();
	await settle();
	assert.equal(findButton(panel(), 'next').props.disabled, true);
	assert.deepEqual(pages, [0, 0, 0, 5, 10, 5]);
	findButton(panel(), 'refresh').props.onClick();
	panel();
	await settle();
	assert.equal(panel(), null);
	assert.deepEqual(client.delays, []);
});

test('a panel recovers from an incomplete Host response and its row controls use only the snapshot ID', async context => {
	const item = { id: 'snapshot', key: 'test', text: 'Run the suite', hasDetail: true };
	let reads = 0, copied;
	const posts = [];
	const client = await mountedClient(context, async (url, options) => {
		if (options.method === 'POST') {
			const body = JSON.parse(options.body);
			posts.push(body);
			if (body.action === 'detail') return Response.json({ detail: 'Run pnpm test' });
			return Response.json({ ok: true });
		}
		if (!reads++) return Response.json({ items: [item] });
		return Response.json({
			items: [item], offset: 0, totalCount: 1, defaultCount: 5, counts: { saved: 0, automatic: 1 },
			context: { files: [], omitted: [], truncated: [] }, issues: [],
		});
	}, { useClipboardCopy: text => ({ onCopy: () => { copied = text; } }) });
	const panel = client.mount('conversation.session.panel.section');
	const row = client.mount();
	panel();
	await settle();
	assert.ok(findButton(panel(), 'retry'));
	await client.tick(750);
	const render = () => row(descendants(panel()).find(node => node.props?.item));
	descendants(render()).find(node => node.props?.['data-row-part'] === 'body').props.onClick();
	findButton(render(), 'copyItem').props.onClick();
	assert.equal(copied, item.text);
	await findButton(render(), 'more').props.onClick();
	assert.ok(descendants(render()).some(node => node.type === 'pre' && node.children[0] === 'Run pnpm test'));
	findButton(render(), 'remove').props.onClick();
	assert.equal(findButton(render(), 'cancel').props.autoFocus, true);
	findButton(render(), 'cancel').props.onClick();
	let focused = false;
	findButton(render(), 'remove').props.ref({ focus: () => { focused = true; } });
	assert.equal(focused, true);
	assert.deepEqual(posts, [{ action: 'detail', id: 'snapshot' }]);
	findButton(render(), 'remove').props.onClick();
	findButton(render(), 'confirm').props.onClick();
	await settle();
	assert.deepEqual(posts[1], { action: 'delete', id: 'snapshot' });
});
