/** Smoke-test the published browser entry against the DSH module and slot contracts. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import pkg from '../package.json' with { type: 'json' };

test('the browser entry contributes a localized section after background jobs and resets it on project changes', async () => {
	assert.equal(pkg.dsh.client.platform, 'web');
	const file = new URL('../' + pkg.exports['./client'], import.meta.url);
	let entry, options, Section, dictionaries;
	const loader = { load: value => { entry = value; } };
	runInNewContext(await readFile(file, 'utf8'), { window: { __ModuleLoader__: loader } });
	assert.equal(entry.id, pkg.name);
	const plugin = entry.factory(id => {
		if (id === 'react') return { createElement: (type, props) => ({ type, props }) };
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
			inject: (name, fn) => { assert.equal(name, 'conversation.session.panel.section'); fn(); },
			register: (registration, component) => { options = registration; Section = component; },
		},
	});
	assert.equal(options.name, 'conversation.session.panel.section');
	assert.equal(options.id, 'project-memory');
	assert.ok(options.order > 300);
	assert.equal(options.label(), '最近提取的记忆');
	language = 'en';
	assert.equal(options.label(), 'Recent automatic memories');
	assert.deepEqual(Object.keys(dictionaries.en).sort(), Object.keys(dictionaries.zh).sort());
	const key = (sessionId, cwd) => Section({
		sessionId, useSession: select => select({ running: false }),
		useProjection: name => { assert.equal(name, 'workingDirectory'); return cwd; },
	}).props.key;
	assert.notEqual(key('session', 'one'), key('session', 'two'));
	assert.notEqual(key('first', 'one'), key('second', 'one'));
});
