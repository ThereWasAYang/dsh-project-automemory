/** Owner-only Session panel API. Resolve every path on the Host, including on open. */
import { checkDirectory } from './filesystem.js';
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

async function panelRequest(ctx, config, pending, notices, request) {
	const params = new URL(request.url).searchParams;
	const sessionId = params.get('sessionId');
	const count = params.has('count') ? Number(params.get('count')) : config.recentMemoryCount;
	if (!sessionId || sessionId.length > 256 || /[/\\\0]/u.test(sessionId) || sessionId === '.' || sessionId === '..'
		|| !Number.isInteger(count) || count < 1 || count > MAX_RECENT_COUNT) {
		return json({ error: 'invalid-request' }, 400);
	}
	const open = request.method === 'POST';
	if (open && request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
		return json({ error: 'invalid-content-type' }, 415);
	}
	const { signal } = request;
	try {
		// The always-visible chat dock needs status only, even with the Session panel closed.
		// A changed cwd can still be in the same project. Never expose paths or note text.
		if (!open && params.has('updates')) {
			const session = ctx.sessions.get(sessionId);
			const state = session && notices.get(session);
			const cwd = state && ctx.workingDirectory.get(session);
			const current = cwd && (state.cwd === cwd || state.projectRoot === await findProjectRoot(cwd, config.projectRootMarkers));
			return json({
				enabled: config.autoExtract, now: Date.now(), pending: Boolean(current && pending.has(state.projectRoot)),
				scope: current ? state.scope : undefined, updates: current ? state.updates : [],
			});
		}
		const cwd = await sessionDirectory(ctx, sessionId, signal);
		if (!cwd) return json({ error: 'no-session' }, 404);
		const projectRoot = await findProjectRoot(cwd, config.projectRootMarkers);
		signal.throwIfAborted();
		const location = await resolveProjectLocation({ dshHome: config.dshHome, projectRoot, create: open });
		if (open) return await openDirectory(ctx, location.memoryDir, signal);

		const memoryDir = location?.memoryDir;
		// Sample before reading so a write that finishes during the read triggers a refresh.
		const extracting = pending.has(projectRoot);
		const result = await readRecentMemories(memoryDir, config, count);
		return json({ ...result, defaultCount: config.recentMemoryCount, pending: extracting });
	} catch (error) {
		// Filesystem errors can contain private paths. Never return them to the browser.
		if (error?.code === 'SESSION_QUERY_SESSION_NOT_FOUND') return json({ error: 'no-session' }, 404);
		return json({ error: 'unavailable' }, 503);
	}
}

export function installMemoryPanel(ctx, config, pending, notices) {
	// DSH's exact /api Fetch routes admit only the authenticated owner.
	// Profiles without the Web transport keep the tool and extraction unchanged.
	ctx.inject(['connection', 'sessions'], scope => {
		if (!scope.connection.fetch?.register) return;
		scope.effect(() => scope.connection.fetch.register({
			path: '/api/project-memory/recent',
			methods: ['GET', 'POST'],
			requestBody: 'buffered',
			fetch: request => panelRequest(scope, config, pending, notices, request),
		}), 'project-memory.panel');
	});
}
