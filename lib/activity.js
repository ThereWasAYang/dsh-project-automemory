/** Per-host state only. Undo holds at most one completed revision per
 * project, shared by neither sessions nor browser clients without ownership. */
export const MAX_UNDO_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_BYTES = 16 * 1024 * 1024;

export function createActivity(notices, paused) {
	const history = new Map();
	const jobs = new Map();
	let scope = 0;
	let bytes = 0;

	function begin(session, project) {
		const old = notices.get(session);
		const state = old?.ownerKey === project.ownerKey ? old
			: { ownerKey: project.ownerKey, scope: ++scope, updates: [] };
		notices.set(session, state);
	}

	function cancel(sessionId) {
		for (const controller of jobs.get(sessionId) ?? []) controller.abort();
	}

	function setPaused(sessionId, value) {
		if (value) {
			paused.add(sessionId);
			cancel(sessionId);
		} else paused.delete(sessionId);
	}

	function job(sessionId) {
		const controller = new AbortController();
		const running = jobs.get(sessionId) ?? new Set();
		running.add(controller);
		jobs.set(sessionId, running);
		return {
			signal: controller.signal,
			finish() {
				running.delete(controller);
				if (!running.size) jobs.delete(sessionId);
			},
		};
	}

	function invalidate(root) {
		bytes -= history.get(root)?.journal.bytes ?? 0;
		history.delete(root);
	}

	function record(task, result, preserveIssue = false) {
		if (!result) return;
		const { changes, keys, keyCount, journal, issue } = result;
		const { ownerKey, session, turn } = task;
		if (journal || changes?.includes('removed') || changes?.includes('replaced')) invalidate(ownerKey);
		const state = notices.get(session);
		if (state?.ownerKey !== ownerKey) return;
		if (!preserveIssue) state.issue = issue;
		const at = Math.max(Date.now(), (state.updates.at(-1)?.at ?? 0) + 1);
		if (journal && journal.bytes <= MAX_UNDO_BYTES) {
			history.set(ownerKey, { sessionId: session.id, scope: state.scope, journal, at, keys });
			bytes += journal.bytes;
			while (history.size > 32 || bytes > MAX_TOTAL_BYTES) invalidate(history.keys().next().value);
		}
		if (!changes?.length) return;
		if (result.addition) {
			// Replace only this turn's earlier event, preserving unrelated saves.
			const prior = result.addition.at;
			if (prior !== undefined) state.updates = state.updates.filter(item => item.at !== prior);
			result.addition.at = at;
		}
		state.updates.push({ turn, changes, keys, keyCount, at });
		if (state.updates.length > 50) state.updates.shift();
	}

	function latest(session, root) {
		const last = history.get(root);
		if (last && last.sessionId === session?.id && notices.get(session)?.scope === last.scope) return last;
	}

	function undoComplete(session, root, id) {
		const entry = latest(session, root);
		if (entry?.journal.id !== id) return;
		const state = notices.get(session);
		state.updates = state.updates.filter(item => item.at !== entry.at);
		invalidate(root);
	}

	return { protectedJournal: key => history.get(key)?.journal, begin, cancel, setPaused, job, record, latest, invalidate, undoComplete };
}
