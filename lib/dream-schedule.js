/** Crash-resilient run registration, independent of both memory and analytics.
 * The lock protects a single metadata replacement, never an entire model call. */
import { randomUUID } from 'node:crypto';
import { readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { opaqueId } from './dream-state.js';
import { publishText, statIfPresent, withDirectoryLock } from './filesystem.js';
import { alive, metadata, privateBytes } from './private.js';
import { digest, invalid } from './transactions.js';

export const IDLE = 600000, INTERVAL = 43200000, DURATION = 180000;
const LEASE = 30000;
const MAX = 512 * 1024;
const initial = () => ({ version: 1, rev: 0, baseline: { kind: 'never' }, history: [], failures: 0 });
const current = value => Number.isSafeInteger(value) && value >= 0;
const validHash = value => /^[a-f0-9]{64}$/u.test(value);
const delayUntil = state => Math.max(state.nextAutoAt ?? 0, state.retryAt ?? 0);
const saveOptions = { durable: true };
// Shared with a freshly loaded copy of this same plugin. Never unlink an
// unknown live peer, even if it shares the process (e.g. a worker thread).
const retiredHosts = globalThis[Symbol.for('dsh-project-automemory.retiredHosts')] ??= new Set();

export function dueIn(state, wall, elapsed) {
	return Math.max(IDLE - elapsed, delayUntil(state) - wall, 0);
}

export function comparison(state, identity, memoryDigest) {
	const previous = state.baseline;
	if (previous?.kind === 'never') return 'first';
	if (!previous || previous.kind !== 'known' || previous.format !== 'formal-v1' ||
		!validHash(previous.digest) || identity !== previous.identity) return 'unknown';
	return previous.digest === memoryDigest ? 'unchanged' : 'changed';
}

export function settle(state, { at, outcome, result, usage, reason, failedCursor }) {
	const { active } = state;
	const end = Math.max(state.lastEndedAt ?? 0, active.startedAt, at);
	const completed = outcome === 'completed';
	const entry = { runId: active.runId, trigger: active.trigger, startedAt: active.startedAt,
		endedAt: end, outcome, reason, groups: completed ? result.groups ?? [] : [], usage };
	// Frequent manual no-ops must not push restorable groups out of history.
	const history = [entry, ...state.history];
	state.history = [...history.slice(0, 128), ...history.slice(128).filter(row =>
		row.groups?.length && row.endedAt + 30 * 86400000 > end).slice(0, 64)];
	state.lastEndedAt = end;
	state.nextAutoAt = end + INTERVAL;
	if (completed) {
		if (!validHash(result.afterDigest)) invalid('recovery');
		state.baseline = { kind: 'known', format: 'formal-v1', identity: active.identity, digest: result.afterDigest, completedAt: end };
		state.cursor = result.cursor;
		state.observations = result.observations;
		delete state.failedCursor;
	} else if (outcome === 'failed' && reason === 'response' && failedCursor) {
		// Never treat malformed output as a successful decision. Rotate only
		// the next starting point. The baseline and regular cursor stay intact.
		state.failedCursor = failedCursor;
	}
	if (active.trigger === 'auto') {
		if (completed) { state.failures = 0; delete state.retryAt; }
		if (outcome === 'failed' && ++state.failures >= 2) state.retryAt = end + 2 * INTERVAL;
	}
	delete state.active;
}

async function read(dir, name, limit = MAX) {
	const file = join(dir, name);
	if (!await statIfPresent(file)) return;
	try { return JSON.parse(await privateBytes(file, limit)); }
	catch (error) {
		// An atomic metadata replacement during a concurrent status read.
		// Validate the next file from scratch, never combine two versions.
		if (error.message !== 'concurrent change' && !error.message.includes('changed while opening')) throw error;
		return JSON.parse(await privateBytes(file, limit));
	}
}
async function save(dir, state, signal, verify) {
	state.rev++;
	const raw = JSON.stringify(state);
	if (Buffer.byteLength(raw) > MAX) invalid('capacity');
	await publishText(join(dir, 'schedule.json'), raw, { ...saveOptions, signal, verify });
}

export function createDreamSchedule(home, { now = Date.now } = {}) {
	const instance = randomUUID(), own = `host-${process.pid}-${instance}`;
	const dirs = new Map();
	let closing = false;
	async function directory(key) {
		if (!key?.startsWith('ws:')) invalid();
		return metadata(home, 'schedule', 'v1', digest(['workspace', key]));
	}

	async function register(key) {
		if (closing) invalid();
		if (!dirs.has(key)) {
			const promise = (async () => {
				const dir = await directory(key);
				if (closing) invalid();
				await publishText(join(dir, own), instance, { exclusive: true });
				return dir;
			})();
			dirs.set(key, promise);
			promise.catch(() => { if (dirs.get(key) === promise) dirs.delete(key); });
		}
		return dirs.get(key);
	}

	async function exclusive(dir) {
		const names = await readdir(dir);
		if (closing || !names.includes(own)) invalid('other-host');
		for (const name of names) {
			if (!name.startsWith('host-') || name === own) continue;
			const match = /^host-(\d+)-(.+)$/u.exec(name);
			if (!match || !opaqueId(match[2]) || (alive(Number(match[1])) && !retiredHosts.has(name))) invalid('other-host');
			const path = join(dir, name);
			if ((await privateBytes(path, 40)).toString() !== match[2]) invalid('other-host');
			await unlink(path);
			retiredHosts.delete(name);
		}
	}

	async function load(dir) {
		const data = await read(dir, 'schedule.json');
		if (!data) {
			const state = initial();
			if (await statIfPresent(join(dir, 'registered'))) {
				state.baseline = { kind: 'unknown' };
				state.nextAutoAt = now() + INTERVAL;
			}
			return state;
		}
		if (data.version !== 1 || !current(data.rev) || !Array.isArray(data.history) || !current(data.failures)
			|| (data.active && (!opaqueId(data.active.runId) || !current(data.active.startedAt) || !opaqueId(data.active.instance)))
			|| (data.lastEndedAt !== undefined && (!current(data.lastEndedAt) || data.lastEndedAt + INTERVAL !== data.nextAutoAt))
			|| ![data.nextAutoAt, data.retryAt].every(value => value === undefined || current(value))) invalid('recovery');
		return data;
	}

	// Menu/history reads never register the caller as a writer, settle a run
	// or query conversation history. The action token includes this revision.
	async function peek(key) { return load(await directory(key)); }

	async function transition(key, signal, action, verify) {
		const dir = await register(key);
		return withDirectoryLock(dir, async () => {
			const state = await load(dir);
			if (await action(state, dir) !== false) {
				await save(dir, state, signal, verify);
				if (!await statIfPresent(join(dir, 'registered')))
					await publishText(join(dir, 'registered'), '1', saveOptions).catch(() => {});
			}
			return state;
		}, signal, 500);
	}

	async function recover(key, header, signal) {
		return transition(key, signal, async (state, dir) => {
			await exclusive(dir);
			if (!state.active) {
				if (!state.rev && header?.dream?.lastPublished) {
					state.baseline = { kind: 'unknown' };
					state.nextAutoAt = now() + INTERVAL;
				}
				return !state.rev;
			}
			const active = state.active;
			// exclusive() has already ruled out all other live registered
			// instances. A disposed plugin can leave an active record behind
			// without its marker, even though the OS process is still running.
			if (active.instance === instance || (active.pid !== process.pid && alive(active.pid))) invalid('publishing');
			const receipt = header?.dream?.lastPublished;
			const result = active.prepared;
			const durable = result && active.runId === receipt?.runId && result.afterDigest === receipt.afterDigest
				&& result.afterRevision === receipt.afterRevision;
			settle(state, { at: now(), outcome: durable ? 'completed' : 'interrupted', reason: 'restart', result });
		});
	}

	async function start(key, { runId, trigger, identity, rev, startedAt }, signal, verify) {
		return transition(key, signal, async (state, dir) => {
			await exclusive(dir);
			if (state.active || state.rev !== rev) invalid('stale-action');
			if (trigger === 'auto' && now() < delayUntil(state)) invalid('cooldown');
			state.active = { runId, trigger, identity, instance, pid: process.pid, startedAt, lease: now() + LEASE };
		}, verify);
	}

	function owns(state, runId) {
		if (state.active?.runId !== runId || state.active.instance !== instance) invalid('lease');
	}

	async function verify(key, runId) {
		const dir = await register(key);
		await exclusive(dir);
		const state = await load(dir);
		owns(state, runId);
		if (!(state.active.lease > now())) invalid('lease');
	}

	function renew(key, runId, signal, prepared) {
		return transition(key, signal, async (state, dir) => {
			await exclusive(dir);
			owns(state, runId);
			if (state.active.lease <= now()) invalid('lease');
			if (prepared) state.active.prepared = prepared;
			state.active.lease = now() + LEASE;
		});
	}

	function finish(key, runId, result) {
		return transition(key, undefined, state => {
			if (state.history[0]?.runId === runId) return false;
			owns(state, runId);
			settle(state, result);
		});
	}

	async function autoBudget(signal, runId) {
		const dir = await metadata(home, 'schedule', 'v1');
		return withDirectoryLock(dir, async () => {
			const nowMs = now(), events = await read(dir, 'budget.json', 4096) ?? [];
			if (!Array.isArray(events) || events.some(row => !opaqueId(row?.runId) || !current(row.at))) invalid('budget');
			const kept = events.filter(row => row.at > nowMs - 2 * INTERVAL);
			if (kept.some(row => row.runId === runId)) return true;
			if (kept.length >= 12) return false;
			if (runId) await publishText(join(dir, 'budget.json'), JSON.stringify([...kept, { runId, at: nowMs }]),
				{ ...saveOptions, signal });
			return true;
		}, signal, 500);
	}

	const rebase = (key, rev, identity, memoryDigest, signal) => transition(key, signal, state => {
		if (state.rev !== rev || state.active) invalid();
		state.baseline = { kind: 'known', format: 'formal-v1', identity, digest: memoryDigest };
	});

	async function close() {
		closing = true;
		const results = await Promise.allSettled([...dirs.values()].map(async job => {
			const path = join(await job, own);
			if ((await privateBytes(path, 40)).toString() === instance) await unlink(path);
		}));
		if (results.some(r => r.status === 'rejected')) retiredHosts.add(own);
		dirs.clear();
	}
	return { register, peek, start, renew, verify, finish, recover, rebase, autoBudget, close };
}
