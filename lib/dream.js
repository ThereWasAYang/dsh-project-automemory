/** One background executor per Web Host. An arriving task revokes permission
 * synchronously. No foreground callback awaits this executor or its cleanup. */
import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { activityMonitor, environmentStamp } from './dream-activity.js';
import { evidenceFor, instructionSource } from './dream-evidence.js';
import { planDream } from './dream-plan.js';
import { comparison, createDreamSchedule, dueIn, DURATION, IDLE, INTERVAL } from './dream-schedule.js';
import { journalApplies, opaqueId } from './dream-state.js';
import { cleanArchives, dreamDetail, dreamHeader, dreamSnapshot, publishDream, receiptStatus, verifyBook } from './dream-store.js';
import { workspaceKey } from './identity.js';
import { digest, invalid } from './transactions.js';
import { addUsage, emptyUsage } from './usage.js';
import { panelWorkspace, sameLocation, turnWorkspace, workspaceSnapshot } from './workspace.js';
import { ownerLocation } from './workspace-store.js';

const noop = () => {};
const realClock = { now: Date.now, mono: () => performance.now(), timer: (f, ms) => setTimeout(f, ms).unref(), clear: clearTimeout };
const failureCodes = new Set(['off', 'privacy', 'config-invalid', 'selection-missing', 'route-unavailable', 'budget',
	'job', 'queued', 'running', 'approval', 'memory-write', 'activity-unknown', 'other-host', 'already-running', 'publishing',
	'stale-action', 'other-workspace-busy', 'empty-library', 'capacity', 'recovery', 'response', 'context-limit', 'lease', 'stream-closing']);
export const dreamReason = error => error?.name === 'TimeoutError' ? 'timeout' :
	error?.message === 'empty' ? 'empty-library' : failureCodes.has(error?.message) ? error.message : 'unavailable';

export async function bounded(work, signal) {
	if (signal.aborted) {
		Promise.resolve(work).catch(noop);
		signal.throwIfAborted();
	}
	const abort = Promise.withResolvers(), stop = () => abort.reject(signal.reason);
	signal.addEventListener('abort', stop, { once: true });
	try { return await Promise.race([work, abort.promise]); }
	finally { signal.removeEventListener('abort', stop); }
}
const validRoute = name => typeof name === 'string' && name.trim() && !/[\p{Cc}]/u.test(name);
const nested = (a, b) => {
	const path = relative(a, b);
	return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep);
};
function remember(map, key, entry) {
	while (map.size >= 256) map.delete(map.keys().next().value);
	map.set(key, entry);
}
function summary(run) {
	const { runId, trigger, stage, startedAt, groups, usage, published, endedAt, outcome, reason } = run;
	return { runId, trigger, stage, startedAt, groups, usage, published, endedAt, outcome, reason };
}

export function createAutoDream(ctx, config, { paused, replacements, usage, optsOut, ask, clock = realClock }) {
	const { now, mono, timer, clear } = clock;
	const schedule = createDreamSchedule(config.dshHome, { now });
	const hostInstance = randomUUID(), listeners = new Set();
	const spaces = new Map(), actions = new Map(), accepted = new Map(), streams = new Map();
	let settings = config.dream, activity, seq = 0, executing, preflight, closed = false, epoch = 0;
	const enabled = () => !closed && !settings.disabled;
	const session = id => (ctx.get('sessions') ?? ctx.sessions).get(id);
	const registry = () => ctx.get('workspaceRegistry').list();
	const registeredRoots = () => digest(registry().map(row => environmentStamp(workspaceSnapshot(ctx, workspaceKey(row.id)))).sort());
	const title = key => {
		const name = workspaceSnapshot(ctx, key)?.title;
		if (!name) return;
		const same = registry().filter(row => row.title === name && workspaceKey(row.id));
		if (same.length < 2) return name;
		const tag = workspaceRef(key);
		let width = 4;
		while (width < 32 && same.some(row => workspaceKey(row.id) !== key &&
			workspaceRef(workspaceKey(row.id)).startsWith(tag.slice(0, width)))) width++;
		return name + ' · ' + tag.slice(0, width);
	};
	const workspaceRef = key => usage.ledger.workspaceRef(key);
	function space(key) {
		if (!spaces.has(key)) spaces.set(key, { key, generation: 0 });
		return spaces.get(key);
	}
	function change() {
		seq++;
		for (const listener of listeners) {
			try { listener({ hostInstance, seq }); } catch { listeners.delete(listener); }
		}
	}
	function cancel(owner, reason) {
		owner.generation++;
		clear(owner.timer);
		clear(owner.cleanupTimer);
		owner.dueAt = owner.timer = owner.lastAutoCheck = undefined;
		const run = executing?.owner === owner && executing;
		if (run && !run.stopped) {
			run.stopped = reason;
			run.stoppedAt = now();
			setImmediate(() => run.controller.abort());
			change();
		}
		if (preflight?.owner === owner) {
			const waiting = preflight;
			setImmediate(() => waiting.controller.abort());
		}
	}
	function invalidate(key, id, type) {
		for (const owner of spaces.values()) {
			if (key && owner.key !== key) continue;
			if (type === 'model/selection' && (settings.provider || ![owner.candidate?.id, executing?.id].includes(id))) continue;
			cancel(owner, 'settings');
			owner.candidate = undefined;
		}
		change();
	}
	function work(key, reason, main, order) {
		if (closed || !key?.startsWith('ws:')) return;
		const owner = space(key);
		if (enabled()) void schedule.register(key).catch(noop);
		cancel(owner, reason);
		owner.idle = undefined;
		if (reason === 'memory-write') owner.needsCleanup = true;
		if (main) {
			owner.candidate = undefined;
			if (order !== undefined) owner.order = order;
		}
		if (executing?.dependencies?.has(key) && executing.owner !== owner) cancel(executing.owner, 'running');
		if (enabled()) change();
	}
	function reconsider(key) {
		const owner = spaces.get(key);
		if (!closed && owner && enabled()) change();
		if (!owner || closed || owner.queued || (!owner.candidate && !owner.needsCleanup)) return;
		owner.queued = true;
		queueMicrotask(() => {
			owner.queued = false;
			if (closed || monitor.reason(key)) return;
			if (owner.needsCleanup) {
				owner.needsCleanup = false;
				// Automatic comparison gets priority at the 10-minute boundary.
				if (enabled()) owner.cleanupTimer = timer(() => void housekeeping(owner).catch(noop), IDLE + 30000);
			}
			if (!owner.candidate || !enabled()) return;
			if (!owner.idle) owner.idle = { wall: now(), mono: mono() };
			if (!owner.timer) wake(owner, Math.max(0, IDLE - (mono() - owner.idle.mono)));
		});
	}
	function eligible(key, source) {
		const owner = space(key);
		if (enabled() && source.order === owner.order) {
			owner.candidate = source;
			owner.retries = 0;
		}
	}
	const monitor = activityMonitor(ctx, { paused, optsOut, work, reconsider, eligible, invalidate, now });
	ctx.on('domain/changed', event => {
		if (event.domain !== 'workspace' || closed) return;
		if (event.table === 'workspaces' && event.operation === 'deleted') {
			const key = workspaceKey(event.key);
			if (key) void usage.ledger.deletion(key).catch(noop);
		}
		// Workspace records may be published before their registry snapshot.
		// Inspect the new authoritative membership after this event returns.
		queueMicrotask(() => {
			if (closed) return;
			try {
				for (const owner of spaces.values()) {
					const source = owner.candidate;
					if (!source) continue;
					const ws = workspaceSnapshot(ctx, owner.key);
					if (!ws || turnWorkspace(ctx, source.id) !== owner.key || environmentStamp(ws) !== source.env)
						invalidate(owner.key);
				}
				if (executing && !executing.stopped && !visible(executing)) cancel(executing.owner, 'stale-action');
				change();
			} catch { invalidate(); }
		});
	});
	async function housekeeping(owner, revokedOnly = false) {
		const { key, generation } = owner;
		const verify = () => {
			if (closed || owner.generation !== generation || (!revokedOnly && !enabled()) ||
				executing?.owner === owner || preflight?.owner === owner || monitor.reason(key)) invalid();
		};
		verify();
		const signal = AbortSignal.timeout(1500);
		const location = await ownerLocation(ctx, { dshHome: config.dshHome, ownerKey: key, signal, verifyOnly: true });
		verify();
		if (location.projectDir) await cleanArchives(location, signal, verify, now(), revokedOnly, busy => { owner.cleaning = busy; });
	}
	function wake(owner, ms) {
		clear(owner.timer);
		owner.dueAt = now() + ms;
		owner.expected = owner.dueAt;
		owner.timer = timer(() => {
			owner.dueAt = owner.timer = undefined;
			void automatic(owner).catch(noop);
		}, ms);
		change();
	}

	function sourceRoute(id, source, detached) {
		if (settings.disabled) invalid(settings.disabled);
		const agent = !settings.provider && !source && (ctx.get('agents') ?? ctx.agents)?.get(id);
		// The first click requires a loaded agent. After registration a tab
		// detach may drop it, but cannot change the bound recipient. Model
		// selection events revoke this generation and a live agent must match.
		const pair = settings.provider ? settings : source ? source.route :
			agent ? agent.model.current() : detached && session(id) && detached;
		if (!validRoute(pair?.provider) || !validRoute(pair.model)) invalid('selection-missing');
		return { provider: pair.provider, model: pair.model };
	}
	async function catalog(route, signal) {
		const llm = ctx.get('llm');
		if (streams.has(route.provider)) invalid('stream-closing');
		if (!llm?.isModelInCatalog) invalid('route-unavailable');
		try {
			if (!await bounded(llm.isModelInCatalog(route.provider, route.model), signal)) invalid('route-unavailable');
		} catch { invalid('route-unavailable'); }
	}
	function synchronous(ticket, checkSlot = true) {
		const { owner, source, id, generation, route, env } = ticket;
		const key = owner.key;
		if (!enabled()) invalid(settings.disabled ?? 'off');
		if (!monitor.allowed(id)) invalid('privacy');
		if (owner.cleaning) invalid('memory-write');
		const busy = monitor.reason(key);
		if (busy) invalid(busy);
		const ws = workspaceSnapshot(ctx, key);
		if (ticket.dependencies && (ticket.roots !== registeredRoots() ||
			[...ticket.dependencies].some(other => monitor.reason(other)))) invalid('stale-action');
		if (!ws || environmentStamp(ws) !== env || turnWorkspace(ctx, id) !== key || generation !== owner.generation ||
			digest(sourceRoute(id, source, ticket.runId && route)) !== digest(route) || ticket.epoch !== epoch) invalid('stale-action');
		if (checkSlot && executing && executing !== ticket)
			invalid(executing.owner !== owner ? 'other-workspace-busy' : executing.stopped ? 'publishing' : 'already-running');
		ticket.controller?.signal.throwIfAborted();
	}
	function ticketFor(owner, id, source, checkSlot = true) {
		if (owner.settlement) invalid('publishing');
		const ws = workspaceSnapshot(ctx, owner.key);
		if (!ws || turnWorkspace(ctx, id) !== owner.key) invalid('stale-action');
		if (settings.disabled) invalid(settings.disabled);
		const busy = monitor.reason(owner.key);
		if (busy) invalid(busy);
		const ticket = { owner, generation: owner.generation, id, source, epoch, env: source?.env ?? environmentStamp(ws),
			route: sourceRoute(id, source), trigger: source ? 'auto' : 'manual', controller: new AbortController() };
		synchronous(ticket, checkSlot);
		return ticket;
	}

	async function locationFor(key, id, signal) {
		if (await panelWorkspace(ctx, id, signal, ctx.get('sessions')) !== key) invalid('stale-action');
		const loc = await ownerLocation(ctx, { dshHome: config.dshHome, ownerKey: key, signal, verifyOnly: true });
		if (!loc.projectDir || !loc.identity) invalid('empty-library');
		return loc;
	}
	async function check(ticket, signal, { locked = false, dispatch = false } = {}) {
		const key = ticket.owner.key;
		synchronous(ticket);
		if (!locked) {
			const busy = await bounded(monitor.confirm(key), signal);
			if (busy) invalid(busy);
			const current = await locationFor(key, ticket.id, signal);
			if (ticket.location && !sameLocation(ticket.location, current)) invalid('stale-action');
			ticket.location = current;
			if (dispatch) await catalog(ticket.route, signal);
		}
		if (ticket.runId) await schedule.verify(key, ticket.runId);
		if (ticket.evidence) await ticket.evidence.verify();
		signal.throwIfAborted();
		synchronous(ticket);
	}
	function tokenFor(ticket, rev, purpose = 'start') {
		const token = randomUUID();
		remember(actions, token, { key: ticket.owner.key, id: ticket.id, generation: ticket.generation, rev,
			purpose, epoch, route: digest(ticket.route), env: ticket.env, identity: ticket.location.identity,
			until: now() + (purpose === 'start' ? 60000 : 600000) });
		return token;
	}

	async function automatic(owner) {
		const source = owner.candidate;
		if (!enabled() || !source || !owner.idle) return;
		if (executing || preflight || owner.cleaning) { wake(owner, 2000); return; }
		const elapsed = mono() - owner.idle.mono, wall = now() - owner.idle.wall;
		if (Math.abs(elapsed - wall) > 5000 || elapsed < 0 || now() > (owner.expected ?? Infinity) + 60000) {
			owner.idle = { wall: now(), mono: mono() };
			owner.expected = undefined;
			if (owner.lastEndedAt && (wall < 0 || now() < owner.lastEndedAt || elapsed < 0)) {
				owner.clockDue = now() + INTERVAL;
				owner.monoDue = mono() + INTERVAL;
			}
			wake(owner, IDLE);
			return;
		}
		const generation = owner.generation;
		try {
			const busy = monitor.reason(owner.key);
			if (busy) {
				owner.idle = undefined;
				return;
			}
			const state = await schedule.peek(owner.key);
			if (generation !== owner.generation || source !== owner.candidate) return;
			const wait = Math.max(dueIn(state, now(), elapsed), (owner.clockDue ?? 0) - now(), (owner.monoDue ?? 0) - mono());
			if (wait) { owner.expected = now() + wait; wake(owner, wait); return; }
			const ticket = ticketFor(owner, source.id, source);
			await start(ticket);
		} catch (error) {
			if (owner.generation !== generation || owner.candidate !== source) return;
			if (!closed && (error.code === 'EBUSY' || ['other-host', 'memory-write', 'other-workspace-busy', 'publishing'].includes(error.message))
				&& owner.retries++ < 2) wake(owner, 5000);
			else owner.candidate = undefined;
		}
	}

	async function start(ticket, action, external) {
		const { owner, id, trigger, controller } = ticket, key = owner.key;
		synchronous(ticket);
		if (preflight) invalid(preflight.owner === owner ? 'already-running' : 'other-workspace-busy');
		preflight = ticket;
		ticket.registration = Promise.withResolvers();
		const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000), ...(external ? [external] : [])]);
		try {
			await check(ticket, signal);
			const stateBefore = await schedule.peek(key);
			if (action && (action.rev !== stateBefore.rev || action.identity !== ticket.location.identity)) invalid('stale-action');
			const header = await dreamHeader(ticket.location, signal);
			const state = await schedule.recover(key, header, signal);
			if (trigger === 'auto') {
				const wait = dueIn(state, now(), mono() - owner.idle.mono);
				if (wait) { wake(owner, wait); return; }
				if (!await schedule.autoBudget(signal)) invalid('budget');
				ticket.book = await dreamSnapshot(ticket.location, signal);
				const kind = comparison(state, ticket.location.identity, ticket.book.memoryDigest);
				synchronous(ticket);
				if (kind === 'unknown') {
					await schedule.rebase(key, state.rev, ticket.location.identity, ticket.book.memoryDigest, signal);
					owner.candidate = undefined;
					return;
				}
				if (kind === 'unchanged') {
					owner.lastAutoCheck = { at: now(), reason: kind };
					owner.candidate = undefined;
					change();
					return;
				}
			}
			await bounded(usage.ledger.ready(), signal);
			await check(ticket, signal, { dispatch: true });
			if (ticket.book && (await dreamSnapshot(ticket.location, signal)).signature !== ticket.book.signature) invalid();
			const runId = randomUUID(), startedAt = now();
			await schedule.start(key, { runId, startedAt, trigger, rev: state.rev, identity: ticket.location.identity },
				signal, () => synchronous(ticket));
			// Registration is durable even if an input arrived during the rename.
			if (!closed && owner.generation === ticket.generation) {
				owner.candidate = owner.lastAutoCheck = owner.dueAt = owner.expected = undefined;
				clear(owner.timer);
				owner.timer = undefined;
			} else {
				ticket.stopped = 'running';
				controller.abort();
			}
			Object.assign(ticket, { runId, startedAt, stage: 'scanning', groups: 0, usage: emptyUsage(), state });
			executing = ticket;
			change();
			ticket.done = execute(ticket);
			ticket.done.catch(noop);
			return { runId };
		} finally {
			if (preflight === ticket) preflight = undefined;
			ticket.registration.resolve();
		}
	}

	async function manual({ sessionId, requestId, actionToken }, signal) {
		const key = turnWorkspace(ctx, sessionId);
		if (!key?.startsWith('ws:') || !opaqueId(requestId) || !opaqueId(actionToken)) invalid('stale-action');
		const ref = digest([key, sessionId, requestId]);
		const prior = accepted.get(ref);
		if (!enabled()) invalid(settings.disabled ?? 'off');
		if (!monitor.allowed(sessionId)) invalid('privacy');
		if (prior?.until > now()) {
			if (prior.token !== actionToken || prior.epoch !== epoch || prior.env !== environmentStamp(workspaceSnapshot(ctx, key)))
				invalid('stale-action');
			return prior.promise;
		}
		const action = actions.get(actionToken);
		actions.delete(actionToken);
		const ticket = ticketFor(space(key), sessionId, undefined, false);
		if (!action || action.key !== key || action.id !== sessionId || action.purpose !== 'start' ||
			action.until <= now() || action.env !== ticket.env || action.generation !== ticket.generation ||
			action.epoch !== epoch || action.route !== digest(ticket.route)) invalid('stale-action');
		if (executing?.owner.key === key && !executing.stopped && action.identity === executing.location.identity)
			return { runId: executing.runId, running: true };
		const promise = start(ticket, action, signal);
		remember(accepted, ref, { promise, token: actionToken, epoch, env: ticket.env, until: now() + 120000 });
		promise.catch(() => { if (accepted.get(ref)?.promise === promise) accepted.delete(ref); });
		return promise;
	}

	async function evidenceRoot(ticket, signal) {
		const ws = workspaceSnapshot(ctx, ticket.owner.key);
		if (!ws) invalid('stale-action');
		if (ws.directories.length !== 1) return;
		try {
			const roots = registeredRoots();
			const root = await realpath(ws.main);
			if (root !== resolve(ws.main)) return;
			const other = new Set();
			for (const row of registry()) {
				signal.throwIfAborted();
				if (ws.id === row.id) continue;
				const key = workspaceKey(row.id), snapshot = workspaceSnapshot(ctx, key);
				if (!snapshot) return;
				for (const path of snapshot.directories) {
					const actual = await realpath(path);
					if (nested(root, actual) || nested(actual, root)) other.add(key);
				}
			}
			for (const key of other) if (await bounded(monitor.confirm(key), signal)) return;
			if (roots !== registeredRoots() || [...other].some(key => monitor.reason(key))) return;
			ticket.dependencies = other;
			ticket.roots = roots;
			synchronous(ticket);
			return root;
		} catch { signal.throwIfAborted(); return; }
	}

	async function execute(run) {
		const { owner, controller, location, id, runId, route, state, trigger } = run;
		const key = owner.key;
		const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(DURATION)]);
		let result, reason, outcome, renewTimer, paid = false;
		function stage(name, groups) {
			if (run.stopped || executing !== run) return;
			run.stage = name;
			if (groups) run.groups = groups;
			change();
		}
		function renew() {
			renewTimer = timer(() => {
				if (run.stopped || executing !== run) return;
				schedule.renew(key, runId, signal).then(renew, () => {
					if (executing === run) cancel(owner, 'lease');
				});
			}, 10000);
		}
		const verify = locked => check(run, signal, { locked });
		const allowed = (sid, item) => monitor.allowed(sid, item) && turnWorkspace(ctx, sid) === key;
		async function send(request, items) {
			await check(run, signal, { dispatch: true });
			const llm = ctx.get('llm');
			if (run.usage.calls >= 6 || run.usage.total >= 24000) invalid('budget');
			request.remaining = Math.min(request.remaining, 24000 - (run.usage.total ?? 0));
			return ask({ llm, route, request, usage, signal, id, timeout: settings.timeout,
				async beforeDispatch() {
					await usage.ledger.ready();
					await check(run, signal, { dispatch: true });
					if (!paid && trigger === 'auto') {
						if (!await schedule.autoBudget(signal, runId)) invalid('budget');
						paid = true;
					}
					await verifyBook(location, run.book, items, signal);
					if (!items.every(item => allowed(item.session_id, item))) invalid('privacy');
					synchronous(run);
				},
				context: { purpose: 'dream', operation: request.operation, trigger, ownerKey: key, runId,
					onSample(sample) {
						if (sample.quality !== 'pending') { run.usage.pending--; run.usage.calls--; }
						addUsage(run.usage, sample);
						if (!run.stopped) change();
					},
					onStream(reading) {
						streams.set(route.provider, reading);
						const done = () => { if (streams.get(route.provider) === reading) streams.delete(route.provider); };
						reading.then(done, done);
					},
				},
			});
		}
		renew();
		try {
			await verify();
			const book = run.book ??= await dreamSnapshot(location, signal);
			const journal = activity?.protectedJournal(key);
			const protectedIds = replacements.protectedTargets(location.projectDir);
			if (journalApplies(journal, book.state)) {
				if (!journal.targets || journal.pendingRevision !== book.state.pending_revision ||
					book.state.store_revision - journal.revision >= 64)
					invalid('protected');
				protectedIds.push(...journal.targets);
			}
			const evidence = run.evidence = evidenceFor({ resolveRoot: () => evidenceRoot(run, signal),
				session: session(id), prior: state.observations,
				at: now(), signal, mayRead: () => ![...(run.dependencies ?? [])].some(dep => monitor.reason(dep)) });
			await verify();
			const plan = await bounded(planDream(book, {
				cursor: state.failedCursor ?? state.cursor, evidence, signal, send, stage, protectedIds, allowed, at: now(),
				onCandidate(cursor) { run.candidate = cursor; },
			}), signal);
			run.groups = plan.groups;
			stage('checking');
			await verify();
			result = { cursor: plan.cursor, observations: plan.observations, afterDigest: book.memoryDigest, groups: [] };
			if (plan.plans.length) {
				const involved = plan.plans.flatMap(group => [group.retire, group.survivor].filter(Boolean));
				stage('archiving');
				const published = await publishDream(location, book, plan.plans, {
					runId, at: now(), signal, async verify(locked) {
						await verify(locked);
						if (!involved.every(item => allowed(item.session_id, item))) invalid('privacy');
					},
					prepared: receipt => schedule.renew(key, runId, signal, { ...result, ...receipt }),
					onPublished() { run.published = true; stage('publishing'); },
				});
				Object.assign(result, published);
			} else {
				if ((await dreamSnapshot(location, signal)).signature !== book.signature) invalid('stale-action');
				await verify();
			}
			outcome = 'completed';
		} catch (error) {
			outcome = run.stopped ? 'interrupted' : 'failed';
			reason = run.stopped ?? (signal.aborted ? 'timeout' : dreamReason(error));
		} finally {
			clear(renewTimer);
			const endedAt = run.published ? now() : run.stoppedAt ?? now();
			if (run.published && outcome !== 'completed') { outcome = 'checking'; reason = 'recovery'; }
			Object.assign(run, { endedAt, outcome, reason, stage: 'finished' });
			owner.last = summary(run);
			owner.lastEndedAt = endedAt;
			owner.clockDue = endedAt + INTERVAL;
			owner.monoDue = mono() + Math.max(0, owner.clockDue - now());
			owner.settlement = { at: endedAt, result, outcome, usage: run.usage, reason, runId, location, failedCursor: run.candidate };
			if (executing === run) executing = undefined;
			change();
			await finish(owner);
		}
	}

	async function finish(owner) {
		const data = owner.settlement;
		if (!data) return;
		try {
			if (data.outcome === 'checking') {
				const header = await dreamHeader(data.location, AbortSignal.timeout(1000), true);
				const active = (await schedule.peek(owner.key)).active;
				if (active?.runId !== data.runId) invalid('recovery');
				const expected = active.prepared, receipt = header.dream?.lastPublished;
				const completed = expected && receipt?.runId === data.runId &&
					expected.afterDigest === receipt.afterDigest && expected.afterRevision === receipt.afterRevision;
				if (!completed && expected && header.store_revision >= expected.afterRevision) invalid('recovery');
				data.outcome = completed ? 'completed' : 'interrupted';
				data.result = completed ? expected : undefined;
				data.reason = completed ? undefined : 'recovery';
				data.at = now();
				Object.assign(owner.last, { outcome: data.outcome, reason: data.reason, endedAt: data.at });
				owner.clockDue = data.at + INTERVAL;
				owner.lastEndedAt = data.at;
				owner.monoDue = mono() + INTERVAL;
			}
			await schedule.finish(owner.key, data.runId, data);
			owner.settlement = undefined;
			change();
			if (enabled() && data.outcome === 'completed') void housekeeping(owner).catch(noop);
		} catch {
			data.retries = (data.retries ?? 0) + 1;
			if (!closed) owner.retry = timer(() => void finish(owner), Math.min(300000, 5000 * 2 ** Math.min(data.retries, 6)));
		}
	}

	function visible(run) {
		if (!run || run.stopped || run.endedAt) return false;
		try {
			synchronous(run);
			return true;
		} catch { return false; }
	}
	function status({ sessionId, sessions, runId, includeLast } = {}) {
		const key = sessionId && turnWorkspace(ctx, sessionId);
		const active = visible(executing) ? executing : undefined;
		const runs = active ? [{ runId: active.runId, workspaceId: active.owner.key.slice(3),
			name: title(active.owner.key), expiresAt: now() + 5000 }] : [];
		const due = [...spaces.values()].map(x => x.dueAt).filter(Boolean);
		const base = { hostInstance, seq, enabled: enabled(), runs, updatedAt: now(),
			nextPollMs: active ? 1000 : due.length ? Math.max(1000, Math.min(...due) - now() + 50) : null };
		if (runId) {
			if (includeLast && runId !== active?.runId) {
				const owner = [...spaces.values()].find(row => row.last?.runId === runId);
				if (owner && (!sessionId || owner.key === key) && workspaceSnapshot(ctx, owner.key) &&
					owner.last.endedAt + 60000 >= now()) return { ...base, last: owner.last, workspaceRef: workspaceRef(owner.key) };
				invalid('stale-action');
			}
			if (runId !== active?.runId || key && active.owner.key !== key) invalid('stale-action');
			return { ...base, current: summary(active), workspaceRef: workspaceRef(active.owner.key) };
		}
		function view(key) {
			if (!key?.startsWith('ws:') || !workspaceSnapshot(ctx, key)) return {};
			const owner = spaces.get(key);
			return { workspaceRef: workspaceRef(key), current: active?.owner.key === key ? summary(active) : undefined,
				last: owner?.last, revision: digest([epoch, owner?.generation, owner?.lastEndedAt, !!owner?.settlement,
					owner?.lastAutoCheck?.at, owner?.dueAt, monitor.reason(key), title(key)]) };
		}
		if (sessions) return { ...base, views: sessions.map(id => ({ sessionId: id, ...view(turnWorkspace(ctx, id)) })) };
		return { ...base, ...view(key) };
	}

	async function history({ sessionId: id, groupId, offset = 0, signal }) {
		const key = turnWorkspace(ctx, id);
		if (!key?.startsWith('ws:')) invalid('stale-action');
		const owner = space(key);
		const state = await schedule.peek(key);
		const view = { ...status({ sessionId: id }), name: title(key), lastAutoCheck: owner.lastAutoCheck,
			lastEndedAt: state.lastEndedAt, nextAutoAt: Math.max(state.nextAutoAt ?? 0, state.retryAt ?? 0, owner.dueAt ?? 0) || null,
			canStartManually: false, entries: [], more: offset + 10 < state.history.length };
		let location, header;
		try {
			location = await locationFor(key, id, signal);
			header = await dreamHeader(location, signal, true);
		} catch (error) {
			if (groupId) throw error;
			view.reason = dreamReason(error);
		}
		if (groupId) {
			const adopted = header.dream?.receipts?.[groupId]?.reasonCode === 'ruleConflict' ?
				instructionSource(session(id))?.content : undefined;
			const detail = await dreamDetail(location, header, groupId, now(), signal, adopted);
			const env = environmentStamp(workspaceSnapshot(ctx, key));
			if (!env || turnWorkspace(ctx, id) !== key) invalid('stale-action');
			const ticket = { owner, id, generation: owner.generation, location, env };
			return { ...detail, actionToken: tokenFor(ticket, digest(header), groupId) };
		}
		view.entries = state.history.slice(offset, offset + 10).map(entry => ({
			runId: entry.runId, trigger: entry.trigger, startedAt: entry.startedAt, endedAt: entry.endedAt,
			outcome: entry.outcome, reason: entry.reason, usage: entry.usage,
			groups: entry.groups.map(({ groupId, reason }) => ({ groupId, reason,
				status: header ? receiptStatus(header, groupId, now()) : 'unavailable' })),
		}));
		try {
			if (owner.settlement) invalid('publishing');
			if (enabled() && monitor.allowed(id)) view.effectiveRoute = sourceRoute(id);
			const ticket = ticketFor(owner, id);
			if (view.reason) invalid(view.reason);
			ticket.location = location;
			await dreamHeader(location, signal);
			await check(ticket, signal, { dispatch: true });
			view.canStartManually = true;
			view.actionToken = tokenFor(ticket, state.rev);
		} catch (error) { view.reason = dreamReason(error); }
		if (turnWorkspace(ctx, id) !== key) invalid('stale-action');
		return view;
	}

	function authorizeRestore(id, key, groupId, token, location) {
		const act = actions.get(token);
		actions.delete(token);
		if (!act || act.id !== id || act.key !== key || act.purpose !== groupId || act.until <= now() ||
			act.identity !== location.identity || act.generation !== space(key).generation || act.epoch !== epoch ||
			act.env !== environmentStamp(workspaceSnapshot(ctx, key))) invalid('stale-action');
		return act.rev;
	}
	function configure(next) {
		if (digest(next) === digest(settings)) return;
		settings = next;
		epoch++;
		invalidate();
	}
	async function close() {
		closed = true;
		invalidate();
		for (const owner of spaces.values()) clear(owner.retry);
		listeners.clear();
		// A registration that wins a race with disposal must still be
		// accounted for. This wait is detached from all foreground callbacks.
		if (preflight) await bounded(preflight.registration.promise, AbortSignal.timeout(300)).catch(noop);
		const run = executing;
		if (run) await bounded(run.done, AbortSignal.timeout(300)).catch(noop);
		await schedule.close();
	}
	return {
		get enabled() { return enabled(); },
		configure, close, status, history, manual, authorizeRestore,
		attach(value) { activity = value; },
		cleanup(key) {
			const owner = spaces.get(key);
			if (!owner || closed) return;
			clear(owner.cleanupTimer);
			owner.cleanupTimer = timer(() => void housekeeping(owner, true).catch(noop), 800);
		},
		enter: monitor.enter, observe: monitor.observe,
		subscribe(callback) { listeners.add(callback); return () => listeners.delete(callback); },
	};
}
