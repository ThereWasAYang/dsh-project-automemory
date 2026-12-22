import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { posix } from 'node:path';
import test from 'node:test';
import pkg from '../package.json' with { type: 'json' };

const root = new URL('../', import.meta.url);
const read = file => readFile(new URL(file, root), 'utf8');
const remote = pkg.homepage.split('#')[0] + '/blob/main/';

test('both npm overviews link directly to published guides with matching language, anchors and return paths', async () => {
	const files = (await readdir(new URL('docs/', root))).filter(name => name.endsWith('.md')).map(name => 'docs/' + name);
	const pages = new Map(await Promise.all(['README.md', 'README.en.md', ...files].map(async file => [file, await read(file)])));
	assert.deepEqual(pkg.files.filter(path => path.startsWith('docs/')).sort(), files.sort());
	const chinese = file => file.endsWith('.zh.md') || file === 'README.md';
	for (const [file, source] of pages) {
		const home = file.startsWith('README');
		const linked = new Set();
		// Ignore sample tool calls and Markdown examples inside code spans.
		const prose = source.replace(/```[\s\S]*?```|`[^`\n]*`/gu, '');
		for (const [, href] of prose.matchAll(/\[[^\]\n]+\]\(([^)]+)\)/gu)) {
			if (href.startsWith('https://') && !href.startsWith(remote)) continue;
			if (home) assert.ok(href.startsWith(remote), 'npm needs a GitHub URL for ' + href);
			const [path, anchor] = decodeURIComponent(href).split('#');
			const target = path.startsWith(remote) ? path.slice(remote.length) : posix.join(posix.dirname(file), path);
			if (target === 'LICENSE') continue;
			assert.ok(pages.has(target), file + ' links to a missing file ' + target);
			if (anchor) {
				const headings = [...pages.get(target).matchAll(/^#{1,6} (.+)$/gmu)]
					.map(([, title]) => title.trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M}_ -]/gu, '').replace(/ /gu, '-'));
				assert.ok(headings.includes(anchor), file + ' links to a missing section ' + href);
			}
			linked.add(target);
		}
		if (home) {
			for (const guide of files.filter(name => chinese(name) === chinese(file))) {
				assert.ok(linked.has(guide), file + ' should link to ' + guide);
			}
			assert.ok(linked.has(chinese(file) ? 'README.en.md' : 'README.md'));
		} else {
			assert.ok(linked.has(chinese(file) ? 'README.md' : 'README.en.md'));
			assert.ok(linked.has(file.replace(/(?:\.zh)?\.md$/u, chinese(file) ? '.md' : '.zh.md')));
		}
	}
});

test('documented examples use the actual tool commands and all public settings with matching defaults', async () => {
	const tool = await read('lib/tool.js');
	const commands = /const COMMANDS = \[(.+)\];/u.exec(tool)[1].split(', ').map(value => value.slice(1, -1));
	const patch = await read('cordis.patch.yml');
	const expected = Object.keys(JSON.parse(await read('locale/en.json')).config).sort();
	for (const suffix of ['.zh.md', '.md']) {
		const guide = await read('docs/memory' + suffix);
		const { command, key, text, detail } = JSON.parse(/```json\r?\n([\s\S]+?)```/u.exec(guide)[1]);
		assert.equal(command, 'save');
		assert.ok(key && text && detail);
		const documented = [...guide.matchAll(/^\| `(\w+)` \|/gmu)].map(([, name]) => name);
		assert.deepEqual(documented.sort(), commands.sort());
		const config = await read('docs/configuration' + suffix);
		const sample = /```yaml\r?\n([\s\S]+?)```/u.exec(config)[1];
		const entries = [...sample.matchAll(/^ {4}(\w+): (.+)$/gmu)];
		assert.deepEqual(entries.map(([, key]) => key).sort(), expected);
		for (const [, key, value] of entries) {
			if (key === 'projectRootMarkers') {
				assert.equal(value, "['.git']");
				assert.match(patch, /projectRootMarkers:\s+- \.git/u);
			} else assert.ok(patch.includes(key + ': ' + value), key);
		}
	}
});
