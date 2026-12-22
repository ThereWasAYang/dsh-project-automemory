/** npm supplies npm_execpath on macOS, Windows and Linux. Spawning its
 * JS entry avoids a shell and the platform-specific npm and npm.cmd shims. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import pkg from '../package.json' with { type: 'json' };

const root = new URL('../', import.meta.url);
const expected = new Set([
	'package.json',
	'LICENSE',
	'icon.svg',
	'cordis.patch.yml',
	'README.md',
	'README.en.md',
	'locale/zh.json',
	'locale/en.json',
]);
for (const name of ['CHANGELOG', 'installation', 'memory', 'configuration', 'extraction', 'development']) {
	for (const suffix of ['.md', '.zh.md']) expected.add('docs/' + name + suffix);
}

// Include only modules reachable from one of the two public entry points,
// accounting for the isolated regular expression worker as well.
function follow(path) {
	if (expected.has(path)) return;
	assert.match(path, /^(?:index|lib\/[a-z-]+)\.js$/u);
	expected.add(path);
	const body = readFileSync(new URL(path, root), 'utf8');
	for (const match of body.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\bnew\s+URL\s*\(\s*)['"](\.\.?\/[^'"]+\.js)['"]/gu)) {
		follow(posix.join(posix.dirname(path), match[1]));
	}
}
follow('index.js');
follow('lib/client.js');
assert.ok(expected.has('lib/search-worker.js'));
assert.deepEqual(['package.json', ...pkg.files].sort(), [...expected].sort(), 'Check the explicit package allowlist.');
assert.ok(process.env.npm_execpath, 'Use npm run check:pack.');
const [dry] = JSON.parse(
	execFileSync(process.execPath, [process.env.npm_execpath, 'pack', '--dry-run', '--ignore-scripts', '--json'], {
		cwd: root,
		encoding: 'utf8',
	})
);
assert.equal(dry.version, pkg.version);
assert.deepEqual(dry.files.map((file) => file.path).sort(), [...expected].sort(), 'Unexpected or missing npm files.');
console.log(dry.id + ' · ' + expected.size + ' files · verified entry points, worker, locales and published guides.');
