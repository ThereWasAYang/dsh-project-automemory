import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { indexNotes, removeNotes } from '../lib/memory-index.js';
import { saveNote } from '../lib/save.js';
import { insertInMemoryFile } from '../lib/store.js';

const file = 'MEMORY.md';
const notes = text => indexNotes(text, file).reverse();

test('code spans and inline comments preserve surrounding notes and exact ranges', () => {
	const lines = [
		'- 保留 `<!-- dsh-project-automemory:v1 -->` 标记',
		'- Use pnpm <!-- updated -->',
		'- Write ``<!--`` here',
		'<!-- a --> <!-- b',
		'- private',
		'--> - visible after comment',
		'- Later <!-- hidden --> fact <!-- another -->',
		'- Last',
	];
	const markdown = '\uFEFF' + lines.join('\r\n');
	const items = notes(markdown);
	assert.deepEqual(items.map(n => n.text), [
		'保留 `<!-- dsh-project-automemory:v1 -->` 标记', 'Use pnpm', 'Write ``<!--`` here',
		'visible after comment', 'Later  fact', 'Last',
	]);
	assert.equal(items[0].start, 1);
	assert.equal(markdown.slice(items[1].start, items[1].end), lines[1] + '\r\n');
	assert.throws(() => removeNotes(markdown, [items[1]]), /Invalid note range/u);
	assert.equal(removeNotes(markdown, [items[0], items.at(-1)]), '\uFEFF' + lines.slice(1, -1).join('\r\n') + '\r\n');
});

test('valid fences hide examples but a line beginning with inline triple backticks stays visible', () => {
	const markdown = [
		'```pnpm test``` 运行测试',
		'- Keep this.',
		'````js',
		'- not a note',
		'```',
		'- still code',
		'````',
		'~~~js', '- hidden', '~~~~',
		'- **Package manager:** pnpm',
		'- **测试：** node --test',
		'- **Legacy**: retained',
	].join('\n');
	assert.deepEqual(notes(markdown).map(n => [n.key, n.text]), [
		[file, '```pnpm test``` 运行测试'], [file, 'Keep this.'],
		['Package manager', 'pnpm'], ['测试', 'node --test'], ['Legacy', 'retained'],
	]);
});

test('standalone indented code cannot start or close a fence and hide the rest of the index', () => {
	for (const indent of ['    ', '\t', '  \t']) {
		for (const marker of ['```', '~~~']) {
			const markdown = [
				'Fence example:', '', indent + marker + 'json', '', '- **Package manager**: pnpm',
				marker, indent + marker, '- hidden', marker, '- Last',
			].join('\n');
			assert.deepEqual(notes(markdown).map(n => n.text), ['Fence example:', 'pnpm', 'Last']);
		}
	}
});

test('list parents with indented fences, headings and intervening comments remain protected', () => {
	for (const body of [
		'  ```js\n  - hidden\n  ```', '\n    ~~~\n    - hidden\n    ~~~',
		'  ## Details\n  - Child', '\n<!-- comment -->\n\n  - Child',
		'\n    ```json\n    - hidden\n', '\n  Second paragraph.\n',
	]) {
		const markdown = '- Parent\n' + body + '\n- Last';
		const items = notes(markdown);
		assert.equal(items[0].protectedBlock, true, body);
		assert.equal(items.at(-1).text, 'Last', body);
		assert.equal(items.at(-1).key, file, body);
		assert.equal(items.at(-1).protectedBlock, false, body);
		assert.equal(items.some(n => n.text === 'hidden'), false, body);
		assert.throws(() => removeNotes(markdown, [items[0]]), /Invalid note/u);
	}
});

test('Setext headings and loose nested lists cannot leave orphan markup after a removal', () => {
	const markdown = 'Build\r\n---\r\n- Parent\r\n\r\n  - Child\r\n- Top\r\n\r\nDeploy\r\n===\r\n1. More\r\n\r\n\r\n   1. Details\r\n';
	const items = notes(markdown);
	assert.deepEqual(items.map(n => [n.key, n.text, n.protectedBlock]), [
		['Build', 'Parent', true], ['Build', 'Child', true], ['Build', 'Top', false],
		['Deploy', 'More', true], ['Deploy', 'Details', true],
	]);
	for (const item of items.filter(n => n.protectedBlock)) {
		assert.throws(() => removeNotes(markdown, [item]), /Invalid note range/u);
	}
	assert.equal(removeNotes(markdown, [items[2]]), markdown.replace('- Top\r\n', ''));
});

test('technical authentication headings survive projection without exposing literal credentials', () => {
	const markdown = [
		'- **Token**: 存在 HttpOnly cookie', '- **密码:** 使用 Argon2id 哈希',
		'- **token**: private-value', '- **密码：** xyz', '- **API key**: process.env.API_KEY',
		'## password = hidden', '- private', '## Safe', '- Ordinary note',
	].join('\n');
	assert.deepEqual(notes(markdown).map(n => n.key), ['Token', '密码', 'API key', 'Safe']);
});

test('pipes in ordinary list items do not protect them as tables or expose sensitive links', () => {
	const table = '| Column | Type |\n| --- | --- |\n| qty | int |\n';
	const markdown = '- **ci**: test || build\n- **env**: a | b | c\n- **regex**: (foo|bar|baz)\n\n' + table;
	const items = notes(markdown);
	assert.deepEqual(items.map(n => n.protectedBlock), [false, false, false, true]);
	assert.equal(removeNotes(markdown, items.slice(0, 3)), '\n' + table);
	const link = label => ' [details](topics/auto-' + label + '-' + 'a'.repeat(24) + '.md)';
	assert.equal(notes('- **ci**: test' + link('sk-build')).length, 1);
	assert.equal(notes('- **ci**: test' + link('sk-reallyprivatevalue')).length, 0);
	assert.equal(notes('- **ci**: token=private' + link('sk-build')).length, 0);
});

test('manual edits and save hand off exact revisions in order while the directory lock is still held', async context => {
	const dir = await mkdtemp(join(tmpdir(), 'dsh-order-'));
	context.after(() => rm(dir, { recursive: true, force: true }));
	const path = join(dir, file);
	const config = { indexFile: file, maxSourceBytes: 4096, maxAutoMemoryBytes: 4096 };
	await writeFile(path, '- old\n');
	const observed = [];
	async function observe(edit, name) {
		assert.equal(name, file);
		assert.equal(await readFile(path, 'utf8'), edit.after);
		const markers = await readdir(join(dir, '.dsh-automemory.lock'));
		assert.ok(markers.some(name => name.startsWith(process.pid + '-')));
		observed.push(edit);
	}
	await Promise.all([
		insertInMemoryFile(dir, file, 0, '- manual', observe),
		saveNote(dir, config, { key: 'ci', text: 'Run tests' }, undefined, observe),
	]);
	assert.equal(observed.length, 2);
	assert.equal(observed[0].before, '- old\n');
	assert.equal(observed[0].after, observed[1].before);
	assert.equal(observed[1].after, await readFile(path, 'utf8'));
});

test('line insertion preserves BOM, normalizes only inserted line endings, and reports exact edit bounds', async context => {
	const dir = await mkdtemp(join(tmpdir(), 'dsh-lines-'));
	context.after(() => rm(dir, { recursive: true, force: true }));
	const path = join(dir, file);
	for (const [before, at, text, expected, inserted] of [
		['\uFEFFold\r\n', 0, 'new\n', '\uFEFFnew\r\nold\r\n', 'new\r\n'],
		['\uFEFFone\r\ntwo', 1, 'new\nmore\r\n', '\uFEFFone\r\nnew\r\nmore\r\ntwo', 'new\r\nmore\r\n'],
		['one\ntwo\n', 1, 'a\r\nb\r\n', 'one\na\nb\ntwo\n', 'a\nb\n'],
		['one\r\ntwo\r\n', 2, 'end\n', 'one\r\ntwo\r\nend\r\n', 'end\r\n'],
		['one\r\ntwo', 2, 'end', 'one\r\ntwo\r\nend', 'end'],
		['\uFEFF', 0, 'first\n', '\uFEFFfirst\n', 'first\n'],
		['', 0, 'first', 'first', 'first'],
		['old\n', 0, 'new\n\n', 'new\n\nold\n', 'new\n\n'],
	]) {
		await writeFile(path, before);
		let edit;
		await insertInMemoryFile(dir, file, at, text, value => { edit = value; });
		assert.equal(await readFile(path, 'utf8'), expected);
		assert.equal(edit.after.slice(edit.start, edit.start + edit.length), inserted);
		assert.ok(indexNotes(edit.after, file, edit).some(item => item.start === edit.start));
	}
});
