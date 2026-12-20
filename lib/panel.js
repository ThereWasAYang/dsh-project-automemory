/** Owner-only Session panel API. Resolve every path on the Host, including on open. */
import { contextUsage } from './context.js';
import { checkDirectory } from './filesystem.js';
import { manageMemory } from './management.js';
import { PanelError } from './memory-write.js';
import { findProjectRoot, resolveProjectLocation } from './paths.js';
import { readRecentMemories } from './recent-memory.js';

export const MAX_RECENT_COUNT = 20;

function json(data, status = 200) {
	return Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

async function sessionDirectory(ctx, sessionId, signal) {
	const session = ctx.sessions.get(sessionId);
	if (session) return ctx.workingDirectory.get(session);
	// Viewing a saved conversation need not have activated its Agent.
	const observation = await ctx.get('sessionQuery')?.observeSession(sessionId, { signal });
	if (!observation) return;
	try {
		return observation.projections?.values?.workingDirectory ?? observation.header?.cwd ?? ctx.workingDirectory.defaultDirectory;
	} finally {
		observation[Symbol.dispose]?.();
	}
}

async function openDirectory(ctx, memoryDir, signal) {
	await checkDirectory(memoryDir, true);
	signal.throwIfAborted();
	const desktop = ctx.get('desktopFiles');
	try {
		if (desktop?.canOpen()) {
			await desktop.open({ path: memoryDir }, signal);
			return json({ opened: true });
		}
	} catch {
		// A remote or headless Host may have no usable file manager.
	}
	return json({ opened: false, directory: memoryDir });
}

async function command(request) {
	if (request.headers.get('sec-fetch-site') === 'cross-site') throw new PanelError('forbidden', 403);
	if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
		throw new PanelError('invalid-content-type', 415);
	}
	const text = await request.text();
	if (Buffer.byteLength(text) > 2048) throw new PanelError('invalid-request', 413);
	let body;
	try { body = JSON.parse(text); } catch { /* Rejected below. */ }
	if (body && typeof body === 'object' && !Array.isArray(body)) {
		const { action = 'open', id, paused } = body;
		if (action === 'open') return { action };
		if (action === 'pause' && typeof paused === 'boolean') return { action, paused };
		if (['delete', 'promote', 'detail', 'undo'].includes(action) && typeof id === 'string' && id.length <= 80 && id) {
			return { action, id };
		}
	}
	throw new PanelError('invalid-request', 400);
}

function undoInfo(entry) {
	return entry && { id: entry.journal.id, at: entry.at, keys: entry.keys };
}

/** The always-visible dock needs no memory contents or paths. Older clients
 * request only the conflict and expiry flags, without keys or undo handles. */
async function status(ctx, config, services, sessionId, session, manage) {
	const { notices, pending, extraction, paused } = services;
	const state = session && notices.get(session);
	const cwd = state && ctx.workingDirectory.get(session);
	const current = cwd && (state.cwd === cwd || state.projectRoot === await findProjectRoot(cwd, config.projectRootMarkers));
	const updates = current ? state.updates : [];
	return json({
		enabled: config.autoExtract && !paused.has(sessionId), now: Date.now(),
		pending: Boolean(current && pending.has(state.projectRoot)), scope: current ? state.scope : undefined,
		updates: manage ? updates : updates.map(({ turn, at, changes }) => ({
			turn, at, changes: changes.filter(kind => kind !== 'added'),
		})).filter(item => item.changes.length),
		undo: manage && current ? undoInfo(extraction?.activity.latest(session, state.projectRoot)) : undefined,
	});
}

async function panelRequest(ctx, config, services, request) {
	const params = new URL(request.url).searchParams;
	const sessionId = params.get('sessionId');
	const count = params.has('count') ? Number(params.get('count')) : config.recentMemoryCount;
	const offset = Number(params.get('offset') ?? 0);
	const manage = params.get('manage') === '1';
	if (!sessionId || sessionId.length > 256 || /[/\\\0]/u.test(sessionId) || sessionId === '.' || sessionId === '..'
		|| !Number.isInteger(count) || count < 1 || count > MAX_RECENT_COUNT || !Number.isSafeInteger(offset) || offset < 0) {
		return json({ error: 'invalid-request' }, 400);
	}
	const { signal } = request;
	const { pending, notices, paused, extraction } = services;
	try {
		const operation = request.method === 'POST' ? await command(request) : undefined;
		const session = ctx.sessions.get(sessionId);
		if (!operation && params.has('updates')) return await status(ctx, config, services, sessionId, session, manage);
		const cwd = await sessionDirectory(ctx, sessionId, signal);
		if (!cwd) return json({ error: 'no-session' }, 404);
		signal.throwIfAborted();
		if (operation?.action === 'pause') {
			if (!extraction) throw new PanelError('disabled');
			extraction.setPaused(sessionId, session, operation.paused);
			return json({ paused: operation.paused });
		}
		const projectRoot = await findProjectRoot(cwd, config.projectRootMarkers);
		const root = { dshHome: config.dshHome, projectRoot };
		const open = operation?.action === 'open';
		const location = await resolveProjectLocation({ ...root, create: open, preview: true });
		signal.throwIfAborted();
		if (open) return await openDirectory(ctx, location.memoryDir, signal);

		const memoryDir = location.memoryDir;
		const activity = extraction?.activity;
		if (operation) {
			const { action, id } = operation;
			const result = await manageMemory({
				memoryDir, config, action, id, signal, observeIndex: extraction?.observeIndex,
				journal: action === 'undo' ? activity?.latest(session, projectRoot)?.journal : undefined,
				async verify() {
					const activeCwd = await sessionDirectory(ctx, sessionId, signal);
					if (!activeCwd || await findProjectRoot(activeCwd, config.projectRootMarkers) !== projectRoot
						|| (await resolveProjectLocation({ ...root, create: false }))?.memoryDir !== memoryDir
						|| (action === 'undo' && activity?.latest(session, projectRoot)?.journal.id !== id)) {
						throw new PanelError('stale');
					}
				},
			});
			if (action === 'undo') activity.undoComplete(session, projectRoot, id);
			else if (action !== 'detail') activity?.invalidate(projectRoot);
			return json(result);
		}

		// Sample before reading so a write that finishes during the read triggers a refresh.
		const extracting = pending.has(projectRoot);
		const [result, usage] = await Promise.all([
			readRecentMemories(memoryDir, config, count, { offset, manage, focus: params.get('focus') }),
			manage ? contextUsage(config, session, location, signal) : undefined,
		]);
		const { revision, ...page } = result;
		const data = { ...page, defaultCount: config.recentMemoryCount, pending: extracting };
		if (!manage) return json(data);
		// An external editor may have changed a file between the write and this
		// refresh. Hide obsolete actions and still recheck under the write lock.
		const last = activity?.latest(session, projectRoot);
		const undo = !data.issues.length && last?.journal.revision === revision ? undoInfo(last) : undefined;
		const state = session && notices.get(session);
		const issue = state?.projectRoot === projectRoot ? state.issue : undefined;
		if (issue && !(issue === 'read' && data.issues.length)) data.issues.push(issue);
		return json({ ...data, context: usage, extractionUsage: services.usage.snapshot(sessionId),
			paused: paused.has(sessionId), disabled: config.extractionDisabled, undo });
	} catch (error) {
		if (error instanceof PanelError) return json({ error: error.message }, error.status);
		if (error?.code === 'SESSION_QUERY_SESSION_NOT_FOUND') return json({ error: 'no-session' }, 404);
		// Filesystem and model errors may contain private paths or note text.
		return json({ error: 'unavailable' }, 503);
	}
}

export function installMemoryPanel(ctx, config, services) {
	// DSH's exact /api Fetch routes admit only the authenticated owner.
	// Profiles without the Web transport keep the tool and extraction unchanged.
	ctx.inject(['connection', 'sessions'], scope => {
		if (!scope.connection.fetch?.register) return;
		scope.effect(() => scope.connection.fetch.register({
			path: '/api/project-memory/recent', methods: ['GET', 'POST'], requestBody: 'buffered',
			fetch: request => panelRequest(scope, config, services, request),
		}), 'project-memory.panel');
	});
}
