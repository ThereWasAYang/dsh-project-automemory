/** Upgrade scheduling belongs to the live plugin instance, not to npm
 * installation. All requests share one task per registered project. */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { archiveMemory, backupDirectory, scanMemory } from './backup.js';
import { checkDirectory, MIGRATION_WAIT_MS, statIfPresent, withDirectoryLock } from './filesystem.js';
import { previewBook, readState } from './library.js';
import { inspectSource, migrationIssue, PanelError } from './memory-write.js';
import { migrate, planMigration } from './migration.js';
import { migrationRegistry } from './paths.js';
import { isWorkspaceProfile, startupWorkspaces } from './workspace.js';
import { bindLegacyWorkspaces } from './workspace-store.js';
import { digest, guarded, hash, INTENT, invalid, readText, STATE, withProject } from './transactions.js';

async function exists(root, relative) {
	const path = await guarded(root, relative);
	return !!(path && (await statIfPresent(path)));
}

// Eligibility is evaluated only on real use. A passive panel refresh
// never starts a retry, even if the cooldown has elapsed.
const RETRY_DELAYS = [30_000, 120_000, 600_000];
const TRANSIENT = new Set(['EBUSY', 'EAGAIN', 'ETIMEDOUT', 'EIO']);
const ownerOf = row => row.ownerKey ?? row.projectRoot;
// A directory is shared across the v1 -> v2 handoff. A previous attempt's
// plan or failure is meaningful only for the identity that produced it.
const matchesIdentity = (entry, identity) => !identity || identity === entry?.identity;

/** The two locks in migrate() cover the final check and publication only.
 * The private backup lock also serializes two separate DSH processes. */
export async function upgradeProject(location, config, signal, { id, verify, task = {}, registered } = {}) {
	const { projectDir: root } = location;
	const activeRoot = registered ? registered.activeRoot : location.projectRoot;
	const manual = id !== undefined;
	const home = config.dshHome;
	if (!home || !root) invalid('migration-owner');
	signal?.throwIfAborted();
	if (!manual && (await exists(root, STATE)) && !(await exists(root, INTENT))) return;
	if (!(await inspectSource(() => checkDirectory(join(root, 'memory')), signal))) {
		if (manual) invalid();
		return;
	}
	const candidate = registered ?? (await migrationRegistry(home, signal, activeRoot)).get(root);
	if (!candidate?.verified || ownerOf(candidate) !== ownerOf(location) ||
		(location.identity && candidate.identity !== location.identity)) invalid('migration-owner');
	async function verifyOwner() {
		signal?.throwIfAborted();
		const current = (await migrationRegistry(home, signal, activeRoot)).get(root);
		if (!current?.verified || ownerOf(current) !== ownerOf(location) || current.identity !== candidate.identity)
			invalid('migration-owner');
		await verify?.();
	}
	async function state(backupLocked = false) {
		if (await exists(root, INTENT)) {
			const resume = () => withProject(location, signal, () => {}, MIGRATION_WAIT_MS);
			const existing = !backupLocked && (await backupDirectory(root));
			if (existing) await withDirectoryLock(existing, resume, signal, MIGRATION_WAIT_MS);
			else await resume();
		}
		const raw = await readText(root, STATE);
		const parsed = readState(raw);
		if (manual && !parsed.migration?.rolledBack) invalid();
		return raw;
	}
	const original = await state();
	if (!manual && original !== null) return;
	const initial = await planMigration(root, config, signal);
	if (!initial) {
		if (manual) invalid();
		return;
	}
	const generation = hash(original);
	if (manual && digest([initial.id, generation]) !== id) invalid();
	task.plan = initial;
	task.phase = 'backing-up';
	config.notifications?.memory();
	task.ready?.resolve();
	await verifyOwner();
	const dir = await backupDirectory(root, true);
	return withDirectoryLock(
		dir,
		async () => {
			const raw = await state(true);
			if (raw !== original) {
				if (!manual && raw !== null) return;
				invalid('migration-changed');
			}
			const snapshot = await scanMemory(root, signal, { remigration: manual });
			const plan = await planMigration(root, config, signal);
			if (!plan || plan.id !== initial.id) invalid('migration-changed');
			const zip = await archiveMemory(root, snapshot, plan.configured, generation, signal);
			task.phase = 'converting';
			config.notifications?.memory();
			return withProject(
				location,
				signal,
				async (locked) => {
					if ((await readText(root, STATE)) !== original) invalid('migration-changed');
					return migrate(locked, plan, original, signal, { zip, snapshot, verifyOwner });
				},
				MIGRATION_WAIT_MS
			);
		},
		signal,
		MIGRATION_WAIT_MS
	);
}

// A cancelling caller detaches from a shared upgrade. Only unloading the
// runtime can cancel work on behalf of other conversations.
function observe(task, signal, previewMs) {
	signal?.throwIfAborted();
	return new Promise((resolve, reject) => {
		let timer;
		function finish(fn, value) {
			clearTimeout(timer);
			signal?.removeEventListener('abort', abort);
			fn(value);
		}
		const abort = () => finish(reject, signal.reason);
		signal?.addEventListener('abort', abort, { once: true });
		if (previewMs !== undefined)
			timer = setTimeout(() => {
				void task.ready.promise.then(() => {
					if (task.plan) finish(resolve, previewBook(task.plan, { phase: task.phase }));
				});
			}, previewMs);
		task.done.then(
			(result) => finish(resolve, result),
			(error) => finish(reject, error)
		);
	});
}

export function installUpgrades(ctx, config) {
	const lifetime = new AbortController();
	const { signal } = lifetime;
	let closing = false;
	const tasks = new Map(),
		failures = new Map(),
		successes = new Set();
	const headless = ctx.get('profileContext')?.name === 'headless';
	const home = config.dshHome;
	function failureFor({ projectDir, identity }) {
		const entry = failures.get(projectDir);
		return matchesIdentity(entry, identity) ? entry : undefined;
	}
	function fail(location, error, manual = false) {
		const { projectDir: root, identity } = location;
		const issue = migrationIssue(error);
		const previous = failureFor(location);
		const attempts = manual ? 0 : (previous?.attempts ?? -1) + 1;
		const transient = issue === 'migration-changed' || issue === 'backup-space' || TRANSIENT.has(error.code);
		const delay = RETRY_DELAYS[attempts];
		const retryAt = transient && delay !== undefined ? Date.now() + delay : undefined;
		const failure = { issue, id: digest([root, 'retry', issue, randomUUID()]), preview: true };
		failures.set(root, { identity, failure, attempts, retryAt });
		if (previous?.failure.issue !== issue) ctx.logger.warn('project-memory: migration paused (' + issue + ').');
		return failure;
	}
	function begin(location, options = {}) {
		const root = location.projectDir;
		const leave = config.autoDream?.enter(location.ownerKey);
		const cancel = new AbortController();
		const active = AbortSignal.any([signal, cancel.signal]);
		const task = { identity: location.identity, phase: 'checking', ready: Promise.withResolvers(), cancel,
			foreground: !options.background };
		tasks.set(root, task);
		task.done = (async () => {
			try {
				const info = await upgradeProject(location, config, active, { ...options, task });
				failures.delete(root);
				if (info) successes.add(root);
			} catch (error) {
				if (active.aborted) {
					if (options.verify) invalid('stale');
					return;
				}
				// Client/session errors are not project data failures.
				if (options.verify && ['stale', 'forbidden'].includes(error.message)) throw error;
				if (options.id !== undefined) invalid(migrationIssue(error));
				// A peer may complete the switch between our unlocked probe and
				// reading the old sources. Never treat its mixed in-flight view as
				// a paused upgrade after the transaction has finished.
				let cause = error;
				if (error.message !== 'recovery') {
					try {
						if (await exists(root, INTENT))
							await withProject(location, active, () => {}, MIGRATION_WAIT_MS);
						const state = await readText(root, STATE);
						if (state && readState(state).schema === 8 && !(await exists(root, INTENT))) {
							failures.delete(root);
							return;
						}
					} catch (resolution) {
						if (resolution.message === 'recovery') cause = resolution;
					}
				}
				const failure = fail(location, cause, !!options.verify);
				return previewBook(failure.issue.startsWith('backup-') ? task.plan : undefined, failure);
			} finally {
				tasks.delete(root);
				leave?.();
				task.ready.resolve();
				if (task.plan || task.observed || failures.has(root)) config.notifications?.memory();
			}
		})();
		return task;
	}
	async function before(location, caller, { allowPreview = false, writing = false, passive = false } = {}) {
		const root = location.projectDir;
		caller?.throwIfAborted();
		signal.throwIfAborted();
		if (!root) return;
		config.replacements?.sweep(root);
		if (!tasks.has(root)) {
			const entry = failureFor(location);
			if (entry) {
				const { failure, retryAt } = entry;
				if (failure.issue === 'recovery' && (await exists(root, INTENT)))
					return previewBook(undefined, failure);
				const hasState = await exists(root, STATE);
				if (!hasState && (passive || retryAt === undefined || Date.now() < retryAt)) {
					let plan;
					if (failure.issue.startsWith('backup-')) {
						const row = (await migrationRegistry(home, caller, location.projectRoot)).get(root);
						if (row?.verified && ownerOf(row) === ownerOf(location))
							plan = await planMigration(root, config, caller).catch(() => {
								caller?.throwIfAborted();
							});
					}
					return previewBook(plan, failure);
				}
				if (hasState) failures.delete(root);
			}
			if ((await exists(root, STATE)) && !(await exists(root, INTENT))) return;
		}
		const task = tasks.get(root) ?? begin(location);
		// A tool save has no useful preview. Give normal migrations a little
		// more time before returning an explicit "not saved" to that caller.
		const delay = allowPreview ? (writing ? 1500 : 100) : undefined;
		if (!matchesIdentity(task, location.identity)) {
			// Never reveal the old task's preview to a newly bound workspace.
			await observe(task, caller, delay).catch(() => caller?.throwIfAborted());
			if (tasks.get(root) === task) {
				task.observed = true;
				return previewBook(undefined, { phase: 'checking' });
			}
			return before(location, caller, { allowPreview, writing, passive });
		}
		task.foreground = true;
		const result = await observe(task, caller, delay);
		signal.throwIfAborted();
		return result;
	}
	// A passive read can show a live upgrade or expose a verified retry of
	// an already committed transaction. Recovery itself belongs to startup,
	// normal work or an explicit owner action, never to status reads.
	async function preview(location, caller) {
		const root = location.projectDir;
		caller?.throwIfAborted();
		const task = tasks.get(root);
		if (task) {
			task.observed = true;
			return matchesIdentity(task, location.identity) ?
				previewBook(task.plan, { phase: task.phase }) : previewBook(undefined, { phase: 'checking' });
		}
		if (failureFor(location)) return before(location, caller, { allowPreview: true, passive: true });
		const intent = await guarded(root, INTENT);
		const stat = intent && await statIfPresent(intent, { bigint: true });
		if (stat?.isFile()) return previewBook(undefined, { issue: 'recovery',
			id: digest([location.identity, root, 'replay', String(stat.ino), String(stat.ctimeNs)]) });
	}
	async function run(location, action, id, verify, caller) {
		const root = location.projectDir;
		if (!root || tasks.has(root)) invalid();
		await verify();
		if (tasks.has(root)) invalid();
		if (action === 'retry-migration') {
			if (failureFor(location)?.failure.id !== id) {
				const view = await preview(location, caller);
				if (view?.migration?.issue !== 'recovery' || view.migration.id !== id || tasks.has(root)) invalid();
			}
			const result = await observe(begin(location, { verify }), caller);
			if (result) invalid(result.migration.issue);
		} else {
			await observe(begin(location, { id, verify }), caller);
		}
	}
	async function startup() {
		// Registered paths are hints for ordering, never permission to probe
		// a removable or remote volume during a background inventory.
		const workspaces = await startupWorkspaces(ctx);
		const { current: activeRoot, roots } = workspaces;
		let registry = await migrationRegistry(home, signal, activeRoot);
		const workspaceMode = isWorkspaceProfile(ctx) || [...roots].some(key => key.startsWith('ws:'));
		if (await bindLegacyWorkspaces(ctx, home, workspaces, registry, signal))
			registry = await migrationRegistry(home, signal, activeRoot);
		const queue = [...registry.values()].sort(
			(a, b) => Number(roots.has(ownerOf(b))) - Number(roots.has(ownerOf(a)))
		);
		for (const row of queue) {
			signal.throwIfAborted();
			// An unbound v1 library might belong to more than one workspace.
			// Leave it intact until there is an unambiguous owner.
			if (workspaceMode && row.legacy) continue;
			const root = row.projectDir;
			const background = !roots.has(ownerOf(row));
			if (closing && background) break;
			try {
				if (row.verified) config.replacements?.sweep(root);
				if ((await exists(root, STATE)) && !(await exists(root, INTENT))) continue;
				if (!row.verified) {
					// Offline case folding is provisional. A real access will
					// verify the volume's own spelling before starting an upgrade.
					if (row.unresolvedVolume) continue;
					fail(row, new PanelError('migration-owner'));
					continue;
				}
				const prior = tasks.get(root);
				if (prior && !matchesIdentity(prior, row.identity)) await prior.done.catch(() => {});
				if (failureFor(row)) continue;
				if (closing && background) break;
				await (tasks.get(root) ?? begin(row, { registered: { ...row, activeRoot }, background })).done;
			} catch (error) {
				if (!signal.aborted) fail(row, error);
			}
			await yieldTurn();
		}
	}
	let started, registryAtScan;
	function scheduleScan() {
		registryAtScan = ctx.get('workspaceRegistry');
		started = Promise.resolve(started).then(startup).catch(() => {
			if (!signal.aborted) ctx.logger.warn('project-memory: migration scan unavailable');
		});
	}
	ctx.effect(() => {
		scheduleScan();
		return async () => {
			if (headless) {
				closing = true;
				for (const task of tasks.values()) if (!task.foreground) task.cancel.abort();
				// A first search may have returned a safe preview before the
				// newly attached project's archive finished. Drain that work too.
				await started;
				await Promise.allSettled([...tasks.values()].map((t) => t.done));
			}
			lifetime.abort();
			await Promise.allSettled([started, ...[...tasks.values()].map((t) => t.done)]);
		};
	}, 'project-memory.upgrade');
	// The registry may finish starting after plugin activation. The
	// extra scan is serialized, cancellable and never delays Host startup.
	ctx.inject?.(['workspaceRegistry'], () => {
		const service = ctx.get('workspaceRegistry');
		if (service && service !== registryAtScan && !signal.aborted) scheduleScan();
	});
	return {
		before,
		preview,
		run,
		get started() {
			return started;
		},
		status(root, identity) {
			const task = tasks.get(root);
			if (task) task.observed = true;
			return { phase: task?.phase, issue: failureFor({ projectDir: root, identity })?.failure.issue };
		},
		stats() {
			return { completed: successes.size, paused: failures.size, running: tasks.size };
		},
	};
}
