/** Smoke-test the published browser entry against the DSH module and slot contracts. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import pkg from '../package.json' with { type: 'json' };

const clientFile = new URL('../' + pkg.exports['./client'], import.meta.url);

async function browser(react = {}, globals = {}, primitives = {}, services = {}, source) {
	assert.equal(pkg.dsh.client.platform, 'web');
	let entry, dictionaries;
	const slots = new Map();
	const loader = { load: value => { entry = value; } };
	runInNewContext(source ?? await readFile(clientFile, 'utf8'), { TextEncoder, AbortSignal, ...globals, window: { ...globals.window, __ModuleLoader__: loader } });
	assert.equal(entry.id, pkg.name);
	const plugin = entry.factory(id => {
		if (id === 'react') return { createElement: (type, props, ...children) => ({ type, props, children }), useId: () => 'test', ...react };
		assert.ok(pkg.dsh.client.inject.includes(id.replace(/\/client$/u, '')));
		return primitives;
	});
	assert.deepEqual([...plugin.inject], ['slots', 'locale', 'remote', 'remote.models']);
	assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-api-remotes'));
	let language = 'zh';
	plugin.apply({
		...services,
		effect: services.effect ?? (fn => fn()),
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
	assert.equal(dictionaries.zh.experience, '经验');
	assert.equal(dictionaries.en.experience, 'Experience');
	assert.equal(dictionaries.zh.feedback, undefined);
	const key = (sessionId, cwd) => Section({
		sessionId, useSession: select => select({ running: false }),
		useProjection: name => { assert.equal(name, 'workingDirectory'); return cwd; },
	}).props.key;
	assert.notEqual(key('session', 'one'), key('session', 'two'));
	assert.notEqual(key('first', 'one'), key('second', 'one'));
});

test('hot upgrades replace the legacy stylesheet but identical panels share one React resource', async () => {
	// React retains the first stylesheet for a given href even after unmount.
	const sheets = new Map([[pkg.name, 'legacy styles without a two-line preview']]);
	async function mount(source) {
		const { slots } = await browser({
			useRef: current => ({ current }), useState: initial => [initial], useEffect() {},
		}, {}, {}, {}, source);
		const view = slots.get('conversation.session.panel.section').component({
			sessionId: 'demo', useSession: read => read({ running: false }), useProjection: () => 'repo', t: key => key,
		});
		const sheet = view.type(view.props).children.find(node => node?.type === 'style');
		assert.equal(sheet.props.precedence, 'plugin');
		const { href } = sheet.props;
		assert.ok(href);
		if (!sheets.has(href)) sheets.set(href, sheet.children[0]);
		return sheets.get(href);
	}
	const source = await readFile(clientFile, 'utf8');
	const css = await mount(source);
	assert.match(css, /\.note-label\s*\{[^}]*-webkit-line-clamp:\s*2\b/u);
	assert.match(css, /\.note\[data-expanded\] \.note-label\s*\{[^}]*display:\s*block/u);
	assert.equal(await mount(source), css);
	assert.equal(sheets.size, 2);
	// A same-length CSS change must also acquire a new resource.
	assert.match(await mount(source.replace('-webkit-line-clamp:2', '-webkit-line-clamp:3')), /-webkit-line-clamp:3/u);
	assert.equal(sheets.size, 3);
});

test('a non-blocking status and a separate completed-turn footer work with the panel closed', async () => {
	const effects = [];
	const listeners = new Map();
	let latest;
	const ref = { current: {} };
	const data = { enabled: true, pending: false, updates: [{ turn: 4, changes: ['updated', 'added'], at: Date.now() }] };
	const { slots, dictionaries } = await browser({
		useEffect: effect => effects.push(effect),
		useState: () => [latest, value => { latest = typeof value === 'function' ? value(latest) : value; }],
		useRef: initial => typeof initial === 'boolean' ? {current:initial} : ref,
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
	assert.match(JSON.stringify(view), /项目记忆已更新.*新增记忆/u);
	assert.match(JSON.stringify(footer(4)), /项目记忆已更新/u);
	assert.equal(footer(3), null);
	assert.equal(footer(4, 'aborted'), null);
	data.updates.push({ turn: 5, changes: ['added'], at: ref.current.at + 1 });
	await listeners.get('visibilitychange')();
	assert.equal(footer(5), null);
	assert.match(JSON.stringify(dock.type(dock.props)), /新增记忆已生效/u);
	for (const cleanup of cleanups) cleanup?.();
	assert.equal(listeners.size, 0);
	assert.equal(footer(4), null);
});

test('switching subdirectories refreshes status without replaying a dismissed update or clearing the footer', async () => {
	const effects = [];
	const seen = { current: {} };
	let latest, cwd = 'repo/a', calls = 0, effectIndex;
	const data = { now: 1600, scope: 1, updates: [{ turn: 1, at: 1500, changes: ['updated'] }] };
	const { slots } = await browser({
		useEffect(effect, deps) {
			const i = effectIndex++;
			const previous = effects[i];
			if (previous && deps.every((value, j) => value === previous.deps[j])) return;
			previous?.cleanup?.();
			effects[i] = { cleanup: effect(), deps };
		},
		useState: () => [latest, value => { latest = typeof value === 'function' ? value(latest) : value; }],
		useRef: initial => typeof initial === 'boolean' ? {current:initial} : seen,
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
		assert.equal(dock.props.key, JSON.stringify(['s',cwd]));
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
	data.updates[0] = { turn: 2, at: 1500, changes: ['removed'] };
	await render();
	assert.equal(footer(), null);
	assert.equal(latest.changes[0], 'removed');
	data.updates = [];
	cwd = 'empty';
	await render();
	assert.equal(latest, null);
	assert.equal(footer(), null);
	for (const effect of effects) effect.cleanup?.();
});

// DSH owns the transport. Drive generations, failure and disposal explicitly,
// independently of the UI clock and of short Fetch responses.
function remoteStream(mount) {
	const opened = [], mounted = [];
	let current, generation, controller, accepted = 0;
	const value = { hostInstance: 'host', memory: 0, dream: 0 };
	const api = {
		async $mount(contribution) { mounted.push(contribution); await mount?.(); },
		$stream(options) {
			let pending = Promise.withResolvers();
			const stream = {
				options,
				[Symbol.asyncIterator]() { return this; },
				next: () => pending.promise,
				send(frame) {
					pending.resolve({ value: frame, done: false });
					pending = Promise.withResolvers();
				},
				fail: error => pending.reject(error),
				async dispose() {
					if (current === stream) { controller.abort(); current = undefined; }
					pending.resolve({ done: true });
				},
			};
			current = stream;
			opened.push(stream);
			generation = 1;
			controller = new AbortController();
			options.open(controller.signal);
			return stream;
		},
	};
	return {
		api, opened, mounted,
		get active() { return !!current; },
		get accepted() { return accepted; },
		get: key => key === 'remote:projectMemoryNotifications' ? {
			follow(signal) { assert.equal(signal, controller.signal); },
		} : undefined,
		async frame(changes = {}, signal = controller.signal) {
			current.send({ generation, signal, value: { ...value, ...changes }, accept() { accepted++; } });
			await settle();
		},
		async change(channel = 'memory') {
			value[channel]++;
			await this.frame();
		},
		disconnect() {
			const previous = controller.signal;
			current.options.carrierFailed(Error('offline'));
			controller.abort();
			controller = new AbortController();
			generation++;
			current.options.open(controller.signal);
			return previous;
		},
		async fail(code = 'gateway/definition-unavailable') {
			current.fail(Object.assign(Error(code), { code }));
			await settle();
		},
	};
}

async function statusDock(responses) {
	const wire = remoteStream();
	const effects = [];
	const timers = new Map();
	const seen = { current: {} };
	let latest, calls = 0;
	const { slots, dictionaries } = await browser({
		useEffect: effect => effects.push(effect),
		useState: () => [latest, value => { latest = typeof value === 'function' ? value(latest) : value; }],
		useRef: initial => typeof initial === 'boolean' ? {current:initial} : seen,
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
	}, {}, { remote: { ...wire.api, $on() {} }, get: wire.get, on() {} });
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
		wire,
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

test('a turn receives changes through network and HTTP errors, using the Host clock for freshness', async () => {
	const dock = await statusDock([
		{ enabled: true, pending: true, now: 90000, updates: [] },
		new Response(null, { status: 503 }),
		new Error('offline'),
		{ enabled: true, pending: true, now: 100000, updates: [{ at: 30000, turn: 1, changes: ['review'] }] },
		{ enabled: true, pending: false, now: 110000, updates: [
			{ at: 30000, turn: 1, changes: ['review'] },
			{ at: 109000, turn: 2, changes: ['added', 'unsupported', 'constructor'] },
		] },
	]);
	assert.deepEqual(dock.timers, []);
	await dock.wire.change();
	for (const ms of [1200, 2400]) {
		assert.deepEqual(dock.timers, [ms]);
		assert.ok(!dock.render());
		await dock.tick();
	}
	assert.deepEqual(dock.timers, []);
	await dock.wire.change();
	assert.deepEqual(dock.timers, []);
	assert.equal(dock.calls, 5);
	const view = JSON.stringify(dock.render());
	assert.match(view, /New memories saved/u);
	assert.doesNotMatch(view, /obsolete|undefined|unsupported|constructor/u);
	dock.dispose();
});

test('the first status request after completion can recover, backing off through failures and stopping on authorization errors', async () => {
	const dock = await statusDock(Array.from({ length: 6 }, () => new Error('offline')));
	for (const ms of [1200, 2400, 4800, 9600, 19200]) {
		assert.deepEqual(dock.timers, [ms]);
		await dock.tick();
	}
	assert.equal(dock.calls, 6);
	assert.deepEqual(dock.timers, []);
	dock.dispose();
	for (const status of [400, 401, 403, 404]) {
		const rejected = await statusDock([new Response(null, { status })]);
		assert.deepEqual(rejected.timers, []);
		rejected.dispose();
	}
});

test('the folder POST is cancelled on unmount and a late response cannot update the new project', async () => {
	const effects = [];
	const folderStates = [];
	const values = [{ offset: 0, type: '', q: '' }, {}, {
		items: [], defaultCount: 5, total: 0, offset: 0, types: {}, reviews:[], issues: [], context: { total:0,files: [],truncated:[] },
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

const base = {
	autoDream: true, dreamProvider: '', dreamModel: '',
	autoExtract: true, extractProvider: '', extractModel: '', autoExtractTimeoutMs: 20000,
	maxExtractUserBytes: 4096, maxExtractAnswerBytes: 4096,
	maxBytes: 16384, recentMemoryLimit: 10, recentMemoryCount: 5,
	indexFile: 'MEMORY.md',
};

test('localized settings support a preload switch, staged edits and a direct reset', async context => {
	const languages = await Promise.all(['en', 'zh'].map(async lang =>
		JSON.parse(await readFile(new URL('../locale/' + lang + '.json', import.meta.url), 'utf8'))));
	for (const { config } of languages) {
		assert.deepEqual(Object.keys(config).sort(), Object.keys(base).sort());
		for (const key of Object.keys(base)) assert.ok(config[key]?.length > 5);
	}
	const client = await mountedClient(context);
	const { slots, dictionaries } = client;
	const { options, component } = slots.get('plugins.row.config');
	assert.equal(options.key, pkg.name + '#project-memory');
	const t = (key, vars) => dictionaries.zh[key].replace(/\{(\w+)\}/gu, (_, name) => vars[name]);
	assert.equal(component({ view: 'summary', t }), t('configSummary'));
	const calls = [];
	const state = { status: 'ready', value: { ...base, maxBytes: 8192 }, base, user: { maxBytes: 8192 }, writable: true, revision: 10 };
	const view = component({ view: 'page', t, form: {
		state, mutate: async (ops, revision) => { calls.push(JSON.parse(JSON.stringify({ ops, revision }))); return true; },
	} });
	const mount = client.mount();
	const render = () => mount(view).children.at(-1).children[0];
	function nodes(node) {
		return node?.children ? [node, ...node.children.flat().flatMap(nodes)] : [];
	}
	function control(key) {
		return nodes(render()).find(node => node.props?.['aria-label'] === t(key)).props;
	}
	const change = (key, value) => control(key).onChange({ target: { value } });
	assert.equal(nodes(render()).find(node => node.children.includes(t('reset'))).props.disabled, true,
		'an old positive maxBytes value is already the default preload behavior');
	for (const name of Object.keys(base).filter(key => !['extractProvider', 'extractModel', 'dreamProvider', 'dreamModel', 'maxBytes'].includes(key))) assert.ok(control(name));
	assert.ok(!nodes(render()).some(node => node.type === 'select'));
	assert.equal(control('autoExtract')['aria-describedby'], 'test-autoExtract');
	for (const key of ['maxExtractUserBytes', 'maxExtractAnswerBytes']) {
		assert.equal(control(key).value, 4096);
		assert.equal(control(key)['aria-describedby'], 'test-' + key + ' test-limits');
	}
	for (const dict of [dictionaries.zh, dictionaries.en]) {
		assert.equal(dict.extractToolTrace, undefined);
		assert.equal(dict.traceHelp, undefined);
	}
	assert.match(dictionaries.en.limitHelp, /4 KiB.*token usage and latency/u);
	assert.equal(dictionaries.zh.projectRootMarkers, undefined);
	assert.ok(!nodes(render()).some(node => node.type === 'textarea'));
	assert.match(t('workspaceHelp'), /每个 DSH 工作区.*独立的记忆库.*调整目录后.*原来的记忆库/u);
	assert.match(dictionaries.en.workspaceHelp, /Each DSH workspace.*changing its directories keeps the same library/u);
	assert.equal(render().props.state.dirty, false);
	const hasText = value => nodes(render()).some(node => node.children.includes(value));
	assert.ok(hasText('普通模型最多等待 20 秒，推理模型最多等待 40 秒。'));
	assert.ok(hasText(t('limitHelp')));
	assert.match(t('limitHelp'), /4 KiB.*Token 消耗和处理延迟/u);
	assert.ok(hasText('超限时跳过本轮自动提取。'));
	assert.ok(hasText('超限时省略整条回答。'));
	change('autoExtractTimeoutMs', '2147483647');
	assert.ok(hasText('普通模型最多等待 2147483.647 秒，推理模型最多等待 2147483.647 秒。'));
	change('autoExtractTimeoutMs', '20000');
	control('autoLoad').onClick();
	change('maxExtractUserBytes', '0');
	assert.ok(hasText(t('positiveBytes')));
	assert.ok(nodes(render()).some(node => node.props?.code === 'loading-will-stop'));
	change('maxExtractUserBytes', '9007199254740992');
	assert.ok(hasText(t('bytesTooLarge')));
	control('autoLoad').onClick();
	change('maxExtractUserBytes','4096');
	assert.equal(t('recentMemoryCount'), '每页显示记忆数');
	assert.equal(control('recentMemoryLimit').value, 10);
	assert.ok(hasText(t('fileLimit')));
	assert.equal(dictionaries.zh.maxSourceBytes, undefined);
	assert.equal(dictionaries.zh.maxAutoMemoryBytes, undefined);
	assert.ok(!nodes(render()).some(node => node.props?.['aria-label'] === 'maxAutoMemoryBytes'));
	change('indexFile', 'MEMORY.md ');
	assert.equal(render().props.state.invalid, false);
	assert.equal(render().props.state.dirty, false);
	control('separateModel').onClick();
	assert.ok(render().props.state.invalid);
	await settle();
	change('extractProvider', 'example');
	change('extractModel', 'demo');
	for (const [key, value] of [['recentMemoryLimit', '-1'], ['recentMemoryLimit', '0'], ['recentMemoryLimit', '9007199254740992'], ['autoExtractTimeoutMs', '2147483648'],
		['recentMemoryCount', '0'], ['recentMemoryLimit', '1.2'], ['indexFile', '../other.md'], ['indexFile', 'AUX.md'],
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
		extractProvider: 'example', extractModel: 'demo',
	});
	state.value = { ...state.value, recentMemoryLimit: 8 };
	state.user.recentMemoryLimit = 8;
	state.revision++;
	const resetButton = nodes(render()).find(node => node.children.includes(t('reset')));
	assert.equal(resetButton.props['aria-describedby'], 'test-reset');
	assert.ok(hasText(t('resetHelp')));
	await resetButton.props.onClick();
	assert.equal(hasText(t('restored')), false, 'the Host has not delivered its updated snapshot yet');
	assert.deepEqual(calls[1].ops, [{ op: 'unset', path: ['recentMemoryLimit'] }]);
	state.value = base;
	state.user = {};
	state.revision++;
	assert.ok(hasText(t('restored')));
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
async function mountedClient(context, fetch, primitives, catalog = async () => ({
	ok: true, value: { groups: [{ id: 'example', models: [{ id: 'demo' }] }] },
}), extras = {}) {
	const wire = remoteStream(extras.mount);
	const disposers = [];
	const dispose = () => { for (const fn of disposers.splice(0)) fn(); };
	context.after(dispose);
	const timers = new Map();
	const subscriptions = new Map();
	const on = (name, fn) => { subscriptions.set(name, fn); return () => subscriptions.delete(name); };
	const listeners = new Map();
	const target = {
		addEventListener(name,fn){if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(fn);},
		removeEventListener(name,fn){listeners.get(name)?.delete(fn);},
	};
	const navigator = {onLine:extras.online??true};
	let active;
	function slot(create) {
		const index = active.index++;
		return active.hooks[index] ??= create();
	}
	const { slots, dictionaries } = await browser({
		useSyncExternalStore(subscribe, get) {
			const effect = slot(() => ({}));
			if (!effect.dispose) active.effects.push(() => { effect.dispose = subscribe(() => {}); });
			return get();
		},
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
		fetch, AbortController, TextDecoder, document: target, window: target, localStorage:extras.storage,navigator,
		setTimeout: (fn, ms) => { timers.set(fn, ms); return fn; },
		clearTimeout: fn => timers.delete(fn),
		setInterval: (fn, ms) => { timers.set(fn, ms); return fn; },
		clearInterval: fn => timers.delete(fn),
	}, primitives, {
		remote: {
			...(extras.noStream ? {} : wire.api),
			models: { catalog }, $on: on,
			// Cordis rejects direct access to namespaces outside the client's inject list.
			get pluginManager() { throw Error('cannot get property "remote.pluginManager" without inject'); },
		},
		effect(fn) { const off = fn(); if (typeof off === 'function') disposers.push(off); },
		on, get: key => wire.get(key) ?? extras.get?.(key),
	});
	return {
		slots, dictionaries, subscriptions, navigator, document: target, wire, dispose,
		async emit(name){for(const fn of listeners.get(name)??[])fn();await settle();},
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

const directory = {
	ok: true, value: {
		routableProviders: ['one', 'two'],
		groups: [
			{ id: 'one', name: 'Provider', models: [{ id: 'shared' }, { id: 'only-one' }] },
			{ id: 'two', name: 'Provider', models: [{ id: 'shared' }, { id: 'two/model' }] },
			{ id: 'unlisted', models: [{ id: 'draft' }] },
		],
		failures: [], discovered: [{ id: 'probe' }], default: { provider: 'one', model: 'shared' },
	},
};

async function settingsClient(context, initial = {}, inherited = base) {
	let source = directory, reads = 0;
	const client = await mountedClient(context, undefined, undefined, async () => {
		reads++;
		if (source instanceof Error) throw source;
		return source;
	});
	const { component } = client.slots.get('plugins.row.config');
	const mutations = [];
	const state = { status: 'ready', value: { ...inherited, ...initial }, base: inherited, user: initial, revision: 15, writable: true };
	const form = {
		state,
		async mutate(ops, revision) {
			assert.equal(revision, state.revision);
			mutations.push(ops);
			state.user = { ...state.user };
			for (const { path: [key], op, value } of ops) {
				if (op === 'unset') delete state.user[key];
				else state.user[key] = value;
			}
			state.value = { ...state.base, ...state.user };
			state.revision++;
			return true;
		},
	};
	const view = component({ view: 'page', t: key => key, form });
	const mount = client.mount();
	const render = () => mount(view).children.at(-1).children[0];
	const field = key => descendants(render()).find(node => node.props?.['aria-label'] === key);
	const choose = (key, value) => field(key).props.onChange({ target: { value } });
	const button = key => findButton(render(), key)?.props.onClick();
	render();
	await settle();
	return {
		render, button, field, choose, state, mutations, form, subscriptions: client.subscriptions,
		tree: () => mount(view),
		tab: key => findButton(mount(view), key)?.props.onClick(),
		warning: code => descendants(render()).some(child => child.props?.code === code),
		save: () => render().props.onSave(),
		get reads() { return reads; }, set source(value) { source = value; },
	};
}

test('extraction limits can be saved and reset independently of an obsolete profile option', async context => {
	const legacy = { extractToolTrace: true };
	const ui = await settingsClient(context, legacy);
	assert.equal(ui.field('extractToolTrace'), undefined);
	assert.equal(ui.render().props.state.dirty, false);
	assert.equal(findButton(ui.render(), 'reset').props.disabled, true);
	for (const name of ['maxExtractUserBytes', 'maxExtractAnswerBytes']) {
		for (const invalid of ['0', '-1', '0.5', '', '9007199254740992']) {
			ui.choose(name, invalid);
			assert.equal(ui.field(name).props['aria-invalid'], true);
			await ui.save();
			assert.equal(ui.mutations.length, 0);
		}
		ui.choose(name, name === 'maxExtractUserBytes' ? '8192' : '1024');
	}
	await ui.save();
	assert.deepEqual(ui.state.user, { ...legacy, maxExtractUserBytes: 8192, maxExtractAnswerBytes: 1024 });
	ui.choose('maxExtractAnswerBytes', '1');
	await ui.save();
	assert.deepEqual(ui.state.user, { ...legacy, maxExtractUserBytes: 8192, maxExtractAnswerBytes: 1 });
	await ui.button('reset');
	assert.deepEqual(ui.state.user, legacy);
	assert.equal(ui.field('maxExtractUserBytes').props.value, 4096);
	assert.equal(ui.field('maxExtractAnswerBytes').props.value, 4096);
});

test('the dedicated model picker is lazy, catalog-only, and clears equal model IDs on a provider switch', async context => {
	const ui = await settingsClient(context);
	const options = key => descendants(ui.field(key)).filter(n => n.type === 'option').map(n => n.props.value);
	assert.equal(ui.reads, 0);
	assert.equal(ui.field('extractProvider'), undefined);
	ui.button('separateModel');
	assert.equal(ui.field('extractModel').type, 'select');
	assert.equal(ui.field('extractProvider').type, 'select');
	assert.equal(ui.render().props.state.invalid, true);
	await settle();
	assert.equal(ui.reads, 1);
	assert.deepEqual(options('extractProvider'), ['', 'one', 'two']);
	assert.equal(ui.field('extractProvider').props.value, '');
	assert.equal(ui.field('extractModel').props.disabled, true);
	ui.choose('extractProvider', 'one');
	assert.deepEqual(options('extractModel'), ['', 'shared', 'only-one']);
	ui.choose('extractModel', 'probe');
	assert.equal(ui.field('extractModel').props.value, '');
	ui.choose('extractModel', 'shared');
	assert.equal(ui.render().props.state.invalid, false);
	ui.choose('extractProvider', 'two');
	assert.deepEqual(options('extractModel'), ['', 'shared', 'two/model']);
	assert.equal(ui.field('extractModel').props.value, '');
	assert.ok(ui.render().props.state.invalid);
	await ui.save();
	assert.equal(ui.mutations.length, 0);
	ui.choose('extractModel', 'shared');
	await ui.save();
	assert.deepEqual(ui.state.user, { extractProvider: 'two', extractModel: 'shared' });
	assert.equal(ui.reads, 2, 'revalidates the pair before persisting');
	const reopened = await settingsClient(context, ui.state.user);
	assert.equal(reopened.field('extractModel').props.value, 'shared');
	assert.equal(reopened.field('extractProvider').props.value, 'two');
	reopened.button('separateModel');
	assert.equal(reopened.field('extractModel'), undefined);
	assert.equal(reopened.subscriptions.size, 0);
	await reopened.save();
	assert.equal(reopened.state.value.extractProvider, '');
	assert.equal(reopened.state.value.extractModel, '');
	assert.equal(reopened.state.value.autoExtract, true);
});

test('partial, removed and inherited model pairs remain visible until explicitly repaired or discarded', async context => {
	for (const initial of [{ extractProvider: 'one' }, { extractModel: 'only-one' }]) {
		const ui = await settingsClient(context, initial);
		assert.equal(ui.field('separateModel').props['aria-checked'], true);
		assert.ok(ui.warning('route-incomplete'));
		assert.ok(ui.render().props.state.invalid);
		assert.equal(ui.field('extractProvider').props['aria-invalid'], !initial.extractProvider);
		assert.equal(ui.field('extractModel').props['aria-invalid'], !initial.extractModel);
		if (initial.extractModel) {
			const option = descendants(ui.field('extractModel')).find(n => n.type === 'option' && n.props.value === initial.extractModel);
			assert.equal(option.children[0], initial.extractModel);
		}
		if (!initial.extractProvider) ui.choose('extractProvider', 'two');
		assert.equal(ui.field('extractModel').props.value, '');
		ui.choose('extractModel', 'shared');
		await ui.save();
		assert.equal(ui.state.value.extractModel, 'shared');
		assert.equal(ui.state.value.extractProvider, initial.extractProvider ?? 'two');
		assert.ok(!ui.warning('route-incomplete'));
	}
	const gone = await settingsClient(context, { extractProvider: 'deleted' });
	assert.ok(gone.warning('incompleteRemoved'));
	assert.equal(descendants(gone.render()).filter(node => node.props?.code).length, 1);
	assert.equal(gone.field('extractModel').props['aria-invalid'], false, 'only highlight an actionable field');
	assert.ok(findButton(gone.render(), 'retry'));
	assert.equal(gone.field('extractProvider').props['aria-invalid'], true);
	const ui = await settingsClient(context, { extractProvider: 'one', extractModel: 'missing' },
		{ ...base, extractProvider: 'two', extractModel: 'two/model' });
	assert.ok(ui.warning('routeRemoved'));
	assert.equal(ui.field('extractModel').props.value, 'missing');
	await ui.button('reset');
	assert.deepEqual(ui.state.user, { extractProvider: '', extractModel: '' });
	assert.equal(ui.field('extractModel'), undefined);
	assert.equal(ui.field('separateModel').props['aria-checked'], false);
	assert.equal(ui.render().props.state.invalid, false);
	assert.equal(findButton(ui.render(), 'reset').props.disabled, true);
});

test('one click restores all shipped defaults even with a custom parent, a broken route and invalid drafts', async context => {
	const inherited = {
		autoExtract: false, extractProvider: 'removed', extractModel: 'missing',
		autoDream: false, dreamProvider: 'removed', dreamModel: 'missing',
		maxExtractUserBytes: 8192, maxExtractAnswerBytes: 128, autoExtractTimeoutMs: 1,
		maxBytes: 0, recentMemoryLimit: 21, recentMemoryCount: 9,
		indexFile: 'OLD.md',
	};
	const patch = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8');
	const lines = new Set(patch.split(/\r?\n/u));
	for (const [name, value] of Object.entries(base)) {
		const expected = ' ' + (value === '' ? "''" : String(value));
		assert.ok(lines.has('        ' + name + ':' + expected), name);
	}
	const legacy = { extractToolTrace: true, projectRootMarkers: ['.custom'], maxSourceBytes: 262144, maxAutoMemoryBytes: 8 };
	const ui = await settingsClient(context, { recentMemoryCount: 3, ...legacy }, inherited);
	ui.source = new Error('offline');
	ui.subscriptions.get('connection/reset')();
	await settle();
	const reads = ui.reads;
	ui.choose('maxExtractAnswerBytes', 'not valid');
	ui.choose('indexFile', 'not-md');
	assert.equal(ui.render().props.state.invalid, true);
	assert.equal(findButton(ui.render(), 'reset').props.disabled, false);
	await ui.button('reset');
	assert.equal(ui.reads, reads, 'the default model follows the session without checking the failed catalog');
	assert.equal(ui.mutations.length, 1);
	assert.equal(ui.mutations[0].length, Object.keys(base).length);
	assert.deepEqual(JSON.parse(JSON.stringify(ui.state.user)), { ...base, ...legacy });
	assert.equal(ui.state.base, inherited);
	assert.equal(ui.render().props.state.invalid, false);
	assert.equal(ui.render().props.state.dirty, false);
	assert.equal(ui.field('separateModel').props['aria-checked'], false);
	assert.equal(ui.field('autoExtract').props['aria-checked'], true);
	assert.equal(ui.field('autoDream').props['aria-checked'], true);
	assert.equal(ui.field('dreamSeparate').props['aria-checked'], false);
	assert.equal(ui.field('autoLoad').props['aria-checked'], true);
	assert.equal(findButton(ui.render(), 'discard'), undefined);
	assert.equal(findButton(ui.render(), 'reset').props.disabled, true);
	await ui.save();
	assert.equal(ui.mutations.length, 1);
});

test('already effective defaults need no write even with explicit values and invalid drafts', async context => {
	const ui = await settingsClient(context, { ...base });
	assert.equal(findButton(ui.render(), 'reset').props.disabled, true);
	await ui.button('reset');
	ui.choose('maxExtractUserBytes', '0');
	ui.button('separateModel');
	assert.equal(ui.render().props.state.invalid, true);
	await ui.button('reset');
	assert.equal(ui.field('maxExtractUserBytes').props.value, 4096);
	assert.equal(ui.field('separateModel').props['aria-checked'], false);
	assert.equal(ui.render().props.state.dirty, false);
	assert.equal(findButton(ui.render(), 'reset').props.disabled, true);
	assert.equal(ui.mutations.length, 0);
});

test('a reset is revision-fenced, never writes twice and preserves edits on rejection or failure', async context => {
	const ui = await settingsClient(context, { maxExtractAnswerBytes: 1024, recentMemoryCount: 9 });
	ui.choose('maxExtractUserBytes', '8192');
	const gate = Promise.withResolvers();
	let calls = 0, sent;
	ui.form.mutate = async (ops, revision) => {
		calls++;
		sent = JSON.parse(JSON.stringify({ ops, revision }));
		return gate.promise;
	};
	const click = findButton(ui.render(), 'reset').props.onClick;
	const first = click();
	await click();
	assert.equal(calls, 1);
	assert.equal(sent.revision, 15);
	assert.deepEqual(sent.ops, [
		{ op: 'unset', path: ['maxExtractAnswerBytes'] }, { op: 'unset', path: ['recentMemoryCount'] },
	]);
	assert.ok(ui.render().props.state.saving);
	assert.ok(findButton(ui.render(), 'resetting').props.disabled);
	assert.equal(ui.field('autoExtract').props.disabled, true);
	gate.resolve(false);
	await first;
	assert.equal(ui.field('maxExtractUserBytes').props.value, '8192');
	assert.ok(descendants(ui.render()).some(node => node.props?.role === 'alert' && node.children.includes('resetFailed')));
	ui.form.mutate = async () => { calls++; throw new Error('unavailable'); };
	await ui.button('reset');
	assert.equal(calls, 2);
	assert.equal(ui.field('maxExtractUserBytes').props.value, '8192');
	assert.equal(ui.render().props.state.saving, false);
	ui.state.writable = false;
	assert.ok(findButton(ui.render(), 'reset').props.disabled);
	await ui.button('reset');
	ui.state.writable = true;
	ui.state.revision++;
	assert.ok(ui.warning('configStale'));
	assert.ok(findButton(ui.render(), 'reset').props.disabled);
	await ui.button('reset');
	assert.equal(calls, 2);
});

test('a reset refusal without a draft stops offering retry when another window restores defaults or locks the page', async context => {
	for (const readOnly of [false, true]) {
		const ui = await settingsClient(context, { maxExtractAnswerBytes: 1024 });
		const failed = () => descendants(ui.render()).some(node => node.children.includes('resetFailed'));
		const gate = Promise.withResolvers();
		ui.form.mutate = () => gate.promise;
		const pending = ui.button('reset');
		if (readOnly) {
			gate.resolve(false);
			await pending;
			assert.ok(failed());
			ui.state.writable = false;
		} else {
			ui.state.user = {};
			ui.state.value = base;
			ui.state.revision++;
			gate.reject(new Error('revision changed'));
			await pending;
		}
		assert.equal(failed(), false);
		assert.equal(findButton(ui.render(), 'reset').props.disabled, true);
		ui.state.writable = true;
		ui.state.value = { ...base, maxExtractAnswerBytes: 8192 };
		ui.state.revision++;
		assert.equal(findButton(ui.render(), 'reset').props.disabled, false);
		assert.equal(failed(), false);
	}
});

test('reset success is only shown for accepted defaults and never resurfaces after external edits', async context => {
	const ui = await settingsClient(context, { autoExtract: false });
	const restored = () => descendants(ui.render()).some(node => node.children.includes('restored'));
	await ui.button('reset');
	assert.ok(restored());
	ui.state.value = { ...base, autoExtract: false };
	ui.state.user = { autoExtract: false };
	ui.state.revision++;
	assert.equal(restored(), false);
	assert.equal(findButton(ui.render(), 'reset').props.disabled, false);
	ui.state.value = base;
	ui.state.user = {};
	ui.state.revision++;
	assert.equal(restored(), false);
	assert.equal(findButton(ui.render(), 'reset').props.disabled, true);
});

test('only a new route or re-enabling extraction needs a catalog check to save unrelated settings', async context => {
	for (const initial of [{ extractProvider: 'one', extractModel: 'only-one' }, { extractModel: 'only-one' }]) {
		const ui = await settingsClient(context, initial);
		ui.source = new Error('offline');
		ui.subscriptions.get('connection/reset')();
		await settle();
		assert.ok(ui.warning('catalog-failed'));
		ui.button('autoExtract');
		ui.choose('recentMemoryLimit', '28');
		assert.equal(ui.render().props.state.invalid, false);
		await ui.save();
		assert.equal(ui.reads, 2);
		assert.deepEqual(ui.state.user, { ...initial, autoExtract: false, recentMemoryLimit: 28 });
		ui.button('autoExtract');
		await ui.save();
		assert.equal(ui.mutations.length, 1);
		assert.equal(ui.state.value.autoExtract, false);
	}
	const fresh = await settingsClient(context);
	fresh.button('separateModel');
	fresh.choose('recentMemoryLimit', '28');
	await fresh.save();
	assert.equal(fresh.mutations.length, 0, 'cannot enable a new empty pair alongside unrelated edits');
});

test('a save follows the most recent catalog refresh without clearing selections or using a stale result', async context => {
	for (const removed of [false, true]) {
		const ui = await settingsClient(context, { extractProvider: 'one', extractModel: 'only-one' });
		ui.choose('extractModel', 'shared');
		const slow = Promise.withResolvers();
		ui.source = slow.promise;
		const saving = ui.save();
		assert.ok(ui.render().props.state.saving);
		assert.equal(descendants(ui.field('extractProvider')).filter(n => n.type === 'option').length, 3);
		assert.equal(ui.field('extractModel').props.value, 'shared');
		ui.source = removed ? { ok: true, value: { groups: [directory.value.groups[1]] } } : directory;
		ui.subscriptions.get('settings/document-updated')();
		await settle();
		assert.equal(ui.render().props.state.saving, false);
		assert.equal(ui.mutations.length, removed ? 0 : 1);
		assert.equal(ui.state.user.extractModel, removed ? 'only-one' : 'shared');
		slow.resolve(removed ? directory : { ok: false });
		await saving;
		await settle();
		assert.equal(ui.warning('routeRemoved'), removed);
		assert.equal(ui.field('extractModel').props.value, 'shared');
		assert.equal(ui.mutations.length, removed ? 0 : 1);
	}
});

test('reversing the independent-model switch leaves no empty draft or stale revision', async context => {
	for (const initial of [{}, { extractProvider: 'one', extractModel: 'shared' }]) {
		const ui = await settingsClient(context, initial);
		ui.button('separateModel');
		ui.render();
		await settle();
		if (!initial.extractProvider) ui.choose('extractProvider', 'one');
		ui.button('separateModel');
		assert.equal(ui.render().props.state.dirty, false);
		assert.equal(findButton(ui.render(), 'discard'), undefined);
		ui.state.revision++;
		assert.equal(ui.warning('configStale'), false);
	}
});

test('duplicate and malformed catalog entries do not introduce ambiguous choices', async context => {
	const ui = await settingsClient(context);
	ui.source = { ok: true, value: { groups: [
		null, { id: 'missing' }, { id: 'one', models: [null, { id: 'shared' }, { id: 'shared' }] },
		{ id: 'one', models: [{ id: 'other' }] }, { id: 'invalid', models: [{}] },
	] } };
	ui.button('separateModel');
	ui.render();
	await settle();
	const choices = key => descendants(ui.field(key)).filter(n => n.type === 'option').map(n => n.props.value);
	assert.deepEqual(choices('extractProvider'), ['', 'one']);
	ui.choose('extractProvider', 'one');
	assert.deepEqual(choices('extractModel'), ['', 'shared']);
});

test('catalog errors, invalidations and late responses preserve drafts and cannot switch or save a removed route', async context => {
	const ui = await settingsClient(context, { extractProvider: 'one', extractModel: 'only-one' });
	ui.choose('extractModel', 'shared');
	ui.source = new Error('sensitive gateway details');
	await ui.save();
	assert.ok(ui.warning('catalog-failed'));
	assert.equal(ui.field('extractModel').props.value, 'shared');
	assert.equal(ui.state.user.extractModel, 'only-one');
	assert.equal(ui.render().props.state.invalid, true);
	assert.doesNotMatch(JSON.stringify(ui.render()), /sensitive/u);
	ui.source = { ok: true, value: { groups: [], failures: [] } };
	await ui.button('retry');
	assert.ok(ui.warning('catalogEmpty'));
	ui.source = { ok: true, value: { ...directory.value, failures: [{ id: 'one', message: 'sensitive' }] } };
	await ui.button('retry');
	assert.ok(ui.warning('catalogPartial'));
	assert.equal(ui.field('extractProvider').props.value, 'one');
	assert.ok(ui.render().props.state.invalid);
	const late = Promise.withResolvers();
	ui.source = late.promise;
	ui.subscriptions.get('llm/adapters-updated')();
	ui.source = directory;
	ui.subscriptions.get('connection/reset')();
	await settle();
	late.resolve({ ok: false, error: { message: 'late' } });
	await settle();
	assert.equal(ui.render().props.state.invalid, false);
	ui.source = { ok: true, value: { groups: [directory.value.groups[1]] } };
	await ui.save();
	assert.equal(ui.mutations.length, 0);
	assert.ok(ui.warning('routeRemoved'));
	ui.source = { ok: false, error: { message: 'not available' } };
	await ui.button('retry');
	assert.ok(ui.warning('catalog-failed'));
	ui.button('separateModel');
	await ui.save();
	assert.deepEqual(ui.state.user, { extractProvider: '', extractModel: '' });
});

test('a provider-only model update refreshes an open picker without switching the saved selection', async context => {
	const ui = await settingsClient(context, { extractProvider: 'one', extractModel: 'only-one' });
	const refresh = ui.subscriptions.get('llm/models-updated');
	ui.source = { ok: true, value: { groups: [{ id: 'one', models: [{ id: 'other' }] }] } };
	refresh('one');
	await settle();
	assert.equal(ui.reads, 2);
	assert.ok(ui.warning('routeRemoved'));
	assert.equal(ui.field('extractModel').props.value, 'only-one');
	assert.equal(ui.field('extractModel').props['aria-invalid'], true);
	ui.source = directory;
	refresh('one');
	await settle();
	assert.ok(!ui.warning('routeRemoved'));
	assert.equal(ui.field('extractModel').props.value, 'only-one');
	assert.equal(ui.field('extractModel').props['aria-invalid'], false);
	assert.equal(ui.mutations.length, 0);
	ui.button('separateModel');
	ui.render();
	assert.equal(ui.subscriptions.has('llm/models-updated'), false);
});

test('the usage disclosure distinguishes zero and missing values and uses the host’s paired hit rate', async context => {
	const usage = { calls: 3, inputTokens: 12000, cacheReadTokens: 8100, hitRate: .81, outputTokens: 0, incomplete: true };
	const client = await mountedClient(context, async () => Response.json({
		items: [], defaultCount: 5, offset: 0, total: 0, types: {}, reviews:[], context: { files: [], omitted: [], truncated: [] },
		issues: [], extractionUsage: usage,
	}));
	const panel = client.mount('conversation.session.panel.section');
	const stats = client.mount();
	panel();
	await settle();
	const usageView = descendants(panel()).find(n => n.props?.usage);
	const render = () => stats(usageView);
	const control = () => descendants(render()).find(node => node.type === 'button');
	assert.equal(control().props['aria-expanded'], false);
	assert.equal(descendants(render()).some(n => n.type === 'dl'), false);
	control().props.onClick();
	assert.equal(control().props['aria-expanded'], true);
	const values = () => descendants(render()).filter(n => n.type === 'dd').map(n => n.children[0]);
	assert.deepEqual(values(), ['3', '12,000', '8,100', '81%', '0']);
	assert.match(JSON.stringify(render()), /missingUsage/u);
	usageView.props.usage = { ...usage, inFlight: 1 };
	assert.match(JSON.stringify(render()), /usagePending/u);
	assert.ok(descendants(render()).some(n => n.props?.['aria-description'] === 'rateHint'));
	usageView.props.usage = { calls: 1, hitRate: null, inputTokens: 0, outputTokens: null, cacheReadTokens: 0 };
	assert.deepEqual(values(), ['1', '0', '0', 'noData', 'noData']);
});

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
			assert.ok(client.delays.includes(3500));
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
			offset: start, total: pages.length < 5 ? 11 : 10, defaultCount: 5, pending: pages.length === 1,
			types: {}, reviews: [], context: { files: [], omitted: [], truncated: [] }, issues: [],
		});
	});
	const panel = client.mount('conversation.session.panel.section');
	const pager = client.mount();
	const next = () => findButton(pager(descendants(panel()).find(node=>node.props?.go)),'next');
	assert.match(JSON.stringify(panel()),/loadingMemory/u);
	await settle();
	await client.wire.change();
	panel();
	await settle();
	const stale = descendants(panel());
	assert.ok(stale.some(node => node.props?.code === 'reconnecting'));
	assert.equal(stale.filter(node => node.props?.item).length, 5);
	await client.tick(750);
	assert.ok(!descendants(panel()).some(node => node.props?.code === 'reconnecting'));
	next().props.onClick();
	panel();
	await settle();
	next().props.onClick();
	panel();
	await settle();
	panel();
	await settle();
	assert.equal(next().props.disabled, true);
	assert.deepEqual(pages, [0, 0, 0, 5, 10, 5]);
	findButton(panel(), 'refresh').props.onClick();
	panel();
	await settle();
	assert.equal(panel(), null);
	assert.deepEqual(client.delays, []);
});

test('a workspace change hides old notes during the retry and an unassigned session stays quiet', async t => {
	let reads = 0;
	const ui = await mountedClient(t, async () => {
		reads++;
		if (reads === 2) return Response.json({ error: 'stale' }, { status: 409 });
		if (reads === 4) return Response.json({ error: 'no-session' }, { status: 404 });
		return panelResponse({
			pending: true, total: 1, items: [{ id: reads === 1 ? 'parent' : 'child' }],
		});
	});
	const panel = ui.mount('conversation.session.panel.section');
	const current = () => descendants(panel()).find(row => row.props?.item)?.props.item.id;
	panel();
	await settle();
	assert.equal(current(), 'parent');
	await ui.wire.change();
	panel();
	await settle();
	assert.equal(panel(), null);
	await ui.tick(750);
	assert.equal(current(), 'child');
	await ui.wire.change();
	panel();
	await settle();
	assert.equal(panel(), null);
	assert.deepEqual(ui.delays, []);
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
			items: [item], offset: 0, total: 1, defaultCount: 5, types:{}, reviews:[],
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
	await descendants(render()).find(node => node.props?.className === 'disclosure').props.onClick();
	findButton(render(), 'copyItem').props.onClick();
	assert.equal(copied, item.text+'\n\nRun pnpm test');
	assert.ok(descendants(render()).some(node => node.props?.className === 'topic' && node.children[0] === 'Run pnpm test'));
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

function panelResponse(changes = {}) {
	return Response.json({
		items: [],
		reviews: [],
		types: { Character: 0, project: 0, experience: 0, reference: 0 },
		total: 0,
		defaultCount: 5,
		offset: 0,
		issues: [],
		context: { total: 0, count: 0, limit: 256, files: [], omitted: [], truncated: [], bytes: 0 },
		pendingReviewCount: 0,
		profile: 'profile-one',
		...changes,
	});
}

test('the Session header and keyed trailing count work even without the dock and share one reader', async (t) => {
	let calls = 0;
	const ui = await mountedClient(t, async () => {
		calls++;
		return Response.json({ pendingReviewCount: 2, updates: [], pending: false, stamp: 'r1' });
	});
	const count = ui.slots.get('conversation.session.panel.section.actions');
	const header = ui.slots.get('conversation.session.header.utilities');
	assert.equal(count.options.key, 'project-memory');
	assert.equal(header.options.id, 'project-memory-reviews');
	const props = { sessionId: 's', useProjection: () => '/a', t: (k) => k };
	const review = ui.mount(),
		summary = ui.mount();
	const countEl = count.component(props);
	const headerEl = header.component(props);
	const headerButton = headerEl.type(headerEl.props);
	assert.equal(summary(countEl), null);
	assert.equal(review(headerButton), null);
	await settle();
	assert.equal(calls, 1);
	assert.ok(
		descendants(summary(countEl)).some((v) => v.props?.role === 'status' && v.props?.['aria-label'] === 'reviewTitle')
	);
	assert.ok(findButton(review(headerButton), 'reviewTitle'));
	await ui.wire.change();
	assert.equal(calls, 2);
	assert.deepEqual(ui.delays, []);
	assert.notEqual(headerButton.props.key, count.component({ ...props, useProjection: () => '/b' }).props.key);
});

test('a review event never displays a saved banner, and notifications remain active while paused', async () => {
	const dock = await statusDock([
		{ now: 100, updates: [{ at: 90, turn: 1, changes: ['review'] }], enabled: false, pendingReviewCount: 1 },
		{ now: 120, updates: [{ at: 101, turn: 2, changes: ['review', 'added'] }], enabled: false, pendingReviewCount: 1 },
	]);
	assert.ok(!dock.render());
	assert.deepEqual(dock.timers, []);
	await dock.wire.change();
	assert.match(JSON.stringify(dock.render()), /New memories saved/u);
	dock.dispose();
});

test('review actions distinguish update, rejection, recheck, missing targets and owner deletion', async (t) => {
	const posts = [];
	let card = {
		id: 'version1',
		key: 'deadline',
		current: { text: '25' },
		proposed: { text: '29', type: 'project' },
		op: 'update',
		state: 'ready',
	};
	const ui = await mountedClient(t, async (url, options) => {
		if (options.method === 'POST') {
			posts.push(JSON.parse(options.body));
			return Response.json({ changed: true });
		}
		return panelResponse({ reviews: [card], pendingReviewCount: 1, paused: true });
	});
	const panel = ui.mount('conversation.session.panel.section');
	panel();
	await settle();
	const decisions = ui.mount();
	const list = () => decisions(descendants(panel()).find((n) => n.type?.name === 'Decisions'));
	const decision = descendants(list()).find((n) => n.type?.name === 'Decision');
	const row = ui.mount();
	const show = (fields) => row({ ...decision, props: { ...decision.props, row: { ...card, ...fields } } });
	assert.ok(findButton(show({}), 'accept'));
	assert.ok(findButton(show({}), 'keep'));
	assert.ok(findButton(show({ state: 'changed' }), 'recheck'));
	assert.ok(!findButton(show({ state: 'changed' }), 'accept'));
	assert.ok(findButton(show({ state: 'missing' }), 'acceptNew'));
	assert.ok(findButton(show({ op: 'delete' }), 'confirm'));
	assert.equal(findButton(show({ op: 'delete', state: 'missing' }), 'acceptNew'), undefined);
	const pair = { alternative: { type: 'project', text: '30', op: 'update' } };
	assert.equal(show(pair), null);
	assert.equal(show({ ...pair, state: 'changed' }), null);
	assert.equal(show({ state: 'protected' }), null);
	for (const fields of [{}, { state: 'changed' }, { state: 'missing' }, { op: 'delete' }]) {
		const view = descendants(show(fields));
		assert.equal(view.filter((n) => n.type === 'button').length, 2);
		assert.equal(
			view.some((n) => n.type === 'input' || n.type === 'textarea' || n.props?.role === 'radiogroup'),
			false
		);
	}
	const comparable = show({
		current: { text: '29', type: 'experience', detail: 'original-body' },
		proposed: { text: '29', type: 'project', detail: 'new-body' },
	});
	const compared = JSON.stringify(descendants(comparable).find((n) => n.type === 'dl'));
	assert.match(compared, /original-body/u);
	assert.match(compared, /new-body/u);
	assert.match(compared, /experience/u);
	await findButton(show({}), 'accept').props.onClick();
	assert.deepEqual(posts, [{ action: 'accept', id: 'version1' }]);
});

test('collapsing the queue preserves its count and new revisions reopen it without stealing focus', async (t) => {
	const cards = Array.from({ length: 10 }, (_, i) => ({ id: String(i) }));
	const ui = await mountedClient(t, async () => panelResponse({ reviews: cards, pendingReviewCount: 10 }));
	const panel = ui.mount('conversation.session.panel.section');
	panel();
	await settle();
	const mount = ui.mount();
	const view = descendants(panel()).find((n) => n.type?.name === 'Decisions');
	const render = () => mount(view);
	assert.match(JSON.stringify(render()), /full/u);
	descendants(render())
		.find((n) => n.type === 'button')
		.props.onClick();
	assert.ok(!descendants(render()).some((n) => n.props?.row));
	assert.ok(!JSON.stringify(render()).includes('autoFocus'));
	view.props.data.reviews[0].id = 'revised';
	assert.equal(descendants(render()).filter((n) => n.props?.row).length, 10);
});

// The registry fixtures below model a stable 0.8.0 installation even when
// the working tree is a local build or has already advanced past 0.8.1.
const installedStable = '0.8.0';
async function versionPanel(t, options = {}) {
	const calls = [];
	const storage = options.storage ?? new Map();
	const api = {
		listBundles: async () => {
			calls.push('bundles');
			return {
				ok: true,
				value: [
					{
						name: pkg.name,
						update: 'registry',
						availability: 'profile',
						version: installedStable,
						enabled: true,
						...options.bundle,
					},
				],
			};
		},
		listVersions: async (name, fields) => {
			calls.push('versions');
			assert.equal(name, pkg.name);
			assert.equal(JSON.stringify(fields), '{}');
			if (options.error) throw new Error('offline');
			return {
				ok: true,
				value: {
					status: 'listed',
					installed: installedStable,
					versions: options.versions ?? [
						{ version: '1.2.0', bundle: true, incompatible: {} },
						{ version: '1.1.1', bundle: true, deprecated: 'old' },
						{ version: '1.1.0-rc.2', bundle: true, prerelease: true },
						{ version: '1.0.1', bundle: false },
						{ version: '0.8.1', bundle: true },
					],
				},
			};
		},
		updateBundle: () => assert.fail('must not update automatically'),
	};
	const extras = {
		online: options.online ?? true,
		storage: { getItem: (key) => storage.get(key) ?? null, setItem: (k, v) => storage.set(k, v) },
		get(name) {
			if (name === 'remote.pluginManager' && !options.unavailable) return api;
			if (name === 'pluginNavigation') return { openBundle: pkg => calls.push(pkg) };
		},
	};
	const ui = await mountedClient(
		t,
		async () => panelResponse({ profile: options.profile ?? 'profile-one' }),
		{},
		undefined,
		extras
	);
	const panel = ui.mount('conversation.session.panel.section');
	panel();
	await settle();
	const view = descendants(panel()).find((n) => n.type?.name === 'Upgrade');
	const mount = ui.mount();
	view.props.t = (key, values) => key + ' ' + (values?.version ?? '');
	const show = () => mount(view);
	show();
	await settle();
	return { show, calls, storage, ui };
}
test('an eligible compatible upgrade appears once per profile, links to native management and exposes no note content', async (t) => {
	const first = await versionPanel(t);
	assert.match(JSON.stringify(first.show()), /0\.8\.1/u);
	assert.doesNotMatch(JSON.stringify(first.show()), /1\.2\.0|rc\.2|1\.1\.1/u);
	findButton(first.show(), 'managePlugin ').props.onClick();
	assert.deepEqual(first.calls, ['bundles', 'versions', pkg.name]);
	const repeated = await versionPanel(t, { storage: first.storage });
	assert.deepEqual(repeated.calls, ['bundles']);
	assert.equal(repeated.show(), null);
	const other = await versionPanel(t, { storage: first.storage, profile: 'profile-two' });
	assert.ok(findButton(other.show(), 'ignore '));
	findButton(other.show(), 'ignore ').props.onClick();
	assert.equal(other.show(), null);
	for (const value of first.storage.values()) assert.doesNotMatch(value, /session|\.md|owner|proposal|deadline/iu);
});

for (const [name, options, calls] of [
	['offline', { online: false }, []],
	['unreachable registry', { error: true }, ['bundles', 'versions']],
	['pinned git source', { bundle: { update: 'git' } }, ['bundles']],
	['local prerelease', { bundle: { version: '0.8.1-local.1' } }, ['bundles']],
	['local folder', { bundle: { update: undefined } }, ['bundles']],
	['read-only profile', { bundle: { readOnlyReason: 'disabled' } }, ['bundles']],
	['shipped bundle', { bundle: { availability: 'installation' } }, ['bundles']],
])
	test('version reminders skip ' + name, async (t) => {
		const panel = await versionPanel(t, options);
		assert.deepEqual(panel.calls, calls);
		assert.equal(panel.show(), null);
	});

test('stable upgrades use numeric ordering and are acknowledged only by the owner', async (t) => {
	const versions = (list) => list.map((version) => ({ version, bundle: true }));
	const old = await versionPanel(t, { versions: versions(['0.7.9', '0.8.0', '0.08.1', '1.0.0-alpha.2']) });
	assert.equal(old.show(), null);
	const storage = new Map([
		['dsh.projectMemory.versions.v1.profile-one.' + installedStable, JSON.stringify({ at: Date.now(), version: '0.7.2' })],
	]);
	const first = await versionPanel(t, { storage, versions: versions(['0.9.9', '0.7.2', '0.10.2', '0.8.1']) });
	assert.match(JSON.stringify(first.show()), /0\.10\.2/u);
	assert.equal(storage.has('dsh.projectMemory.versions.v1.profile-one.seen'), false);
	const again = await versionPanel(t, { storage });
	assert.match(JSON.stringify(again.show()), /0\.10\.2/u);
	findButton(again.show(), 'ignore ').props.onClick();
	const dismissed = await versionPanel(t, { storage });
	assert.equal(dismissed.show(), null);
});

test('version checks recover when the optional manager, network or registry becomes available', async (t) => {
	for (const options of [{ unavailable: true }, { online: false }, { error: true }]) {
		const panel = await versionPanel(t, options);
		assert.equal(panel.show(), null);
		assert.equal(panel.storage.size, 0);
		if (options.unavailable) assert.deepEqual(panel.calls, []);
		options.unavailable = false;
		options.error = false;
		panel.ui.navigator.onLine = true;
		await panel.ui.emit('online');
		assert.match(JSON.stringify(panel.show()), /0\.8\.1/u);
		const calls = panel.calls.length;
		await panel.ui.emit('online');
		assert.equal(panel.calls.length, calls);
	}
});

test('consecutive expansions have independent reads, local retries and UTF-8 editor feedback', async (t) => {
	const requests = new Map();
	const items = ['one', 'two'].map((id) => ({ id, key: id, text: 'First ' + id, type: 'project', hasDetail: true }));
	const client = await mountedClient(
		t,
		async (url, opt) => {
			if (opt.method !== 'POST') return panelResponse({ items, total: 2 });
			const { action, id } = JSON.parse(opt.body);
			assert.equal(action, 'detail');
			const { promise, resolve } = Promise.withResolvers();
			requests.set(id, resolve);
			return promise;
		},
		{ useClipboardCopy: () => ({}) }
	);
	const panel = client.mount('conversation.session.panel.section');
	panel();
	await settle();
	const rows = descendants(panel())
		.filter((n) => n.type?.name === 'MemoryRow')
		.map((view) => {
			const mount = client.mount();
			return () => mount(view);
		});
	const open = (render) =>
		descendants(render())
			.find((n) => n.props?.className === 'disclosure')
			.props.onClick();
	assert.doesNotMatch(JSON.stringify(rows[0]()), /unknown/u);
	const first = open(rows[0]),
		second = open(rows[1]);
	assert.deepEqual([...requests.keys()], ['one', 'two']);
	requests.get('two')(Response.json({ detail: 'second body' }));
	await second;
	assert.match(JSON.stringify(rows[1]()), /second body/u);
	assert.equal(findButton(rows[1](), 'copyItem').props.disabled, false);
	requests.get('one')(Response.json({}, { status: 503 }));
	await first;
	assert.equal(findButton(rows[0](), 'copyItem').props.disabled, true);
	const retry = findButton(rows[0](), 'retry').props.onClick();
	requests.get('one')(Response.json({ detail: 'first body' }));
	await retry;
	assert.match(JSON.stringify(rows[0]()), /first body/u);
	findButton(rows[0](), 'edit').props.onClick();
	const editor = client.mount();
	const render = () => editor(descendants(rows[0]()).find((n) => n.type?.name === 'Editor'));
	const input = (type, index = 0) => descendants(render()).filter((n) => n.type === type)[index].props;
	const save = () => findButton(render(), 'save');
	assert.equal(input('textarea', 1).value, 'first body');
	input('textarea').onChange({ target: { value: '汉'.repeat(129) } });
	assert.equal(save().props.disabled, true);
	input('textarea').onChange({ target: { value: '汉'.repeat(128) } });
	assert.equal(save().props.disabled, false);
	input('input').onChange({ target: { value: 'bad key' } });
	assert.equal(save().props.disabled, true);
	input('input').onChange({ target: { value: '新_标题' } });
	input('textarea', 1).onChange({ target: { value: '🔥'.repeat(1025) } });
	assert.equal(save().props.disabled, true);
	input('textarea', 1).onChange({ target: { value: '🔥'.repeat(1024) } });
	assert.equal(save().props.disabled, false);
	input('textarea').onChange({ target: { value: 'first\nsecond' } });
	assert.equal(save().props.disabled, true);
});

test('parent search resets cancel the old query and clear is immediate', async (t) => {
	const client = await mountedClient(t, async () =>
		panelResponse({
			total: 1,
			types: { project: 1 },
			items: [{ id: 'one' }],
			context: { total: 1, files: [], omitted: [], truncated: [] },
		})
	);
	const panel = client.mount('conversation.session.panel.section');
	panel();
	await settle();
	const view = descendants(panel()).find((n) => n.type?.name === 'Search');
	const search = client.mount();
	const updates = [];
	view.props.change = (v) => updates.push(v);
	const render = () => search(view);
	const field = () => descendants(render()).find((n) => n.type === 'input').props;
	field().onChange({ target: { value: 'ab' } });
	assert.ok(client.delays.includes(250));
	view.props.value = 'remote';
	render();
	assert.equal(field().value, 'remote');
	assert.ok(!client.delays.includes(250));
	field().onChange({ target: { value: 'latest' } });
	await client.tick(250);
	findButton(render(), 'clearSearch').props.onClick();
	assert.deepEqual(updates, ['latest', '']);
	assert.ok(!client.delays.includes(250));
});


test('startup, backup failures and old inbox counts never produce an attention badge', async (t) => {
	let status = { migrationReview: 2, pendingReviewCount: 0, pending: false, updates: [] };
	const ui = await mountedClient(t, async () => Response.json(status));
	const props = { sessionId: 's', useProjection: () => '/a', t: (k) => k };
	const badge = ui.slots.get('conversation.session.panel.section.actions').component(props);
	const render = ui.mount();
	render(badge);
	await settle();
	assert.equal(render(badge), null);
	for (const issue of ['backup-failed', 'migration-busy', 'migration-unsafe']) {
		status = { ...status, issue };
		await ui.wire.change();
		assert.equal(render(badge), null);
	}
	status = { ...status, pendingReviewCount: 1 };
	await ui.wire.change();
	assert.match(JSON.stringify(render(badge)), /reviewTitle/u);
	assert.doesNotMatch(
		JSON.stringify(descendants(render(badge)).find((n) => n.props?.role === 'status')),
		/archive|migration|organizing/u
	);
});

test('a failed owner retry displays the same review alert only once', async t => {
	let posts = 0;
	const ui = await mountedClient(t, async (url, options) => {
		if (options.method === 'POST') {
			assert.equal(JSON.parse(options.body).action, 'retry');
			posts++;
			return Response.json({ error: 'response' }, { status: 409 });
		}
		return panelResponse({ issues: ['response'], canRetry: true });
	});
	const panel = ui.mount('conversation.session.panel.section');
	panel();
	await settle();
	await findButton(panel(), 'retryReview').props.onClick();
	panel();
	await settle();
	const alerts = descendants(panel()).filter(n => n.type?.name === 'Notice' && n.props.code === 'response');
	assert.equal(posts, 1);
	assert.equal(alerts.length, 1);
});

test('a connection failure is not labelled as a model check failure', async t => {
	const ui = await mountedClient(t, async () => Response.json({}, { status: 503 }));
	const props = { sessionId: 'demo', useProjection: () => 'repo', t: (k) => k };
	const badge = ui.slots.get('conversation.session.panel.section.actions').component(props);
	const render = ui.mount();
	render(badge);
	await settle();
	const status = descendants(render(badge)).find(n => n.props?.role === 'status');
	assert.equal(status.props['aria-label'], 'failed');
	assert.doesNotMatch(JSON.stringify(status), /checkFailed/u);
});

test('a failed review is not a pending decision and repeated notifications never retry it', async (t) => {
	let issue, reads = 0, statusReads = 0;
	const ui = await mountedClient(t, async (url, options) => {
		assert.notEqual(options.method, 'POST');
		if (url.includes('updates=1')) {
			statusReads++;
			return Response.json({ stamp: 'unchanged', issue, updates: [], pending: false, pendingReviewCount: 0 });
		}
		reads++;
		return panelResponse({ issues: issue ? [issue] : [], canRetry: !!issue });
	});
	const props = { sessionId: 'demo', useProjection: () => 'repo', t: (k) => k };
	const badge = ui.slots.get('conversation.session.panel.section.actions').component(props);
	const section = ui.slots.get('conversation.session.panel.section').component({
		...props, useSession: read => read({ running: true }),
	});
	const renderBadge = ui.mount(), panel = ui.mount();
	renderBadge(badge);
	panel(section);
	await settle();
	issue = 'response';
	for (let i = 0; i < 4; i++) {
		await ui.wire.change();
		panel(section);
		await settle();
	}
	assert.ok(statusReads >= 5);
	assert.equal(reads, 2);
	const status = descendants(renderBadge(badge)).find(n => n.props?.role === 'status');
	assert.equal(status.props['aria-label'], 'response');
	assert.match(JSON.stringify(status), /checkFailed/u);
	assert.doesNotMatch(JSON.stringify(status), /"review"/u);
	assert.ok(findButton(panel(section), 'retryReview'));
});

test('length notices update an idle right panel without an alert, attention badge, retry or saved banner', async (t) => {
	let extractionNotice, extractionLimitBytes;
	const ui = await mountedClient(t, async (url, options) => {
		assert.notEqual(options.method, 'POST');
		if (url.includes('updates=1')) {
			return Response.json({ stamp: 'same-revision', updates: [], pending: false, pendingReviewCount: 0, extractionNotice, extractionLimitBytes });
		}
		return panelResponse({ extractionNotice, extractionLimitBytes });
	});
	const props = { sessionId: 'demo', useProjection: () => 'repo', t: (k) => k };
	const badge = ui.slots.get('conversation.session.panel.section.actions').component(props);
	const header = ui.slots.get('conversation.session.header.utilities').component(props);
	const section = ui.slots.get('conversation.session.panel.section').component({
		...props, useSession: read => read({ running: false }),
		t: (key, vars) => vars?.limit ? [key, vars.limit].join(' ') : key,
	});
	const renderPanel = ui.mount();
	const panel = () => renderPanel(section);
	const renderBadge = ui.mount(), renderHeader = ui.mount();
	const attention = header.type(header.props);
	panel();
	renderBadge(badge);
	renderHeader(attention);
	await settle();
	for (const [code, bytes, expected] of [
		['user-too-long', 4096, '4 KiB'], ['user-too-long', 8192, '8 KiB'],
		['answer-too-long', 4097, '4,097 B'], ['answer-too-long', 3, '3 B'], [],
	]) {
		extractionLimitBytes = bytes;
		extractionNotice = code;
		await ui.wire.change();
		panel(); // The changed status invalidates the panel, triggering its read effect.
		await settle();
		const view = panel();
		const notices = descendants(view).filter((n) => n.props?.className === 'notice' && n.props?.role === 'status');
		assert.equal(notices.length, code ? 1 : 0);
		if (code) {
			assert.deepEqual(notices[0].children, [code + ' ' + expected]);
			assert.match(ui.dictionaries.zh[code], /\{limit\}.*截断/u);
			assert.match(ui.dictionaries.en[code], /\{limit\}/u);
			assert.equal(notices[0].props.autoFocus, undefined);
		}
		assert.ok(!descendants(view).some((n) => n.props?.role === 'alert'));
		assert.equal(findButton(view, 'retryReview'), undefined);
		assert.equal(renderBadge(badge), null);
		assert.equal(renderHeader(attention), null);
	}
	assert.match(ui.dictionaries.zh['user-too-long'], /跳过自动提取/u);
	assert.match(ui.dictionaries.zh['answer-too-long'], /只从你的消息中提取/u);
	const dock = await statusDock([{ now: 100, updates: [], pendingReviewCount: 0, extractionNotice: 'user-too-long' }]);
	assert.ok(!dock.render());
	dock.dispose();
});

async function migrationView(t, info) {
	const posts = [],
		requests = [];
	const ui = await mountedClient(
		t,
		async (url, options) => {
			if (options.method === 'POST') {
				posts.push(JSON.parse(options.body));
				if (posts.at(-1).action === 'open-backup')
					return Response.json({ opened: false, directory: '/backup/project' });
				return Response.json({ changed: true });
			}
			requests.push(url);
			return panelResponse({ version: 'abc', migration: info });
		},
		{ useClipboardCopy: () => ({}) }
	);
	const panel = ui.mount('conversation.session.panel.section');
	panel();
	await settle();
	const migration = ui.mount();
	const render = (version = 'abc') => {
		const node = descendants(panel()).find((n) => n.type?.name === 'Migration');
		return migration({ ...node, props: { ...node.props, data: { ...node.props.data, version } } });
	};
	const toggle = () =>
		descendants(render())
			.find((n) => n.type === 'button' && n.props['aria-expanded'] !== undefined)
			.props.onClick();
	return { render, toggle, posts, requests, panel, mount: ui.mount };
}

const successInfo = {
	backup: 'generation-A',
	preview: false,
	count: 3,
	imported: 1,
	merged: 1,
	archived: 1,
	zip: { name: 'original.zip', fileCount: 1 },
};

test('migration progress and a completed upgrade never open a notice, question or entry form', async (t) => {
	const busy = await migrationView(t, { preview: true, phase: 'backing-up' });
	assert.equal(busy.render(), null);
	const { render, panel, toggle, requests, posts } = await migrationView(t, successInfo);
	assert.equal(
		descendants(panel()).some((n) => n.type?.name === 'UpgradeMessage'),
		false
	);
	assert.equal(descendants(render()).filter((n) => n.type === 'button').length, 1);
	assert.match(JSON.stringify(render()), /backupRecovery/u);
	assert.doesNotMatch(JSON.stringify(render()), /migrationDone|original.zip|reportOffset|rollback/u);
	assert.equal(
		requests.some((url) => String(url).includes('reportOffset')),
		false
	);
	toggle();
	const open = render();
	assert.ok(findButton(open, 'open-backup'));
	assert.ok(findButton(open, 'rollback'));
	assert.match(JSON.stringify(open), /migrationDone/u);
	const recoveryText = descendants(open)
		.flatMap((n) => n.children)
		.filter((value) => typeof value === 'string');
	assert.ok(!recoveryText.includes('original.zip'));
	assert.ok(!recoveryText.includes('upgradeRestore'));
	assert.equal(
		descendants(open).some((n) => ['input', 'textarea', 'select', 'form'].includes(n.type)),
		false
	);
	assert.deepEqual(posts, []);
	toggle();
	assert.doesNotMatch(JSON.stringify(render()), /original.zip|migrationDone/u);
});

test('backup path fallback is selectable text with a copy button and no entry field', async (t) => {
	const { render, toggle, mount } = await migrationView(t, successInfo);
	toggle();
	await findButton(render(), 'open-backup').props.onClick();
	const folder = descendants(render()).find((n) => n.type?.name === 'FolderPath');
	const fallback = mount()(folder);
	assert.ok(findButton(fallback, 'copy'));
	assert.equal(
		descendants(fallback).some((n) => n.type === 'input'),
		false
	);
	assert.deepEqual(Array.from(descendants(fallback).find((n) => n.type === 'code').children), ['/backup/project']);
	assert.ok(findButton(render(), 'open-backup'));
});

test('rollback offers two actions, defaults to cancel, and is bound to the displayed version', async (t) => {
	const { render, toggle, posts } = await migrationView(t, successInfo);
	toggle();
	findButton(render(), 'rollback').props.onClick();
	assert.equal(findButton(render(), 'cancel').props.autoFocus, true);
	const prompt = descendants(render()).find((n) => n.props?.className === 'confirm-box');
	assert.equal(descendants(prompt).filter((n) => n.type === 'button').length, 2);
	prompt.props.onKeyDown({ key: 'Escape', stopPropagation() {} });
	assert.deepEqual(posts, []);
	assert.ok(!findButton(render(), 'cancel'));
	findButton(render(), 'rollback').props.onClick();
	assert.doesNotMatch(JSON.stringify(render('def')), /rollbackHelp/u);
	findButton(render('def'), 'rollback').props.onClick();
	await findButton(render('def'), 'rollback').props.onClick();
	assert.deepEqual(posts, [{ action: 'rollback', id: 'def' }]);
});

test('a broken restored library keeps a quiet backup link without an invalid retry', async (t) => {
	const { render, toggle } = await migrationView(t, {
		preview: true,
		rolledBack: true,
		issue: 'migration-mixed',
		zip: { name: 'legacy.zip' },
		preservedZip: { name: 'current.zip' },
	});
	assert.doesNotMatch(JSON.stringify(render()), /migration-mixed|open-backup/u);
	toggle();
	const view = render();
	assert.match(JSON.stringify(view), /migration-mixed/u);
	assert.match(JSON.stringify(view), /current.zip/u);
	assert.ok(findButton(view, 'open-backup'));
	assert.doesNotMatch(JSON.stringify(view), /upgradeRetry|migrationHelp/u);
});

test('damaged history has an on-demand explanation without rollback or a loading indicator', async (t) => {
	const { render, toggle } = await migrationView(t, { ...successInfo, historyUnavailable: true });
	assert.doesNotMatch(JSON.stringify(render()), /historyUnavailable/u);
	toggle();
	const view = render();
	assert.match(JSON.stringify(view), /historyUnavailable/u);
	assert.ok(!findButton(view, 'rollback'));
	assert.ok(findButton(view, 'open-backup'));
	assert.ok(!descendants(view).some((n) => n.type?.name === 'Destinations'));
});

test('a legacy rollback with only the current generation ZIP always has a path to that backup', async (t) => {
	const { render, toggle, posts } = await migrationView(t, {
		preview: true,
		rolledBack: true,
		id: 'ready',
		preservedZip: { name: 'current.zip' },
	});
	toggle();
	assert.match(JSON.stringify(render()), /current.zip/u);
	await findButton(render(), 'open-backup').props.onClick();
	assert.deepEqual(posts, [{ action: 'open-backup' }]);
});

test('the card reads the host page size, ignores a legacy browser preference and persists just the changed field', async t => {
	const requests = [];
	let count = 7, readOnly = false, reject = true, legacyReads = 0;
	const client = await mountedClient(t, async (url, options) => {
		assert.equal(new URL(url, 'http://localhost/').searchParams.has('count'), false);
		if (options.method === 'POST') {
			const op = JSON.parse(options.body);
			requests.push(op);
			if (reject) return Response.json({ error: 'pageSaveFailed' }, { status: 409 });
			count = op.count;
			return Response.json({ count });
		}
		return Response.json({
			items: [], defaultCount: count, recentLimit: 10, canSetPageSize: !readOnly, offset: 0,
			total: 0, allCount: 0, types: {}, reviews: [], issues: [], context: { total: 35, files: [], omitted: [], truncated: [] },
		});
	}, {}, undefined, { storage: { getItem(name) { if (name.includes('recentCount')) legacyReads++; return '1'; } } });
	const render = client.mount('conversation.session.panel.section');
	render();
	await settle();
	const picker = () => descendants(render()).find(n => n.props?.['aria-label'] === 'choose');
	assert.equal(picker().props.value, 7);
	assert.equal(picker().children[0].length, 20);
	assert.equal(legacyReads, 0);
	assert.ok(descendants(render()).some(n => n.props?.label === 'search'), 'an empty search leaves its input accessible');
	await picker().props.onChange({ target: { value: '1' } });
	await settle();
	assert.equal(picker().props.value, 7);
	assert.ok(descendants(render()).some(n => n.props?.code === 'pageSaveFailed'));
	reject = false;
	await picker().props.onChange({ target: { value: '1' } });
	await settle();
	picker();
	await settle();
	assert.equal(picker().props.value, 1);
	assert.deepEqual(requests, Array(2).fill({ action: 'page-size', previous: 7, count: 1 }));
	readOnly = true;
	count = 13;
	await client.emit('focus');
	picker();
	await settle();
	assert.equal(picker().props.value, 13);
	assert.equal(picker().props.disabled, true);
});

test('the dock renders independent persistent corrections on remount without dismiss, focus theft or timeout', async t => {
	const a = { id: 'first', key: '张三口味', previous: '张三喜欢吃鱼。', current: '张三喜欢吃羊。' };
	const b = { id: 'second', key: '时间', previous: '周五', current: '周四' };
	let rows = [a, b];
	const actions = [];
	const client = await mountedClient(t, async (url, options) => {
		if (options.method === 'POST') {
			const op = JSON.parse(options.body);
			actions.push(op);
			rows = rows.filter(row => row.id !== op.id);
			return Response.json({ changed: true });
		}
		return Response.json({ now: 120000, scope: 1, updates: [{ at: 1, changes: ['replaced'] }], replacements: rows });
	});
	const dock = client.mount('conversation.input.dock');
	assert.equal(dock(), null);
	await settle();
	const cards = view => descendants(view).filter(node => typeof node.type === 'function' && node.props?.item?.id);
	assert.equal(dock().props['aria-live'], 'polite');
	assert.equal(cards(dock()).length, 2);
	for (let i = 0; i < 4; i++) await client.wire.change();
	const reloaded = client.mount('conversation.input.dock');
	reloaded();
	await settle();
	const [first, second] = cards(reloaded());
	const render = client.mount();
	const view = render(first);
	assert.deepEqual(descendants(view).filter(n => n.type === 'button').map(n => n.children.at(-1)), ['undo', 'approveReplacement']);
	assert.ok(!descendants(view).some(n => n.props?.autoFocus || n.props?.role === 'dialog'));
	assert.ok(JSON.stringify(view).includes(a.previous));
	assert.ok(JSON.stringify(view).includes(a.current));
	assert.deepEqual(client.delays, []);
	await findButton(view, 'undo').props.onClick();
	await settle();
	assert.equal(cards(reloaded()).length, 1);
	await findButton(client.mount()(second), 'approveReplacement').props.onClick();
	await settle();
	assert.deepEqual(actions, [{ action: 'undo-replacement', id: a.id }, { action: 'approve-replacement', id: b.id }]);
	assert.equal(reloaded(), null);
});

test('a detail-only correction shows the summary once and compares private details only on demand', async t => {
	const summary = '张三喜欢吃虾。';
	const item = { id: 'only', key: '张三口味', previous: summary, current: summary, detailChanged: true };
	const requests = [];
	const client = await mountedClient(t, async (url, options) => {
		if (options.method !== 'POST') return Response.json({ updates: [], replacements: [item] });
		requests.push(JSON.parse(options.body));
		return Response.json({ previous: '只在周末', current: '只在海边' });
	});
	const dock = client.mount('conversation.input.dock');
	dock();
	await settle();
	const card = descendants(dock()).find(node => node.props?.item?.id === item.id);
	const render = client.mount();
	const view = render(card);
	assert.equal(JSON.stringify(view).split(summary).length, 2);
	assert.ok(JSON.stringify(view).includes('updatedDetails'));
	assert.deepEqual(requests, []);
	await descendants(view).find(n => n.type === 'details').props.onToggle({ currentTarget: { open: true } });
	assert.deepEqual(requests, [{ action: 'replacement-detail', id: item.id }]);
	const expanded = JSON.stringify(render(card));
	assert.match(expanded, /只在周末.+只在海边/u);
});

test('an altered undo backup is explained without referring to a migration ZIP and can still be accepted', async t => {
	const item = { id: 'a', key: '张三口味', previous: '喜欢吃鱼。', current: '喜欢吃羊。' };
	let accepted = false;
	const client = await mountedClient(t, async (url, options) => {
		if (options.method !== 'POST') return Response.json({ updates: [], replacements: accepted ? [] : [item] });
		if (JSON.parse(options.body).action === 'undo-replacement')
			return Response.json({ error: 'backup-invalid' }, { status: 409 });
		accepted = true;
		return Response.json({ changed: false });
	});
	const dock = client.mount('conversation.input.dock');
	dock();
	await settle();
	const render = client.mount();
	const card = () => render(descendants(dock()).find(n => n.props?.item?.id === item.id));
	await findButton(card(), 'undo').props.onClick();
	await settle();
	assert.ok(descendants(card()).some(n => n.props?.code === 'replacementInvalid'));
	for (const lang of ['zh', 'en']) assert.doesNotMatch(client.dictionaries[lang].replacementInvalid, /ZIP/u);
	await findButton(card(), 'approveReplacement').props.onClick();
	await settle();
	assert.equal(dock(), null);
});

test('a new workspace at the same cwd drops old notes, search and open-folder state before its fetch completes', async t => {
	let libraryId = 'one';
	const next = Promise.withResolvers();
	const urls = [];
	const ui = await mountedClient(t, async (url, options) => {
		if (options.method === 'POST') return Response.json({ directory: 'private-folder' });
		if (url.includes('updates=1')) return Response.json({ libraryId, stamp: 'empty', updates: [] });
		urls.push(url);
		if (libraryId === 'two') await next.promise;
		return panelResponse({ libraryId, total: 1, items: [{ id: libraryId }],
			context: { total: 1, files: [], omitted: [], truncated: [] } });
	});
	const badge = ui.mount('conversation.session.panel.section.actions');
	const panel = ui.mount('conversation.session.panel.section');
	badge();
	panel();
	await settle();
	const current = () => descendants(panel()).find(n => n.props?.item)?.props.item.id;
	assert.equal(current(), 'one');
	descendants(panel()).find(n => n.props?.label === 'search').props.change('private');
	panel();
	await settle();
	assert.match(urls.at(-1), /q=private/u);
	await findButton(panel(), 'open').props.onClick();
	assert.match(JSON.stringify(panel()), /private-folder/u);
	libraryId = 'two';
	await ui.wire.change();
	assert.equal(panel(), null);
	next.resolve();
	await settle();
	assert.equal(current(), 'two');
	assert.doesNotMatch(JSON.stringify(panel()), /private-folder/u);
	assert.doesNotMatch(urls.at(-1), /private/u);
});

test('an unresolved library never leaves old notes visible, and a late registry can resume status reads', async t => {
	let reads = 0, statusReads = 0;
	const ui = await mountedClient(t, async url => {
		if (url.includes('updates=1')) {
			if (++statusReads === 1) return Response.json({ error: 'no-session' }, { status: 404 });
			return Response.json({ libraryId: 'new', updates: [], stamp: 'r1' });
		}
		if (++reads === 2) return Response.json({ error: 'migration-owner' }, { status: 409 });
		return panelResponse({ pending: reads === 1, libraryId: 'new', items: [{ id: 'protected' }] });
	});
	const panel = ui.mount('conversation.session.panel.section');
	panel();
	await settle();
	assert.match(JSON.stringify(panel()), /protected/u);
	await ui.wire.change();
	panel();
	await settle();
	assert.equal(panel(), null);
	await ui.tick(750);
	assert.match(JSON.stringify(panel()), /protected/u);
	const badge = ui.mount('conversation.session.panel.section.actions');
	badge();
	await settle();
	await ui.tick(1200);
	assert.equal(statusReads, 2);
	assert.equal(panel(), null);
	await settle();
	assert.match(JSON.stringify(panel()), /protected/u);
});

test('Dream defaults on, keeps a saved opt-out across unrelated edits and resets to inheritance', async t => {
	const ui = await settingsClient(t);
	assert.equal(ui.field('autoDream').props['aria-checked'], true);
	assert.equal(ui.field('dreamSeparate').props['aria-checked'], false);
	assert.equal(ui.reads, 0);
	assert.equal(ui.render().props.state.dirty, false);
	ui.button('autoDream');
	await ui.save();
	assert.deepEqual(ui.state.user, { autoDream: false });
	const reopened = await settingsClient(t, ui.state.user);
	assert.equal(reopened.field('autoDream').props['aria-checked'], false);
	assert.equal(reopened.field('dreamSeparate'), undefined);
	reopened.choose('recentMemoryLimit', '12');
	await reopened.save();
	assert.equal(reopened.state.user.autoDream, false);
	await reopened.button('reset');
	assert.deepEqual(reopened.state.user, {});
	assert.equal(reopened.field('autoDream').props['aria-checked'], true);
	assert.equal(reopened.field('dreamSeparate').props['aria-checked'], false);
});

test('the usage page loads workspaces, filters the same snapshot and returns to all even when Dream is off', async t => {
	const ref = 'a'.repeat(32), urls = [];
	const ui = await mountedClient(t, async url => {
		urls.push(url);
		const params = new URL(url, 'http://dsh.internal/').searchParams;
		const empty = { calls: 0 };
		return Response.json({
			window: params.get('window'), workspace: params.get('workspace'), snapshot: 'current',
			workspaces: [{ name: '示例工程', ref }], since: 0, asOf: 86400000, firstAt: 0,
			byPurpose: { all: empty, memory: empty, dream: empty }, byWorkspace: [], buckets: [],
		});
	});
	const state = { status: 'ready', value: { ...base, autoDream: false }, base, user: { autoDream: false }, writable: true };
	const view = ui.slots.get('plugins.row.config').component({ view: 'page', t: key => key, form: { state } });
	const config = ui.mount(), usage = ui.mount();
	findButton(config(view), 'usageTab').props.onClick();
	const render = () => usage(config(view).children.at(-2));
	const picker = () => descendants(render()).find(node => node.type === 'select');
	assert.equal(picker().props.disabled, true);
	await settle();
	const select = picker();
	assert.equal(select.props.disabled, false);
	assert.ok(select.children.some(option => option.props.value === ref && option.children.includes('示例工程')));
	select.props.onChange({ target: { value: ref } });
	render();
	await settle();
	assert.equal(picker().props.value, ref);
	findButton(render(), 'usageBack').props.onClick();
	render();
	await settle();
	assert.equal(picker().props.value, 'all');
	assert.deepEqual(urls, ['api/project-memory/usage?window=24h&workspace=all',
		'api/project-memory/usage?window=24h&workspace=' + ref + '&snapshot=current',
		'api/project-memory/usage?window=24h&workspace=all&snapshot=current']);
});

test('the Dream picker shares one routed catalog, keeps drafts across tabs and never mixes provider pairs', async t => {
	const ui = await settingsClient(t);
	assert.equal(ui.field('dreamSeparate').props['aria-checked'], false);
	assert.equal(ui.reads, 0);
	ui.button('dreamSeparate');
	ui.render();
	await settle();
	assert.equal(ui.render().props.state.invalid, true);
	assert.equal(ui.field('dreamProvider').type, 'select');
	ui.choose('dreamProvider', 'probe');
	assert.equal(ui.field('dreamProvider').props.value, '');
	ui.choose('dreamProvider', 'one');
	ui.choose('dreamModel', 'shared');
	ui.button('separateModel');
	ui.choose('extractProvider', 'one');
	ui.choose('extractModel', 'only-one');
	ui.choose('dreamProvider', 'two');
	assert.equal(ui.field('dreamModel').props.value, '');
	assert.equal(ui.field('extractModel').props.value, 'only-one');
	ui.choose('dreamModel', 'shared');
	ui.tab('usageTab');
	assert.equal(ui.tree().children.at(-1).props.hidden, true);
	ui.tab('configTab');
	assert.equal(ui.tree().children.at(-1).props.hidden, false);
	assert.equal(ui.field('dreamModel').props.value, 'shared');
	assert.equal(ui.reads, 1);
	await ui.save();
	assert.equal(ui.reads, 2);
	assert.equal(ui.mutations.length, 1);
	assert.deepEqual(ui.state.user, { extractProvider: 'one', extractModel: 'only-one',
		dreamProvider: 'two', dreamModel: 'shared' });
	ui.button('autoDream');
	await ui.save();
	assert.equal(ui.state.value.dreamProvider, 'two');
	assert.equal(ui.state.value.dreamModel, 'shared');
	ui.button('autoDream');
	ui.button('dreamSeparate');
	await ui.save();
	assert.equal(ui.state.value.dreamProvider, '');
	assert.equal(ui.state.value.dreamModel, '');
	assert.equal(ui.state.value.extractModel, 'only-one');
});

test('old Hosts do not receive new keys and missing routes do not prevent turning Dream off', async t => {
	const { autoDream, dreamModel, dreamProvider, ...older } = base;
	const old = await settingsClient(t, {}, older);
	assert.equal(old.field('autoDream'), undefined);
	assert.equal(findButton(old.tree(), 'usageTab'), undefined);
	old.choose('recentMemoryLimit', '20');
	await old.save();
	assert.deepEqual(old.state.user, { recentMemoryLimit: 20 });
	const broken = await settingsClient(t, { autoDream: true, dreamProvider: 'removed', dreamModel: 'deleted' });
	broken.source = new Error('offline');
	broken.button('autoDream');
	await broken.save();
	assert.equal(broken.state.value.autoDream, false);
	assert.equal(broken.state.value.dreamProvider, 'removed');
	broken.button('autoDream');
	await broken.save();
	assert.equal(broken.state.value.autoDream, false);
});

test('Dream uses the footer extension and the conversation metrics row, leaving correction hints independent', async () => {
	const client = await browser();
	assert.equal(client.slots.get('conversation.composer.dock').options.order, 2);
	assert.ok(client.slots.has('conversation.input.dock'));
	assert.ok(client.slots.has('sidebar.footer.action'));
	assert.equal(client.dictionaries.en.dreamStart, 'Organize this workspace now');
	assert.equal(client.dictionaries.zh.dreamStart, '立即整理当前工作区');
});

test('inherited Dream is clean, toggling before save preserves a draft, discard clears it and malformed YAML is visible', async t => {
	const ui = await settingsClient(t, { autoDream: true });
	ui.button('dreamSeparate');
	ui.render();
	await settle();
	ui.choose('dreamProvider', 'one');
	assert.equal(ui.field('dreamProvider').props.value, 'one');
	ui.button('dreamSeparate');
	assert.equal(ui.render().props.state.dirty, false);
	assert.equal(findButton(ui.render(), 'discard'), undefined);
	ui.button('dreamSeparate');
	ui.render();
	await settle();
	assert.equal(ui.field('dreamProvider').props.value, 'one');
	ui.render().props.onDiscard();
	ui.button('dreamSeparate');
	ui.render();
	await settle();
	assert.equal(ui.field('dreamProvider').props.value, '');
	const damaged = await settingsClient(t, { autoDream: 'yes', dreamProvider: null });
	assert.match(JSON.stringify(damaged.tree()), /dream-config-invalid/u);
	assert.equal(damaged.field('autoDream').props['aria-checked'], false);
});

test('Dream retries a failed read, then keeps the badge live without holding a desktop update open', async t => {
	const requests = [];
	const live = { seq: 1, hostInstance: 'host', enabled: true, runs: [{ name: 'shop', runId: 'r' }], nextPollMs: 1000 };
	const ui = await mountedClient(t, async path => {
		requests.push(path);
		if (requests.length === 1) throw Error('network');
		return Response.json(live);
	});
	const render = ui.mount('sidebar.footer.action');
	assert.equal(render(), null);
	await settle();
	await ui.tick(1000);
	assert.ok(findButton(render(), 'shop · dreaming'));
	assert.deepEqual(ui.delays, []);
	await ui.wire.change('dream');
	assert.ok(findButton(render(), 'shop · dreaming'));
	Object.assign(live, { seq: 2, runs: [], nextPollMs: null });
	await ui.wire.change('dream');
	assert.equal(render(), null);
	assert.deepEqual(requests, Array(4).fill('api/project-memory/dream-status'));
	assert.deepEqual(ui.delays, []);
});

test('Dream batches visible docks and refreshes on a notification from another window', async t => {
	const requests = [];
	const data = { hostInstance: 'host', seq: 1, enabled: true, runs: [], nextPollMs: 600000 };
	const ui = await mountedClient(t, async path => {
		requests.push(path);
		const query = new URL(path, 'https://localhost/').searchParams;
		const view = sessionId => ({ sessionId, current: data.runs[0], workspaceRef: 'w1' });
		if (query.has('sessions')) {
			return Response.json({ ...data, views: JSON.parse(query.get('sessions')).map(view) });
		}
		return Response.json({ ...data, ...(query.has('sessionId') && view(query.get('sessionId'))) });
	});
	const dock = ui.slots.get('conversation.composer.dock').component;
	const sessions = ['s1', 's2', 's1'].map(sessionId => {
		const render = ui.mount();
		const root = dock({ sessionId, useSession: read => read({ running: false }), t: key => key });
		render(root);
		return () => render(root);
	});
	await settle();
	const status = 'api/project-memory/dream-status';
	const batch = status + '?sessions=' + encodeURIComponent(JSON.stringify(['s1', 's2']));
	assert.deepEqual(requests, [batch]);
	assert.deepEqual(ui.delays, []);
	assert.equal(ui.wire.opened.length, 1);
	await ui.wire.frame();
	assert.deepEqual(requests, [batch, batch]);
	for (const render of sessions) assert.equal(render(), null);
	Object.assign(data, { seq: 2, runs: [{ runId: 'one', name: 'shop' }], nextPollMs: 1000 });
	await ui.wire.change('dream');
	for (const render of sessions) assert.ok(findButton(render(), 'shop · dreaming'));
	assert.deepEqual(requests, [batch, batch, batch]);
	assert.deepEqual(ui.delays, []);
});

test('Dream cancels hidden reads, ignores late replies and stops timers when disabled or unmounted', async t => {
	let reads = 0, signal;
	const delayed = Promise.withResolvers();
	const data = { hostInstance: 'host', seq: 1, enabled: true, runs: [], nextPollMs: 1800 };
	const ui = await mountedClient(t, async (_, options) => {
		signal = options.signal;
		if (++reads === 2) return delayed.promise;
		return Response.json(data);
	});
	const render = ui.mount('sidebar.footer.action');
	t.after(() => assert.deepEqual(ui.delays, []));
	render();
	await settle();
	assert.deepEqual(ui.delays, []);
	await ui.wire.frame();
	await ui.wire.change('dream');
	assert.equal(reads, 2);
	ui.document.visibilityState = 'hidden';
	await ui.emit('visibilitychange');
	assert.ok(signal.aborted);
	assert.equal(ui.wire.active, false);
	delayed.resolve(Response.json({ ...data, runs: [{ name: 'stale', runId: 'r' }] }));
	await settle();
	assert.equal(render(), null);
	assert.deepEqual(ui.delays, []);
	data.enabled = false;
	ui.document.visibilityState = 'visible';
	await ui.emit('visibilitychange');
	assert.equal(ui.wire.opened.length, 2);
	assert.equal(reads, 3);
	assert.deepEqual(ui.delays, []);
	data.enabled = true;
	ui.subscriptions.get('settings/document-updated')();
	await settle();
	assert.equal(reads, 4);
	assert.deepEqual(ui.delays, []);
});

test('Dream recovers after a desktop update lock rejects a read but stops on lost access', async t => {
	const idle = { hostInstance: 'host', seq: 1, enabled: true, runs: [], nextPollMs: null };
	const replies = [
		Response.json(idle),
		// Desktop rejects new API requests with an empty 503 while locked.
		new Response(null, { status: 503 }),
		Response.json({ ...idle, seq: 2, runs: [{ runId: 'r', name: 'shop' }], nextPollMs: 1000 }),
		new Response(null, { status: 403 }),
	];
	const ui = await mountedClient(t, async () => replies.shift());
	const render = ui.mount('sidebar.footer.action');
	render();
	await settle();
	await ui.wire.change('dream');
	assert.deepEqual(ui.delays, [1000]);
	await ui.tick(1000);
	assert.ok(findButton(render(), 'shop · dreaming'));
	await ui.wire.change('dream');
	assert.equal(render(), null);
	assert.deepEqual(ui.delays, []);
	assert.equal(replies.length, 0);
});

test('one DSH stream updates the two surfaces independently, rejects old frames and reconciles every generation', async t => {
	let memory = 0, dream = 0;
	const ui = await mountedClient(t, async url => {
		if (url.includes('updates=1')) {
			memory++;
			return Response.json({ scope: 1, updates: [], pending: true });
		}
		dream++;
		return Response.json({ hostInstance: 'dream-host', seq: dream, enabled: false, runs: [] });
	});
	ui.mount('conversation.input.dock')();
	ui.mount('conversation.session.panel.section.actions')();
	ui.mount('sidebar.footer.action')();
	await settle();
	const { wire } = ui;
	assert.equal(wire.mounted.length, 1);
	assert.equal(wire.mounted[0].package, pkg.name);
	const [descriptor] = wire.mounted[0].descriptors;
	assert.equal(descriptor.namespace + '/' + descriptor.method, 'projectMemoryNotifications/follow');
	assert.equal(descriptor.mode, 'stream');
	assert.deepEqual([...descriptor.parameters], []);
	assert.equal(wire.opened.length, 1);
	assert.deepEqual([memory, dream], [1, 1]);
	await wire.frame();
	await wire.frame();
	assert.deepEqual([memory, dream], [2, 2]);
	await wire.change('memory');
	assert.deepEqual([memory, dream], [3, 2]);
	await wire.change('dream');
	assert.deepEqual([memory, dream], [3, 3]);
	await wire.frame({ memory: 0 });
	assert.deepEqual([memory, dream], [3, 3]);
	const old = wire.disconnect();
	await wire.frame({ memory: 30, dream: 30 }, old);
	assert.deepEqual([memory, dream], [3, 3]);
	await wire.frame();
	assert.deepEqual([memory, dream], [4, 4]);
	assert.equal(wire.opened.length, 1, 'DSH reconnects the existing logical stream');
	await wire.frame({ hostInstance: 'new', memory: 0, dream: 0 });
	assert.deepEqual([memory, dream], [5, 5]);
	assert.deepEqual(ui.delays, []);
	ui.dispose();
	assert.equal(wire.active, false);
	await ui.emit('focus');
	assert.deepEqual([memory, dream], [5, 5]);
});

test('disconnect aborts old requests, restores missed updates and never replays a saved banner', async t => {
	const delayed = Promise.withResolvers(), signals = [];
	const fresh = { scope: 1, now: 70, updates: [{ turn: 1, at: 69, changes: ['added'], keys: ['fresh'] }] };
	const ui = await mountedClient(t, async (_, { signal }) => {
		signals.push(signal);
		return signals.length === 1 ? delayed.promise : Response.json(fresh);
	});
	const render = ui.mount('conversation.input.dock');
	render();
	await settle();
	ui.wire.disconnect();
	assert.ok(signals[0].aborted);
	await ui.wire.frame();
	assert.match(JSON.stringify(render()), /fresh/u);
	delayed.resolve(Response.json({ ...fresh, updates: [] }));
	await settle();
	assert.match(JSON.stringify(render()), /fresh/u);
	ui.wire.disconnect();
	await ui.wire.frame();
	assert.equal(render(), null);
	assert.equal(signals.length, 3);
});

test('hot reload closes the retired stream, replaces it once and accepts lower revisions from a new Host', async t => {
	let data = { hostInstance: 'first', seq: 55, runs: [{ runId: 'r1', name: 'first' }] };
	const ui = await mountedClient(t, async () => Response.json(data));
	const render = ui.mount('sidebar.footer.action');
	render();
	await settle();
	const { wire } = ui;
	await wire.frame({ dream: 55 });
	assert.ok(findButton(render(), 'first · dreaming'));
	await wire.fail('gateway/internal');
	assert.equal(render(), null);
	assert.equal(wire.active, false);
	assert.deepEqual(ui.delays, [250]);
	await ui.tick(250);
	await wire.fail();
	assert.deepEqual(ui.delays, [1000]);
	ui.subscriptions.get('plugin-manager/changed')();
	await settle();
	assert.equal(wire.opened.length, 3);
	assert.deepEqual(ui.delays, []);
	data = { hostInstance: 'second', seq: 0, runs: [{ runId: 'r2', name: 'second' }] };
	await wire.frame({ hostInstance: 'second' });
	assert.ok(findButton(render(), 'second · dreaming'));
	await wire.fail();
	ui.dispose();
	assert.deepEqual(ui.delays, []);
	ui.subscriptions.get('connection/reset')();
	assert.equal(wire.opened.length, 3, 'no retries after hot unload');
});

test('a rejected or absent stream does not poll or block the fallback reads', async t => {
	for (const noStream of [true, false]) {
		let reads = 0;
		const ui = await mountedClient(t, async () => {
			reads++;
			return Response.json({ updates: [], pending: true });
		}, {}, undefined, { noStream });
		ui.mount('conversation.input.dock')();
		await settle();
		if (!noStream) await ui.wire.fail('remote-access/denied');
		assert.equal(reads, 1);
		assert.deepEqual(ui.delays, []);
		await ui.emit('focus');
		assert.equal(reads, 2);
		assert.deepEqual(ui.delays, []);
	}
});

test('a pending Remote mount survives visibility changes but cannot start a stream after disposal', async t => {
	for (const unload of [false, true]) {
		const gate = Promise.withResolvers();
		const ui = await mountedClient(t, async () => Response.json({ updates: [] }), {}, undefined,
			{ mount: () => gate.promise });
		ui.mount('conversation.input.dock')();
		await settle();
		assert.equal(ui.wire.opened.length, 0);
		ui.document.hidden = true;
		await ui.emit('visibilitychange');
		ui.document.hidden = false;
		await ui.emit('visibilitychange');
		if (unload) ui.dispose();
		gate.resolve();
		await settle();
		assert.equal(ui.wire.mounted.length, 1);
		assert.equal(ui.wire.opened.length, unload ? 0 : 1);
		assert.deepEqual(ui.delays, []);
	}
});

test('a transient registration conflict can recover and a missing Host method has a finite retry budget', async t => {
	let mounts = 0, reads = 0;
	const ui = await mountedClient(t, async () => {
		reads++;
		return Response.json({ updates: [] });
	}, {}, undefined, { mount() { if (!mounts++) throw Error('namespace still unloading'); } });
	ui.mount('conversation.input.dock')();
	await settle();
	assert.equal(ui.wire.active, false);
	await ui.tick(250);
	await settle();
	assert.equal(mounts, 2);
	await ui.wire.frame();
	for (const delay of [250, 1000, 4000, 10000, 10000]) {
		await ui.wire.fail();
		assert.deepEqual(ui.delays, [delay]);
		await ui.tick(delay);
		await settle();
	}
	await ui.wire.fail();
	assert.deepEqual(ui.delays, []);
	assert.equal(reads, 2, 'subscription retries never poll the status API');
	ui.subscriptions.get('plugin-manager/changed')();
	await settle();
	await ui.wire.frame();
	assert.equal(reads, 3);
	assert.equal(mounts, 2);
});

test('changes during a pending read cause one follow-up and cannot flash superseded data', async t => {
	const later = Promise.withResolvers();
	let reads = 0;
	const ui = await mountedClient(t, async () => {
		if (++reads === 2) return later.promise;
		return Response.json({ now: 100, updates: [] });
	});
	const render = ui.mount('conversation.input.dock');
	render();
	await settle();
	await ui.wire.frame();
	for (let i = 0; i < 5; i++) await ui.wire.change();
	assert.equal(reads, 2);
	later.resolve(Response.json({ now: 100, updates: [{ at: 99, changes: ['added'] }] }));
	await settle();
	assert.equal(reads, 3);
	assert.equal(render(), null);
	assert.deepEqual(ui.delays, []);
});

test('an open Dream progress dialog updates its elapsed time locally and stops when the run ends', async t => {
	let reads = 0;
	const run = { runId: 'example', name: 'example', startedAt: Date.now() - 3500, stage: 'reviewing' };
	const ui = await mountedClient(t, async () => {
		reads++;
		return Response.json({ hostInstance: 'one', seq: 1, runs: [run], current: run });
	});
	const render = ui.mount('conversation.composer.dock');
	render();
	await settle();
	findButton(render(), 'example · dreaming').props.onClick({ currentTarget: { getBoundingClientRect: () => ({}) } });
	const progress = descendants(render()).find(node => node.props?.data?.runId === run.runId);
	const dialog = ui.mount();
	dialog(progress);
	assert.deepEqual(ui.delays, [1000]);
	await ui.tick(1000);
	dialog(progress);
	assert.equal(reads, 1);
	dialog({ ...progress, props: { ...progress.props, data: { ...run, endedAt: Date.now() } } });
	assert.deepEqual(ui.delays, []);
});

// Optional integration with the matching Desktop distribution. Neither the Host
// nor the client uses an installed profile, the user's cookies or a model.
if (process.env.DSH_TEST_REAL_PEERS === '1') test('DSH Remote Stream shares the live socket, reconnects and drains on reload',
	{ timeout: 30000 }, async t => {
		const { Context } = await import('@deepseek-ai/cordis');
		const { WebSocket } = await import('ws');
		const { randomBytes } = await import('node:crypto');
		const { setTimeout: delay } = await import('node:timers/promises');
		const { installNotifications } = await import('../lib/notifications.js');
		const dsh = name => import('@deepseek-ai/dsh-' + name);
		async function use(ctx, plugin, config) {
			const fiber = ctx.plugin(plugin, config);
			await fiber.await();
			return fiber;
		}
		const until = check => t.waitFor(() => assert.ok(check()), { timeout: 5000, interval: 10 });
		const host = new Context(), client = new Context();
		t.after(async () => { await client.fiber.dispose(); await host.fiber.dispose(); });
		const secret = randomBytes(32).toString('base64url');
		const headers = { Cookie: 'dsh-desktop-session=' + secret };
		const pending = new Set(), sockets = [];
		host.on('connection/request', async (req, res, next) => {
			pending.add(req);
			try { return await next(); } finally { pending.delete(req); }
		});
		await use(host, (await dsh('host-webserver')).WebServer, { host: '127.0.0.1', port: 0, compression: 'none' });
		const base = 'http://127.0.0.1:' + host.webServer.port + '/';
		for (const name of ['typert-registry', 'api-remote-access', 'client-connection', 'api-gateway', 'api-remotes']) {
			const plugin = await dsh(name);
			await use(host, plugin.default ?? plugin);
		}
		await use(host, await dsh('host-authentication-desktop'), { readSecret: () => secret });
		let notices;
		const install = () => use(host, { name: 'test-memory-host', apply(ctx) { notices = installNotifications(ctx); } });
		const first = await install();
		let reads = 0, completed = 0;
		host.connection.fetch.register({
			path: '/api/project-memory/recent', methods: ['GET'], requestBody: 'buffered',
			fetch: () => Response.json({ updates: [] }),
		});
		await use(client, await dsh('typert-registry/client'));
		(await dsh('client-connection/client')).installConnection(client, {
			interactions: 'answer', location: { hostname: '127.0.0.1' },
			transport: { streamBaseUrl: base, createWebSocket(url) {
				assert.equal(new URL(url).pathname, '/api/remote.mux');
				const socket = new WebSocket(url, { headers });
				sockets.push(socket);
				return socket;
			} },
		});
		await use(client, await dsh('api-gateway/client'));
		await until(() => client.connection.generation.getSnapshot());
		const ui = await use(client, { name: 'test-memory-client', inject: ['remote'], async apply(ctx) {
			const effects = [];
			const { slots } = await browser({
				useState: initial => [initial, () => {}], useRef: current => ({ current }), useEffect: fn => effects.push(fn),
			}, {
				document: new EventTarget(), AbortController, setTimeout, clearTimeout,
				async fetch(url, init) {
					// The opening snapshot can cancel the initial read before
					// it reaches the server. Count attempts at the client.
					const request = ++reads;
					const response = await fetch(base + url, { ...init, headers });
					if (response.ok) completed = Math.max(completed, request);
					return response;
				},
			}, {}, {
				remote: ctx.remote, get: key => ctx.get(key), on: (...args) => ctx.on(...args),
				effect: (...args) => ctx.effect(...args),
			});
			const dock = slots.get('conversation.input.dock').component({
				sessionId: 'fixture', useSession: read => read({ running: false }), useProjection: () => 'fixture', t: key => key,
			});
			dock.type(dock.props);
			for (const effect of effects) ctx.effect(effect);
		} });
		const drained = n => until(() => reads === n && completed === n && !pending.size);
		await drained(2); // First read and stream opening.
		for (let i = 0; i < 20; i++) notices.memory();
		await drained(3);
		assert.equal(sockets.length, 1);
		sockets[0].terminate();
		await drained(4);
		assert.equal(sockets.length, 2);
		const old = notices;
		await first.dispose();
		await install();
		await drained(5);
		old.memory();
		notices.memory();
		await drained(6);
		await ui.dispose();
		assert.equal(client.get('remote:projectMemoryNotifications'), undefined);
		notices.memory();
		await delay(150);
		assert.equal(reads, 6);
		assert.equal(pending.size, 0);
		assert.equal(sockets.length, 2);
		assert.equal(sockets[1].readyState, WebSocket.OPEN);
	});
