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
	const ref = { current: 0 };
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
	data.updates.push({ turn: 5, changes: ['automatic'], at: ref.current + 1 });
	await listeners.get('visibilitychange')();
	assert.equal(footer(5), null);
	assert.match(JSON.stringify(dock.type(dock.props)), /已替换冲突的自动记忆/u);
	for (const cleanup of cleanups) cleanup?.();
	assert.equal(listeners.size, 0);
	assert.equal(footer(4), null);
});
