/** Resolve the owner the Host assigned to a Session. A workspace's main
 * directory is a migration hint, never its identity. No Git discovery. */
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { workspaceKey } from './identity.js';

// Desktop runs the Web UI and workspace registry under its own profile name.
// The registry can still be starting when the plugin is activated.
export function isWorkspaceProfile(ctx) {
	const name = ctx.get?.('profileContext')?.name;
	return name === 'web' || name === 'desktop';
}

export function localPath(path) {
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

function keyOf(workspace) {
	if (workspace.id !== undefined) return workspaceKey(workspace.id);
	// Only path-only legacy adapters can omit an ID. A 0.4 environment
	// without its owning record must never fall back to a path.
	return workspace.defaultEnvironmentId === undefined && localPath(workspace.path) ? workspace.path : null;
}

// An absent registry in a CLI (undefined) and an ungrouped Session (null)
// have different semantics. Never infer membership from cwd or an environment.
function registeredOwner(ctx, sessionId) {
	const registry = ctx.get('workspaceRegistry');
	if (!registry) return isWorkspaceProfile(ctx) ? null : undefined;
	const all = registry.list();
	const members = all.filter(w => Array.isArray(w.sessionIds) && w.sessionIds.includes(sessionId));
	if (members.length !== 1) return null;
	const owner = members[0];
	if (owner.id !== undefined && all.some(w => w !== owner && w.id === owner.id)) return null;
	if (registry.resolveBySession) {
		const resolved = registry.resolveBySession(sessionId);
		if (!resolved || resolved.id !== owner.id || (owner.id === undefined && resolved.path !== owner.path)) return null;
	}
	return keyOf(owner);
}

function environment(registry, workspace) {
	if (workspace.defaultEnvironmentId === undefined)
		return { main: workspace.path, directories: [workspace.path] };
	const id = workspace.defaultEnvironmentId;
	const store = registry.environments;
	const main = store.mainDirectory(id);
	const saved = store.require ? store.require(id) : store.get?.(id);
	const directories = saved?.resources?.filter(item => item.kind === 'dir').map(item => item.path) ?? [main];
	if ((saved?.id !== undefined && saved.id !== id) || !directories.includes(main)) throw Error('invalid environment');
	return { main, directories };
}

/** Snapshot, not a capability. Only one workspace with this canonical main
 * directory may claim its unbound legacy store. Never probe the other roots. */
export function workspaceSnapshot(ctx, key) {
	const registry = ctx.get('workspaceRegistry');
	if (!registry) return;
	const rows = registry.list();
	const matches = rows.filter(row => keyOf(row) === key);
	if (matches.length !== 1) return;
	const owner = matches[0];
	let details;
	try {
		details = environment(registry, owner);
	} catch {
		return;
	}
	const { main, directories } = details;
	if (!localPath(main) || !directories.every(localPath)) return;
	const unique = rows.every(row => {
		if (row === owner) return true;
		try {
			const other = environment(registry, row).main;
			return localPath(other) && other !== main;
		} catch {
			// An unresolvable entry might have this same main directory.
			return false;
		}
	});
	return { id: owner.id, title: owner.title, main, directories, unique };
}

// Pin the logical key even before a turn's first step, including when
// preloading is disabled. The Host may reuse a cwd across multiple projects.
export function turnWorkspace(ctx, sessionId) {
	try {
		return registeredOwner(ctx, sessionId);
	} catch {
		return null;
	}
}

export async function resolveLocal(path, registered) {
	if (!localPath(path)) return;
	try {
		const canonical = await realpath(path);
		// A registered path is already canonical. If its old directory has
		// become a symlink to another project, do not follow that reassignment.
		if (registered && path !== canonical) return;
		if (localPath(canonical) && (await stat(canonical)).isDirectory()) return canonical;
	} catch (error) {
		if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
	}
}

async function verifiedOwner(ctx, sessionId, owner) {
	if (!owner) return;
	const key = isAbsolute(owner) ? await resolveLocal(owner, true) : owner;
	if (registeredOwner(ctx, sessionId) === owner) return key;
}

export async function sessionWorkspace(ctx, session) {
	try {
		const owner = registeredOwner(ctx, session.id);
		if (owner !== undefined) return await verifiedOwner(ctx, session.id, owner);
		const path = livePath(ctx, session);
		const root = await resolveLocal(path, false);
		if (root && registeredOwner(ctx, session.id) === undefined && livePath(ctx, session) === path) return root;
	} catch {
		// A missing workspace or an unavailable Host service must not break a conversation.
	}
}

export async function panelWorkspace(ctx, sessionId, signal, sessions = ctx.sessions) {
	const session = sessions.get(sessionId);
	if (session) return sessionWorkspace(ctx, session);
	let observation;
	try {
		const owner = registeredOwner(ctx, sessionId);
		if (owner !== undefined) return await verifiedOwner(ctx, sessionId, owner);
		observation = await ctx.get('sessionQuery')?.observeSession(sessionId, { signal });
		if (!observation || observation.projections?.values?.workingDirectoryHost) return;
		const path = observation.projections?.values?.workingDirectory ?? observation.header?.cwd;
		const root = await resolveLocal(path, false);
		if (registeredOwner(ctx, sessionId) === undefined) return root;
	} catch {
		return;
	} finally {
		observation?.[Symbol.dispose]?.();
	}
}

export function sameLocation(previous, next) {
	if (!next) return false;
	const key = previous.ownerKey ?? previous.projectRoot;
	if ((next.ownerKey ?? next.projectRoot ?? key) !== key) return false;
	if (previous.identity && previous.identity !== next.identity) return false;
	// An ID-based preview reserves no filename. The title could have changed
	// or a concurrent allocation may have needed a longer suffix.
	if (key?.startsWith('ws:') && !previous.memoryDir && !previous.projectDir) return true;
	return previous.slug === next.slug && (!previous.memoryDir || previous.memoryDir === next.memoryDir);
}

/** Only a scheduling hint. A startup scan never assigns memory to a session. */
export async function startupWorkspaces(ctx) {
	const fallback = ctx.workingDirectory.defaultDirectory;
	const current = localPath(fallback) ? await realpath(fallback).catch(() => undefined) : undefined;
	const roots = new Set();
	if (current) roots.add(current);
	try {
		for (const workspace of ctx.get('workspaceRegistry')?.list?.() ?? []) {
			const key = keyOf(workspace);
			if (key) roots.add(key);
		}
	} catch {
		// The registry is optional during Host startup.
	}
	return { current, roots };
}
