import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs, { readdir, readFile, writeFile, unlink } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { comparison, createDreamSchedule, dueIn, IDLE, INTERVAL, settle } from '../lib/dream-schedule.js';
import { publishText } from '../lib/filesystem.js';
import { fixture, signal } from '../fixtures/v09/workspace.js';

const before = 'b'.repeat(64), after = 'c'.repeat(64), key = 'ws:w1';
function begin(state, at, trigger = 'auto') {
	state.active = { identity: 'identity', trigger, startedAt: at, runId: randomUUID() };
}
test('automatic interval and change gates are independent, manual and failed runs still advance the clock', () => {
	const state = { history: [], baseline: { kind: 'never' }, failures: 0 };
	assert.equal(dueIn(state, 0, IDLE - 1), 1);
	assert.equal(dueIn(state, 0, IDLE), 0);
	assert.equal(comparison(state, 'identity', before), 'first');
	begin(state, 0);
	settle(state, { at: 10, outcome: 'interrupted' });
	assert.equal(comparison(state, 'identity', before), 'first');
	begin(state, 11, 'manual');
	settle(state, { at: 22, outcome: 'completed', result: { afterDigest: before } });
	assert.equal(comparison(state, 'identity', before), 'unchanged');
	assert.equal(comparison(state, 'new identity', before), 'unknown');
	assert.equal(dueIn(state, 21 + INTERVAL, IDLE + 99), 1);
	assert.equal(dueIn(state, 22 + INTERVAL, IDLE), 0);
	assert.equal(dueIn(state, 23 + INTERVAL, IDLE - 1), 1);
	for (const outcome of ['interrupted', 'failed', 'failed']) {
		begin(state, state.lastEndedAt + INTERVAL);
		settle(state, { at: state.active.startedAt + 5, outcome });
		assert.equal(comparison(state, 'identity', after), 'changed');
		assert.equal(comparison(state, 'identity', before), 'unchanged');
		assert.equal(state.baseline.completedAt, 22);
	}
	assert.equal(state.retryAt, state.lastEndedAt + 2 * INTERVAL);
	begin(state, state.lastEndedAt + 20, 'manual');
	settle(state, { at: state.active.startedAt + 20, outcome: 'completed', result: { afterDigest: after } });
	assert.equal(state.failures, 2);
	assert.equal(comparison(state, 'identity', after), 'unchanged');
});

for (const published of [false, true]) test('crash settlement consumes the slot and uses only a matching commit receipt ' + published, async t => {
	const { home, loc } = await fixture(t);
	let now = Date.now();
	const first = createDreamSchedule(home, { now: () => now });
	const s = await first.recover(key, {}, signal);
	const runId = randomUUID();
	await first.start(key, { runId, rev: s.rev, trigger: 'auto', identity: loc.identity, startedAt: now }, signal);
	const prepared = { afterDigest: after, afterRevision: 4, groups: [] };
	await first.renew(key, runId, signal, prepared);
	await first.close();
	const dir = join(home, '.project-memory', 'schedule', 'v1');
	const path = join(dir, (await readdir(dir))[0], 'schedule.json');
	const data = JSON.parse(await readFile(path));
	data.active.pid = 2147483647;
	await writeFile(path, JSON.stringify(data));
	now += 200000;
	const second = createDreamSchedule(home, { now: () => now });
	const result = await second.recover(key, { dream: { lastPublished: { runId: published ? runId : randomUUID(), ...prepared } } }, signal);
	assert.equal(result.active, undefined);
	assert.equal(result.nextAutoAt, now + INTERVAL);
	assert.equal(result.history[0].outcome, published ? 'completed' : 'interrupted');
	assert.equal(result.baseline.digest, published ? after : undefined);
	await second.close();
	await unlink(path);
	const third = createDreamSchedule(home, { now: () => now });
	const restored = await third.recover(key, {}, signal);
	assert.equal(restored.baseline.kind, 'unknown');
	assert.equal(restored.nextAutoAt, now + INTERVAL);
	await third.close();
});

test('a status read reopens a replaced schedule without accepting unlinked or multiply linked files', async t => {
	const { home } = await fixture(t);
	const schedule = createDreamSchedule(home);
	const state = await schedule.recover(key, {}, signal);
	const dir = join(home, '.project-memory', 'schedule', 'v1');
	const path = join(dir, (await readdir(dir))[0], 'schedule.json');
	const lstat = fs.lstat;
	let links = 1n, inspections = 0;
	const mock = t.mock.method(fs, 'lstat', async (file, options) => {
		const info = await lstat(file, options);
		if (file !== path || !options?.bigint) return info;
		if (++inspections === 1) {
			// Darwin can finish lstat on the old inode just after rename.
			await publishText(path, JSON.stringify({ ...state, rev: state.rev + 1 }));
			info.nlink = 0n;
		} else if (links !== 1n) info.nlink = links;
		return info;
	});
	syncBuiltinESMExports();
	try {
		assert.equal((await schedule.peek(key)).rev, state.rev + 1);
		links = 0n;
		await assert.rejects(schedule.peek(key), /concurrent change/u);
		links = 2n;
		await assert.rejects(schedule.peek(key), /unsafe private file/u);
	} finally {
		mock.mock.restore();
		syncBuiltinESMExports();
		await schedule.close();
	}
});

test('second instance can visit another library, never an active one, and lease expiry never gives stale authority', async t => {
	const { home, loc } = await fixture(t);
	let now = Date.now();
	const a = createDreamSchedule(home, { now: () => now }), b = createDreamSchedule(home, { now: () => now });
	const { rev } = await a.recover(key, {}, signal);
	const runId = randomUUID();
	await a.start(key, { runId, rev, trigger: 'manual', identity: loc.identity, startedAt: now }, signal);
	await b.register('ws:other');
	await a.verify(key, runId);
	await b.register(key);
	await assert.rejects(a.verify(key, runId), /other-host/u);
	await assert.rejects(b.recover(key, {}, signal), /other-host/u);
	await b.close();
	now += 30001;
	await assert.rejects(a.verify(key, runId), /lease/u);
	await a.finish(key, runId, { at: now, outcome: 'interrupted' });
	await a.finish(key, runId, { at: now + 1, outcome: 'interrupted' });
	assert.equal((await a.peek(key)).history.length, 1);
	await a.close();
});

test('a clean plugin unload with an abandoned active record cannot lock its own PID out', async t => {
	const { home, loc } = await fixture(t);
	const first = createDreamSchedule(home), second = createDreamSchedule(home);
	const s = await first.recover(key, {}, signal);
	const runId = randomUUID();
	await first.start(key, { runId, rev: s.rev, trigger: 'manual', identity: loc.identity, startedAt: Date.now() }, signal);
	await assert.rejects(second.recover(key, {}, signal), /other-host/u);
	await first.close();
	const state = await second.recover(key, {}, signal);
	assert.equal(state.active, undefined);
	assert.equal(state.history[0].outcome, 'interrupted');
	assert.equal(state.history[0].runId, runId);
	await second.close();
});

test('a malformed decision rotates only a retry cursor and later no-ops preserve restorable history', () => {
	const state = { history: [], baseline: { kind: 'never' }, failures: 0 };
	begin(state, 0);
	settle(state, { at: 1, outcome: 'failed', reason: 'response', failedCursor: 'row1' });
	assert.equal(state.failedCursor, 'row1');
	assert.equal(state.cursor, undefined);
	assert.equal(state.baseline.kind, 'never');
	begin(state, 2);
	const runId = state.active.runId;
	settle(state, { at: 3, outcome: 'completed', result: { afterDigest: after, groups: [{ groupId: randomUUID() }] } });
	assert.equal(state.failedCursor, undefined);
	for (let i = 0; i < 140; i++) {
		begin(state, i + 4, 'manual');
		settle(state, { at: i + 5, outcome: 'completed', result: { afterDigest: after, groups: [] } });
	}
	assert.ok(state.history.some(row => row.runId === runId));
	assert.equal(state.history.length, 129);
});
