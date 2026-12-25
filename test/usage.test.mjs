import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, readFile, readdir, rm, truncate, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createUsageLedger, normalizeUsage } from '../lib/usage.js';
import { createExtractionUsage } from '../lib/extraction-usage.js';

const full = { inputTokens: 80, cacheReadTokens: 20, cacheWriteTokens: 100, outputTokens: 30, reasoningTokens: 10, totalTokens: 230 };
test('final provider totals, split coverage and absent usage are different', () => {
	assert.deepEqual(normalizeUsage(full), { quality: 'complete', input: 200, output: 30, total: 230, cacheRead: 20, pairedInput: 200 });
	assert.deepEqual(normalizeUsage({ inputTokens: 200, outputTokens: 2, totalTokens: 502 }),
		{ quality: 'complete', input: 500, output: 2, total: 502 });
	assert.deepEqual(normalizeUsage({ totalTokens: 0 }), { quality: 'totalOnly', total: 0 });
	for (const invalid of [{ totalTokens: 229 }, { totalTokens: 231 }, { inputTokens: -1 }, { cacheReadTokens: 0.1 },
		{ outputTokens: null }, { reasoningTokens: 31 }]) assert.equal(normalizeUsage({ ...full, ...invalid }).quality, 'partial');
	assert.equal(normalizeUsage(full, { finished: false }).quality, 'partial');
	assert.equal(normalizeUsage(undefined).quality, 'unknown');
});

async function fixture(t) {
	const root = await mkdtemp(join(tmpdir(), 'usage-'));
	const rows = [{ id: 'secret-a', title: 'same' }, { id: 'secret-b', title: 'same' }, { id: 'quiet', title: 'empty' }];
	const time = { value: Date.parse('2026-01-01T23:59:59.900Z') };
	const config = { now: () => time.value, registry: () => rows };
	const ledger = createUsageLedger(root, config);
	t.after(async () => { await ledger.flush(); await rm(root, { recursive: true, force: true }); });
	return { root, rows, time, ledger, config };
}

test('four rolling windows share one dispatch clock, private workspace refs and a weighted cache denominator', async t => {
	const { root, rows, time, ledger, config } = await fixture(t);
	const usage = createExtractionUsage(ledger);
	const a = { ownerKey: 'ws:secret-a', purpose: 'memory', operation: 'extract' };
	const b = { ownerKey: 'ws:secret-b', purpose: 'dream', operation: 'verify', trigger: 'manual' };
	const end = usage.begin('session-id', a);
	const dream = usage.begin('session-id', b);
	const finish = usage.begin('session-id', { ...a, ownerKey: '/private/path' });
	assert.equal(usage.snapshot('session-id').calls, 2);
	time.value += 200;
	const pending = await ledger.query();
	assert.equal(pending.byPurpose.all.pending, 3);
	dream(full);
	dream(full);
	end({ inputTokens: 100, outputTokens: 1, totalTokens: 101 });
	finish({ totalTokens: 50 });
	usage.begin('session-id', a)(full, { finished: false });
	usage.begin('session-id', b)();
	time.value++;
	await ledger.flush();
	const restarted = createUsageLedger(root, config);
	for (const [window, size] of [['1h', 12], ['24h', 12], ['7d', 14], ['30d', 15]]) {
		const view = await restarted.query({ window });
		assert.equal(view.buckets.length, size);
		assert.equal(view.byPurpose.all.total, 381);
		assert.equal(view.byPurpose.all.unsplit, 50);
		assert.equal(view.byPurpose.all.calls, 5);
		assert.equal(view.byPurpose.all.partial, 1);
		assert.equal(view.byPurpose.all.unknown, 1);
		assert.equal(view.byPurpose.all.hitRate, 20 / 300);
		assert.equal(view.byWorkspace.length, 3);
		assert.equal(view.buckets.reduce((n, bucket) => n + bucket.all.total, 0), 381);
		assert.equal(view.workspaces.length, 3);
		assert.notEqual(view.workspaces[0].suffix, view.workspaces[1].suffix);
		assert.equal(view.gaps, false);
		time.value++;
		for (const row of view.byWorkspace) {
			const selected = await restarted.query({ window, snapshot: view.snapshot, workspace: row.ref });
			assert.equal(selected.asOf, view.asOf);
			assert.deepEqual(selected.byPurpose.all, row.all);
		}
	}
	const old = await restarted.query();
	rows[0].title = 'renamed';
	await assert.rejects(restarted.query({ snapshot: old.snapshot }), { reason: 'snapshot-expired' });
	assert.equal((await restarted.query()).workspaces[0].name, 'renamed');
	rows.shift();
	await assert.rejects(restarted.query({ workspace: old.workspaces[0].ref }), { status: 403 });
	const filtered = await restarted.query();
	assert.equal(filtered.byPurpose.all.total, 280);
	assert.equal(filtered.gaps, true);
	assert.equal(JSON.stringify(filtered).includes('secret-'), false);
	const dir = join(root, '.project-memory', 'usage', 'v1', '2026-01-01');
	for (const file of await readdir(dir)) {
		if (!file.endsWith('.ndjson')) continue;
		const content = await readFile(join(dir, file), 'utf8');
		assert.doesNotMatch(content, /secret-|private\/path|session-id|same/);
		await appendFile(join(dir, file), content + 'broken\n{"v":');
	}
	assert.equal((await restarted.query()).byPurpose.all.total, 280);
});

test('windows are half open, stale pending calls age out, a missing report is not free', async t => {
	const { ledger, time } = await fixture(t);
	const meta = { ownerKey: 'ws:secret-a', timeoutMs: 50, operation: 'save' };
	ledger.begin(meta)();
	assert.equal((await ledger.query({ window: '1h' })).byPurpose.all.calls, 0);
	time.value++;
	ledger.begin(meta);
	time.value += 3599999;
	let data = await ledger.query({ window: '1h' });
	assert.equal(data.byPurpose.all.calls, 2);
	assert.equal(data.byPurpose.all.unknown, 2);
	assert.equal(data.byPurpose.all.total, null);
	time.value++;
	data = await ledger.query({ window: '1h' });
	assert.equal(data.byPurpose.all.calls, 1);
	await assert.rejects(ledger.query({ window: '1d' }), { status: 400 });
});

test('only a confirmed registry deletion aggregates anonymous usage across restarts', async t => {
	const { root, ledger, config, time, rows } = await fixture(t);
	for (const row of rows.slice(0, 2)) ledger.begin({ ownerKey: 'ws:' + row.id, operation: 'save' })(full);
	await ledger.flush();
	time.value++;
	const { snapshot, workspaces } = await ledger.query();
	rows.shift();
	const hidden = await ledger.query();
	assert.equal(hidden.byWorkspace.length, 1);
	assert.equal(hidden.byPurpose.all.total, 230);
	assert.ok(hidden.gaps);
	await ledger.deletion('ws:secret-a');
	const next = createUsageLedger(root, config);
	const result = await next.query();
	assert.equal(result.byPurpose.all.total, 460);
	assert.equal(result.byWorkspace.find(row => row.ref === 'removed').all.total, 230);
	assert.ok(!result.workspaces.some(row => row.ref === 'removed'));
	assert.equal(result.gaps, false);
	await assert.rejects(next.query({ workspace: 'removed' }), { status: 403 });
	await assert.rejects(ledger.query({ snapshot, workspace: workspaces[0].ref }), { status: 403 });
	assert.doesNotMatch(await readFile(join(root, '.project-memory', 'removed-v1.json'), 'utf8'), /secret-|same/);
	rows.push({ id: 'secret-c', title: 'same' });
	assert.equal((await next.query({ workspace: next.workspaceRef('ws:secret-c') })).byPurpose.all.calls, 0);
});

test('a write cap or backoff does not block existing history and pending events survive a transient failure', async t => {
	const { root, ledger, config, time } = await fixture(t);
	const meta = { ownerKey: 'ws:secret-a', operation: 'extract' };
	ledger.begin(meta)(full);
	await ledger.close();
	const dir = join(root, '.project-memory', 'usage', 'v1', '2026-01-01');
	const path = join(dir, '2147483647-' + randomUUID() + '-1.ndjson');
	await writeFile(path, '', { mode: 0o600 });
	await truncate(path, 128 * 1024 * 1024);
	time.value++;
	const restarted = createUsageLedger(root, config);
	const blocked = await restarted.query();
	assert.equal(blocked.byPurpose.all.total, 230);
	assert.ok(blocked.gaps);
	await assert.rejects(restarted.ready(), /usage full/u);
	restarted.begin(meta)(full);
	restarted.begin(meta)(full);
	await restarted.flush();
	time.value++;
	assert.equal((await restarted.query()).byPurpose.all.total, 690);
	await rm(path);
	await assert.rejects(restarted.ready(), /usage unavailable/u);
	time.value += 30001;
	await restarted.flush();
	await restarted.close();
	const after = await createUsageLedger(root, config).query();
	assert.equal(after.byPurpose.all.total, 690);
	assert.equal(after.gaps, false);
});

test('unclean shutdown flags the suspect day, closed expired shards are pruned without touching unrelated files', async t => {
	const { root, ledger, config, time } = await fixture(t);
	ledger.begin({ ownerKey: 'ws:secret-a', operation: 'save' })(full);
	await ledger.close();
	const dir = join(root, '.project-memory', 'usage', 'v1');
	const daily = join(dir, '2026-01-01'), writer = randomUUID();
	assert.ok(!(await readdir(daily)).some(name => name.endsWith('.active')));
	await writeFile(join(daily, '2147483647-' + writer + '.active'), writer, { mode: 0o600 });
	time.value++;
	const next = createUsageLedger(root, config);
	assert.ok((await next.query()).gaps);
	time.value += 2 * 86400000;
	assert.equal((await next.query({ window: '1h' })).gaps, false);
	const expired = join(dir, '2025-03-18');
	await mkdir(expired, { mode: 0o700 });
	await writeFile(join(expired, '2147483647-' + writer + '-1.ndjson'), '', { mode: 0o600 });
	await next.ready();
	await assert.rejects(readdir(expired), { code: 'ENOENT' });
	await next.close();
});

test('DSH uncached input never double counts cache hits or pairs a missing breakdown', () => {
	assert.equal(normalizeUsage({ inputTokens: 100, cacheReadTokens: 20, totalTokens: 110, outputTokens: 10 }).quality, 'partial');
	assert.equal(normalizeUsage({ inputTokens: 80, cacheReadTokens: 20, totalTokens: 110, outputTokens: 10 }).pairedInput, 100);
	assert.equal(normalizeUsage({ totalTokens: 110, outputTokens: 10 }).cacheRead, undefined);
	assert.equal(normalizeUsage({ inputTokens: 100, outputTokens: 10 }).cacheRead, undefined);
	assert.equal(normalizeUsage({ totalTokens: 110, inputTokens: 100, outputTokens: 10 }).cacheRead, 0);
});
