/** Observe actual Host activity, never focus, input drafts or the selected tab. */
import { workspaceKey } from './identity.js';
import { sensitive } from './records.js';
import { turnWorkspace, workspaceSnapshot } from './workspace.js';
import { digest } from './transactions.js';

const ignore = new Set(['agent-instructions', 'project-memory', 'project-memory-extract', 'project-memory-dream']);
const executable = message => !ignore.has(message?.source?.kind);
const content = blocks => Array.isArray(blocks)
	? blocks.filter(block => block.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n').trim() : '';
export const environmentStamp = ws => ws && digest([ws.id, ws.main, ws.directories]);

export function activityMonitor(ctx, { paused, optsOut, work, reconsider, eligible, invalidate, now = Date.now, subscribeJobs = true }) {
	const writes = new Map(), turns = new Map(), veto = new Set(), approvals = new Map();
	const deniedThrough = new Map();
	const childKeys = new Map();
	const registry = () => ctx.get('workspaceRegistry');
	const sessions = () => ctx.get('sessions') ?? ctx.sessions;
	const agents = () => ctx.get('agents') ?? ctx.agents;
	const jobs = () => ctx.get('jobs');
	let subscribed = false, sequence = 0;
	function owner(sessionId) {
		if (!sessionId) return;
		const seen = new Set();
		let id = sessionId;
		while (id && !seen.has(id)) {
			seen.add(id);
			const key = turnWorkspace(ctx, id);
			if (key?.startsWith('ws:')) return key;
			const session = sessions()?.get(id);
			if (session?.header?.origin !== 'subagent') break;
			id = session.header.parentSession;
		}
		return childKeys.get(sessionId);
	}
	function members(key) {
		const rows = registry().list();
		const matches = rows.filter(row => workspaceKey(row.id) === key);
		if (matches.length !== 1 || !Array.isArray(matches[0].sessionIds)) return;
		const ids = new Set(matches[0].sessionIds);
		if (rows.some(row => row !== matches[0] && row.sessionIds?.some(id => ids.has(id)))) return;
		for (const session of sessions().list()) {
			if (session.header?.origin === 'subagent' && owner(session.id) === key) ids.add(session.id);
		}
		for (const [id, group] of childKeys) if (group === key) ids.add(id);
		return ids;
	}

	function reason(key) {
		try {
			if (writes.get(key)) return 'memory-write';
			const ids = members(key);
			if (!ids || !subscribed || !jobs()?.list || !agents()?.list) return 'activity-unknown';
			for (const id of ids) if (approvals.get(id)?.size) return 'approval';
			for (const agent of agents().list()) {
				if (!ids.has(agent.session?.id)) continue;
				if (agent.status === 'running') return 'running';
				if (agent.status !== 'idle' || !Array.isArray(agent.inbox?.nextTurn) || !Array.isArray(agent.inbox?.nextStep))
					return 'activity-unknown';
				if (agent.inbox.nextTurn.some(executable) || agent.inbox.nextStep.some(executable)) return 'queued';
			}
			for (const id of ids) {
				if (turns.get(id)?.active) return 'running';
				if (jobs().list(id).some(job => job.owner === id && ['running', 'stopping'].includes(job.status))) return 'job';
			}
		} catch { return 'activity-unknown'; }
	}

	async function confirm(key) {
		const busy = reason(key);
		if (busy || typeof ctx.waterfall !== 'function') return busy;
		const ids = members(key);
		if (!ids) return 'activity-unknown';
		for (const id of ids) {
			const items = await ctx.waterfall('workspace/session-activity', { sessionId: id }, () => Promise.resolve([]));
			const item = items.find(item => item.kind !== 'schedule');
			if (item) return item.kind === 'job' ? 'job' : 'running';
		}
		return reason(key);
	}

	function enter(key) {
		if (!key?.startsWith('ws:')) return () => {};
		writes.set(key, (writes.get(key) ?? 0) + 1);
		work(key, 'memory-write');
		let done = false;
		return () => {
			if (done) return;
			done = true;
			if (writes.get(key) === 1) writes.delete(key);
			else writes.set(key, writes.get(key) - 1);
			reconsider(key);
		};
	}

	function observe(session, event) {
		const id = session.id, type = event.type, data = event.data ?? {};
		if (!['turn/start', 'user/message', 'assistant/message', 'tool/call', 'turn/end', 'approval/asked',
			'approval/decided', 'model/selection', 'workspace-root/change', 'working-directory/change', 'environment/change'].includes(type)) return;
		const task = turns.get(id);
		if (type === 'turn/start') {
			const key = owner(id);
			if (key) turns.set(id, { key, turn: data.turn });
			return;
		}
		if (type === 'model/selection' || type.endsWith('/change')) {
			const key = owner(id);
			if (task && task.key !== key) { task.denied = true; work(task.key, 'stale', true); }
			if (key) invalidate(key, id, type);
			return;
		}
		if (type === 'approval/asked' || type === 'approval/decided') {
			const key = owner(id);
			if (!key) return;
			if (type === 'approval/asked') {
				if (!approvals.has(id)) approvals.set(id, new Set());
				approvals.get(id).add(data.id);
				work(key, 'approval');
			} else {
				approvals.get(id)?.delete(data.id);
				reconsider(key);
			}
			return;
		}
		if (type === 'tool/call') {
			const key = task?.key ?? owner(id);
			if (key) work(key, 'running');
		}
		if (!task) return;
		if (type === 'user/message' && event.surfaceOp === 'append' && executable(data)) {
			task.active = true;
			if (data.source?.kind !== 'user' || event.sourceEventSeqs?.length) {
				work(task.key, 'running');
				return;
			}
			const value = content(data.content);
			task.main = session.header?.origin !== 'subagent' && turnWorkspace(ctx, id) === task.key;
			task.order = ++sequence;
			task.private ||= !value || sensitive(value) || optsOut(value);
			task.denied ||= task.private || paused.has(id);
			if (task.private) veto.add(id);
			else veto.delete(id);
			work(task.key, 'running', task.main, task.order);
		}
		if (type === 'assistant/message' && data.turn === task.turn && event.surfaceOp === 'append' &&
			data.message?.source?.kind === 'model' && !data.interrupted) {
			const answer = content(data.message.content);
			const { provider, model } = data.message.source;
			task.route = { provider, model };
			task.answered = !!answer && !data.message.content.some(block => block.type === 'tool-call');
			if (answer && sensitive(answer)) { task.private = task.denied = true; veto.add(id); }
		}
		if (type === 'turn/end' && task.turn === data.turn) {
			turns.delete(id);
			approvals.delete(id);
			if (task.private) deniedThrough.set(id, now());
			if (task.main && task.answered && !task.denied && data.reason?.kind === 'completed' && owner(id) === task.key) {
				const workspace = workspaceSnapshot(ctx, task.key);
				if (workspace) eligible(task.key, { id, route: task.route, order: task.order, env: environmentStamp(workspace) });
			}
			reconsider(task.key);
		}
	}
	// No listener returns an asynchronous job or propagates an exception into
	// the Host driver, even while the registry itself is being reconfigured.
	function guarded(callback) {
		return (...args) => {
			try { callback(...args); } catch { invalidate(); }
		};
	}
	// The extraction child is replaced on volatile settings updates. Its
	// lifetime must never determine whether we see a turn end or approval.
	ctx.on('session/event', guarded(observe));
	for (const event of ['agent/inbox/inserted', 'agent/inbox/discarded', 'agent/inbox/claimed', 'agent/status', 'agent/disposed']) {
		ctx.on(event, guarded(({ agent, message, status }) => {
			const id = agent.session.id;
			const key = owner(id) ?? turns.get(id)?.key;
			if (!key) return;
			if (agent.session.header?.origin === 'subagent') childKeys.set(id, key);
			if (event === 'agent/disposed') {
				turns.delete(id);
				approvals.delete(id);
				childKeys.delete(id);
			}
			if (status === 'running' || (event === 'agent/inbox/inserted' && executable(message)))
				work(key, 'running');
			else reconsider(key);
		}));
	}
	for (const name of ['llm/adapters-updated', 'llm/models-updated', 'credentials/record-updated', 'credentials/reference-updated'])
		ctx.on(name, guarded(() => invalidate()));
	if (subscribeJobs) ctx.inject(['jobs'], scope => {
		const dispose = scope.jobs.events.subscribe({ owners: 'all' }, guarded(event => {
			const key = event.job?.owner && owner(event.job.owner);
			if (key && event.type === 'registered') work(key, 'job');
			if (key && event.type === 'settled') reconsider(key);
		}));
		subscribed = true;
		scope.effect(() => () => { subscribed = false; dispose?.(); invalidate(); });
	});
	function allowed(id, item) {
		// A new ordinary turn may trigger work. It cannot reauthorize the
		// existing contents of a source that explicitly opted out in this Host.
		return !paused.has(id) && !veto.has(id) &&
			(!item || !deniedThrough.has(id) || Date.parse(item.extracted_at) > deniedThrough.get(id));
	}
	return { enter, reason, confirm, observe: guarded(observe), allowed };
}
