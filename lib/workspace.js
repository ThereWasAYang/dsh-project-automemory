/** DSH owns the working directory. Never infer a wider workspace from files on disk. */
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

function localPath(path) {
	return typeof path === 'string' && isAbsolute(path) && !/[\p{Cc}]/u.test(path)
		&& !/^[/\\]{2}/u.test(path) && (process.platform !== 'win32' || /^[a-z]:[/\\]/iu.test(path));
}

// get(session) can include the Host's global default. An explicit projection,
// even when equal to that default, is authoritative after workspace-root/change.
function livePath(ctx, session) {
	const service = ctx.workingDirectory;
	if (service.host?.(session)) return;
	const cwd = service.get(session);
	if (!session.header?.cwd && cwd === service.defaultDirectory) {
		const projection = ctx.get('sessionProjections')?.getProjections(session, ['workingDirectory']);
		if (projection?.values?.workingDirectory !== cwd) return;
	}
	return cwd;
}

// Use the same membership and path as DSH's Workspace browser. The
// execution directory can instead point at a temporary checkout. Distinguish
// hosts without a registry (undefined) from an ungrouped session (null).
function registeredPath(ctx, sessionId) {
	const registry = ctx.get('workspaceRegistry');
	if (!registry) return ctx.get('profileContext')?.name === 'web' ? null : undefined;
	let path = null;
	for (const workspace of registry.list()) {
		if (!workspace.sessionIds.includes(sessionId)) continue;
		if (!localPath(workspace.path) || (path && path !== workspace.path)) return null;
		path = workspace.path;
	}
	return path;
}

// Pin the UI path on turn/start even when preloading is disabled.
// Never authorize filesystem access with this synchronous hint alone.
export function turnWorkspace(ctx, sessionId) {
	try {
		return registeredPath(ctx, sessionId);
	} catch {
		return null;
	}
}

async function resolveLocal(path, registered) {
	if (!localPath(path)) return;
	const canonical = await realpath(path);
	// A registered path is already canonical. If its old directory has
	// become a symlink to another project, do not follow that reassignment.
	if (registered && path !== canonical) return;
	if (localPath(canonical) && (await stat(canonical)).isDirectory()) return canonical;
}

export async function sessionWorkspace(ctx, session) {
	try {
		const owner = registeredPath(ctx, session.id);
		const path = owner === undefined ? livePath(ctx, session) : owner;
		const root = await resolveLocal(path, owner !== undefined);
		if (!root || registeredPath(ctx, session.id) !== owner) return;
		if (owner !== undefined || livePath(ctx, session) === path) return root;
	} catch {
		// A missing workspace or an unavailable Host service must not break a conversation.
	}
}

export async function panelWorkspace(ctx, sessionId, signal) {
	const session = ctx.sessions.get(sessionId);
	if (session) return sessionWorkspace(ctx, session);
	// Registry membership covers inactive sessions too. Only a host without
	// that service needs the saved projection and the original header.
	let observation;
	try {
		const owner = registeredPath(ctx, sessionId);
		if (owner !== undefined) {
			const root = await resolveLocal(owner, true);
			return registeredPath(ctx, sessionId) === owner ? root : undefined;
		}
		observation = await ctx.get('sessionQuery')?.observeSession(sessionId, { signal });
		if (!observation || observation.projections?.values?.workingDirectoryHost) return;
		const path = observation.projections?.values?.workingDirectory ?? observation.header?.cwd;
		return await resolveLocal(path, false);
	} catch {
		return;
	} finally {
		observation?.[Symbol.dispose]?.();
	}
}

// Missing memory directories still have a reserved identity for this operation.
// Another writer may initialize the SAME workspace while a model is thinking.
export function sameLocation(previous, next) {
	return !!next && previous.slug === next.slug
		&& (!previous.memoryDir || previous.memoryDir === next.memoryDir)
		&& (!next.projectRoot || previous.projectRoot === next.projectRoot);
}

/** Only a scheduling hint. A startup scan never assigns memory to a session. */
export async function startupWorkspaces(ctx) {
	const fallback = ctx.workingDirectory.defaultDirectory;
	const current = localPath(fallback) ? await realpath(fallback).catch(() => undefined) : undefined;
	const roots = new Set();
	if (current) roots.add(current);
	// Workspace.path is already canonical. Do not touch potentially offline
	// mounts merely because their workspaces remain in the UI.
	try {
		for (const workspace of ctx.get('workspaceRegistry')?.list?.() ?? []) {
			if (localPath(workspace.path)) roots.add(workspace.path);
		}
	} catch {
		// The registry is optional during Host startup.
	}
	return { current, roots };
}
