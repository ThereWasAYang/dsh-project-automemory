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
import { startupWorkspaces } from './workspace.js';
import { digest, guarded, hash, INTENT, invalid, readText, STATE, withProject } from './transactions.js';

async function exists(root, relative) {
	const path = await guarded(root, relative);
	return !!(path && (await statIfPresent(path)));
}

// Eligibility is evaluated only on real use. A passive panel refresh
// never starts a retry, even if the cooldown has elapsed.
const RETRY_DELAYS = [30_000, 120_000, 600_000];
const TRANSIENT = new Set(['EBUSY', 'EAGAIN', 'ETIMEDOUT', 'EIO']);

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
	if (!candidate?.verified || candidate.projectRoot !== location.projectRoot) invalid('migration-owner');
	async function verifyOwner() {
		signal?.throwIfAborted();
		const current = (await migrationRegistry(home, signal, activeRoot)).get(root);
		if (!current?.verified || current.projectRoot !== location.projectRoot || current.identity !== candidate.identity)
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
	function fail(root, error, manual = false) {
		const issue = migrationIssue(error);
		const previous = failures.get(root);
		const attempts = manual ? 0 : (previous?.attempts ?? -1) + 1;
		const transient = issue === 'migration-changed' || issue === 'backup-space' || TRANSIENT.has(error.code);
		const delay = RETRY_DELAYS[attempts];
		const retryAt = transient && delay !== undefined ? Date.now() + delay : undefined;
		const failure = { issue, id: digest([root, 'retry', issue, randomUUID()]), preview: true };
		failures.set(root, { failure, attempts, retryAt });
		if (previous?.failure.issue !== issue) ctx.logger.warn('project-memory: migration paused (' + issue + ').');
		return failure;
	}
	function begin(location, options = {}) {
		const root = location.projectDir;
		const cancel = new AbortController();
		const active = AbortSignal.any([signal, cancel.signal]);
		const task = { phase: 'checking', ready: Promise.withResolvers(), cancel, foreground: !options.background };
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
				const failure = fail(root, cause, !!options.verify);
				return previewBook(failure.issue.startsWith('backup-') ? task.plan : undefined, failure);
			} finally {
				tasks.delete(root);
				task.ready.resolve();
			}
		})();
		return task;
	}
	async function before(location, caller, { allowPreview = false, writing = false, passive = false } = {}) {
		const root = location.projectDir;
		caller?.throwIfAborted();
		signal.throwIfAborted();
		if (!root) return;
		if (!tasks.has(root)) {
			if (failures.has(root)) {
				const { failure, retryAt } = failures.get(root);
				if (failure.issue === 'recovery' && (await exists(root, INTENT)))
					return previewBook(undefined, failure);
				const hasState = await exists(root, STATE);
				if (!hasState && (passive || retryAt === undefined || Date.now() < retryAt)) {
					let plan;
					if (
						failure.issue.startsWith('backup-') &&
						(await migrationRegistry(home, caller, location.projectRoot)).get(root)?.verified
					) {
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
		task.foreground = true;
		// A tool save has no useful preview. Give normal migrations a little
		// more time before returning an explicit "not saved" to that caller.
		const result = await observe(task, caller, allowPreview ? (writing ? 1500 : 100) : undefined);
		signal.throwIfAborted();
		return result;
	}
	async function run(location, action, id, verify, caller) {
		const root = location.projectDir;
		if (!root || tasks.has(root)) invalid();
		await verify();
		if (tasks.has(root)) invalid();
		if (action === 'retry-migration') {
			if (failures.get(root)?.failure.id !== id) invalid();
			const preview = await observe(begin(location, { verify }), caller);
			if (preview) invalid(preview.migration.issue);
		} else {
			await observe(begin(location, { id, verify }), caller);
		}
	}
	async function startup() {
		// Registered paths are hints for ordering, never permission to probe
		// a removable or remote volume during a background inventory.
		const { current: activeRoot, roots } = await startupWorkspaces(ctx);
		const registry = await migrationRegistry(home, signal, activeRoot);
		const queue = [...registry.values()].sort(
			(a, b) => Number(roots.has(b.projectRoot)) - Number(roots.has(a.projectRoot))
		);
		for (const row of queue) {
			signal.throwIfAborted();
			const root = row.projectDir;
			const background = !roots.has(row.projectRoot);
			if (closing && background) break;
			try {
				if ((await exists(root, STATE)) && !(await exists(root, INTENT))) continue;
				if (!row.verified) {
					// Offline case folding is provisional. A real access will
					// verify the volume's own spelling before starting an upgrade.
					if (row.unresolvedVolume) continue;
					fail(root, new PanelError('migration-owner'));
					continue;
				}
				if (failures.has(root)) continue;
				if (closing && background) break;
				await (tasks.get(root) ?? begin(row, { registered: { ...row, activeRoot }, background })).done;
			} catch (error) {
				if (!signal.aborted) fail(root, error);
			}
			await yieldTurn();
		}
	}
	let started;
	ctx.effect(() => {
		started = startup().catch(() => {
			if (!signal.aborted) ctx.logger.warn('project-memory: migration scan unavailable');
		});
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
	return {
		before,
		run,
		get started() {
			return started;
		},
		status(root) {
			return { phase: tasks.get(root)?.phase, issue: failures.get(root)?.failure.issue };
		},
		stats() {
			return { completed: successes.size, paused: failures.size, running: tasks.size };
		},
	};
}
