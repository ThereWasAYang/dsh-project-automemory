/**
 * Pure path helpers for the `dsh-project-automemory` bundle.
 *
 * This module deliberately depends only on Node.js builtins: it owns the
 * workspace layout under `$DSH_HOME/projects`, memory-directory display
 * spelling, and the lexical containment
 * rules that keep every memory path inside one project's memory directory.
 * Keeping these helpers free of plugin-runtime imports makes them unit
 * testable in isolation.
 *
 * @module dsh-project-automemory/paths
 */

import { createHash } from 'node:crypto';
import { readdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, parse, resolve, sep } from 'node:path';
import { checkDirectory, isInternalName, publishNewDirectory, readRegularBytes, retryPublication, statIfPresent, withDirectoryLock } from './filesystem.js';
import { PanelError } from './memory-write.js';
import {
	boundOwner, IDENTITY_FILE, legacyIdentity, pathIdentity, projectName, readIdentity, workspaceIdentity, workspaceKey,
} from './identity.js';

/** Directory under the DSH home that holds one directory per project. */
const PROJECTS_DIRECTORY_NAME = 'projects';

/** Both transaction replay and record validation use this fixed layout. */
export const MEMORY_TYPES = Object.freeze(['Character', 'experience', 'project', 'reference']);
// Pre-release v8 files can still be referenced by an index or recovery
// journal. Recognize their physical directory without offering a fifth type.
export const STORED_TYPES = Object.freeze([...MEMORY_TYPES, 'feedback']);

/** Matches every character that is not allowed in a project slug. */
const SLUG_UNSAFE_CHARACTERS = /[^A-Za-z0-9_-]/gu;

/**
 * Compute the lowercase SHA-1 hex digest of a string or byte array.
 *
 * Paths.js exposes this tiny helper so `store.js` can re-export it without a
 * circular import; stores use the same digest for snapshots and identities.
 * @param value - UTF-8 string or bytes to digest.
 * @returns 40-character lowercase hex digest.
 */
export function sha1Hex(value) {
	if (typeof value !== 'string' && !(value instanceof Uint8Array)) {
		throw new TypeError('sha1Hex: value must be a string or Uint8Array');
	}
	return createHash('sha1').update(value).digest('hex');
}

/**
 * Whether an fs error means "this name is absent" rather than a real failure.
 * @param error - error thrown by an fs/promises call.
 * @returns true for ENOENT and ENOTDIR.
 */
function isAbsentError(error) {
	return error !== null && typeof error === 'object' && (error.code === 'ENOENT' || error.code === 'ENOTDIR');
}

/**
 * Encode an absolute project path as a filesystem-safe slug.
 *
 * Backslashes are normalized to forward slashes, trailing slashes are
 * stripped, and every character outside `[A-Za-z0-9_-]` is replaced by `-`.
 * Repeated dashes are intentionally preserved because collapsing them could
 * make two different paths share one slug.
 * @param absoluteProjectPath - absolute path of the project directory.
 * @returns slug such as `-Users-yang-Work-Project`.
 * @throws TypeError when the argument is not a non-empty string.
 */
export function encodeProjectSlug(absoluteProjectPath) {
	if (typeof absoluteProjectPath !== 'string') {
		throw new TypeError('encodeProjectSlug: project path must be a string');
	}
	if (absoluteProjectPath.trim().length === 0) {
		throw new TypeError('encodeProjectSlug: project path must not be empty');
	}
	const posixPath = absoluteProjectPath.replaceAll('\\', '/');
	// The filesystem root itself normalizes to "/" so it still produces a slug.
	const trimmedPath = posixPath.replace(/\/+$/u, '') || '/';
	const slug = trimmedPath.replace(SLUG_UNSAFE_CHARACTERS, '-');
	// Leave room for collision suffixes, lock names and staged files on Windows.
	return slug.length > 100 ? slug.slice(0, 80) + '-' + sha1Hex(trimmedPath).slice(0, 12) : slug;
}

// Older stores identified the project by its real path. Resolve aliases
// on every platform without conflating case-sensitive siblings.
// Offline legacy paths still need their stored spelling for migration.
export async function canonicalProjectPath(path) {
	const absolute = resolve(path);
	try {
		return await realpath(absolute);
	} catch (error) {
		if (!isAbsentError(error)) throw error;
		return absolute;
	}
}

// The v0.7 spelling can differ from today's canonical path. A copied
// directory with an arbitrary name never grants ownership via its JSON alone.
function legacySlug(path) {
	return (path.replaceAll('\\', '/').replace(/\/+$/u, '') || '/').replace(SLUG_UNSAFE_CHARACTERS, '-');
}

function ownsSlug(path, slug) {
	const short = encodeProjectSlug(path);
	const old = legacySlug(path);
	if (slug === short || slug === old) return true;
	const digest = sha1Hex(path);
	return [short, old].some(base => slug === base + '-' + digest.slice(0, 8) || slug === base + '-' + digest);
}

/** Reserve only a missing name. An existing empty folder may belong to someone else. */
async function projectOwnership(projectDir, projectPath, aliasSlug) {
	const directory = await statIfPresent(projectDir);
	if (!directory) return 'free';
	if (directory.isSymbolicLink()) throw new Error(`memory: refusing symbolic link project directory "${projectDir}"`);
	if (!directory.isDirectory()) return 'occupied';
	const file = join(projectDir, IDENTITY_FILE);
	const identity = await statIfPresent(file);
	if (!identity) return 'occupied';
	if (!identity.isFile() || identity.nlink !== 1 || identity.size > 65536) return 'occupied';
	try {
		const parsed = JSON.parse((await retryPublication(() => readRegularBytes(file, 65536))).toString('utf8'));
		if (!pathIdentity(parsed)) return 'occupied';
		if (typeof parsed?.path !== 'string' || !isAbsolute(parsed.path) || /[\p{Cc}]/u.test(parsed.path)) return 'occupied';
		if (aliasSlug && !ownsSlug(resolve(parsed.path), aliasSlug)) return 'occupied';
		if (parsed.path === projectPath) return 'owned';
		// An existing identity can use an 8.3 alias such as RUNNER~1. Compare
		// on-disk spellings without resolving a path on an unrelated drive or share.
		if (mayResolve(parsed.path, [projectPath])
			&& await canonicalProjectPath(parsed.path) === projectPath) return 'owned';
		return 'occupied';
	} catch (error) {
		if (error instanceof SyntaxError) return 'occupied';
		throw error;
	}
}

/**
 * Resolve the on-disk location of one project's private memory directory.
 *
 * The base directory is `join(dshHome, "projects", encodeProjectSlug(project))`.
 * When that slug is already identified as a different project path (two paths
 * can encode to the same slug), a `sha1(path)[0..8]` suffix is appended, and a
 * full SHA-1 suffix is the final fallback. The project directory is created on
 * demand; the returned `memoryDir` is NOT created here because `store.js` owns
 * memory-directory creation.
 * @param options - resolution inputs.
 * @param options.dshHome - absolute DeepSeek Harness home directory.
 * @param options.projectRoot - absolute project root directory.
 * @param options.create - when false, look up existing ownership without creating anything.
 * @param options.preview - on a read-only miss, return just a prospective display slug, never an unverified path.
 * @param options.pollCache - optional, per-Host hints used only by read-only status polling.
 * @param options.beforeClaim - recheck the request's workspace under the registry lock before allocation.
 * @returns verified absolute paths, or just `{ slug }` for an unclaimed preview. Other read-only misses return undefined.
 * @throws TypeError when `dshHome` or `projectRoot` is invalid.
 */
export async function resolveProjectLocation({
	dshHome, projectRoot, create = true, preview = false, pollCache, beforeClaim, signal,
} = {}) {
	if (typeof dshHome !== 'string' || dshHome.trim().length === 0) {
		throw new TypeError('resolveProjectLocation: dshHome must be a non-empty string');
	}
	if (typeof projectRoot !== 'string' || projectRoot.trim().length === 0) {
		throw new TypeError('resolveProjectLocation: projectRoot must be a non-empty string');
	}
	if (!isAbsolute(projectRoot)) {
		throw new TypeError('resolveProjectLocation: projectRoot must be an absolute path');
	}
	const resolvedDshHome = resolve(dshHome);
	const projectPath = await canonicalProjectPath(projectRoot);
	const baseSlug = encodeProjectSlug(projectPath);
	const digest = sha1Hex(projectPath);
	const projectsDir = join(resolvedDshHome, PROJECTS_DIRECTORY_NAME);
	if (!await checkDirectory(resolvedDshHome, create) || !await checkDirectory(projectsDir, create)) {
		return preview ? { slug: baseSlug } : undefined;
	}
	const variants = slug => [slug, `${slug}-${digest.slice(0, 8)}`, `${slug}-${digest}`];
	const candidates = variants(baseSlug);
	const location = slug => ({ ...directoryLocation(projectsDir, slug), projectRoot: projectPath });
	// Reuse verified legacy long slugs, but never allocate another one.
	const legacy = legacySlug(projectPath);
	const existing = legacy.length > 100
		? candidates.concat(variants(legacy).filter(slug => slug.length <= 255)) : candidates;
	// Writers only need the registry lock when allocating a new identity.
	let free;
	for (const slug of existing) {
		const candidate = location(slug);
		const ownership = await projectOwnership(candidate.projectDir, projectPath);
		if (ownership === 'owned') return candidate;
		if (ownership === 'free' && candidates.includes(slug)) free ??= slug;
	}
	// v0.7 encoded the caller's spelling. APFS /var vs /private/var,
	// Unicode, junctions and Windows short paths may all use other slugs.
	async function aliasMatches(slug) {
		try {
			return await projectOwnership(join(projectsDir, slug), projectPath, slug) === 'owned';
		} catch {
			// An unreadable, stale or concurrently removed *other* folder
			// cannot grant ownership or block all unrelated workspaces.
			return false;
		}
	}
	async function legacyLocation() {
		// Polls carry no notes. A cached miss can only defer a badge.
		// Recheck hits even when the containing directory has not changed.
		const cache = !create && pollCache;
		let stamp;
		if (cache) {
			const dir = await statIfPresent(projectsDir, { bigint: true });
			if (!dir?.isDirectory()) throw new Error('memory: invalid projects directory');
			stamp = [dir.dev, dir.ino, dir.mtimeNs, dir.ctimeNs].join('/');
			const hint = cache.get(projectPath);
			if (hint?.stamp === stamp && hint.until > performance.now()) {
				if (!hint.slug) return;
				if (await aliasMatches(hint.slug)) return location(hint.slug);
			}
			cache.delete(projectPath);
		}
		const folders = (await readdir(projectsDir, { withFileTypes: true }))
			.filter(entry => entry.isDirectory() && /^[-a-z0-9_]+$/iu.test(entry.name) && !existing.includes(entry.name));
		let match;
		for (let i = 0; i < folders.length; i += 8) {
			const batch = folders.slice(i, i + 8);
			const owned = await Promise.all(batch.map(entry => aliasMatches(entry.name)));
			for (const [index, found] of owned.entries()) {
				if (!found) continue;
				if (match) throw new Error('memory: ambiguous legacy project ownership');
				match = location(batch[index].name);
			}
		}
		if (cache) {
			if (cache.size >= 32) cache.delete(cache.keys().next().value);
			cache.set(projectPath, { stamp, until: performance.now() + 12000, slug: match?.slug });
		}
		return match;
	}
	if (!create) {
		const old = await legacyLocation();
		if (old) return old;
		if (!preview) return;
		if (!free) throw new Error('memory: unable to verify ownership of any project directory');
		return { slug: free };
	}

	// One fresh alias scan inside the allocation lock. No polling hint
	// can cause a second store to be created for an existing workspace.
	pollCache?.delete(projectPath);
	return withDirectoryLock(projectsDir, async () => {
		let available;
		for (const slug of existing) {
			const candidate = location(slug);
			const ownership = await projectOwnership(candidate.projectDir, projectPath);
			if (ownership === 'owned') return candidate;
			if (ownership === 'free' && candidates.includes(slug)) available ??= candidate;
		}
		const existingAlias = await legacyLocation();
		if (existingAlias) return existingAlias;
		if (!available) throw new Error('memory: unable to verify ownership of any project directory');
		await beforeClaim?.(available);
		const payload = { version: 2, kind: 'path', path: projectPath, createdAt: new Date().toISOString() };
		await publishNewDirectory(available.projectDir, IDENTITY_FILE, `${JSON.stringify(payload, null, 2)}\n`, {
			signal, verify: beforeClaim && (() => beforeClaim(available)),
		});
		return available;
	}, signal);
}

/** Ask the filesystem about case aliases, including case-sensitive Windows and macOS volumes. */
export async function matchesMemoryFile(memoryDir, name, expected) {
	if (name === expected) return true;
	if (name.toLowerCase() !== expected.toLowerCase()) return false;
	const [actual, wanted] = await Promise.all([name, expected].map(file => statIfPresent(join(memoryDir, file), { bigint: true })));
	return Boolean(actual?.isFile() && wanted?.isFile() && actual.dev === wanted.dev && actual.ino === wanted.ino);
}

/** Device names are reserved even with an extension or a space before the dot. */
export function invalidWindowsName(name) {
	return /[<>:"|?*\p{Cc}]|[. ]$/u.test(name)
		|| /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/iu.test(name);
}

/**
 * Render the symbolic model-facing spelling of a memory directory.
 * @param homeDisplay - symbolic home display such as `~/.dsh` or `$DSH_HOME`.
 * @param slug - project slug.
 * @returns `${homeDisplay}/projects/${slug}/memory` with POSIX separators.
 */
export function memoryDirectoryDisplay(homeDisplay, slug) {
	if (typeof homeDisplay !== 'string' || typeof slug !== 'string') {
		throw new TypeError('memoryDirectoryDisplay: homeDisplay and slug must be strings');
	}
	const normalizedHome = homeDisplay.replaceAll('\\', '/').replace(/\/+$/u, '');
	return `${normalizedHome}/${PROJECTS_DIRECTORY_NAME}/${slug}/memory`;
}

/**
 * Validate a model-supplied path even before a project directory exists.
 *
 * Accepted forms mirror the model-facing `memory` tool: omitted, `null`,
 * empty, `/`, `/memories`, and `/memories/` all name the memory directory
 * itself; a leading `/memories/` prefix is optional; a leading `/` means
 * "relative to the memory directory"; backslashes are treated as separators.
 * @param requestedPath - model-supplied path.
 * @returns validated path components, empty for the memory root.
 * @throws TypeError or Error with a `memory: ` prefixed message on invalid input.
 */
export function memoryPathParts(requestedPath) {
	if (requestedPath === undefined || requestedPath === null) return [];
	if (typeof requestedPath !== 'string') {
		throw new TypeError(`memory: path must be a string, got ${typeof requestedPath}`);
	}
	if (requestedPath.includes('\0')) {
		throw new Error(`memory: path must not contain NUL bytes`);
	}
	const posixPath = requestedPath.replaceAll('\\', '/');
	let relativePath = posixPath;
	if (relativePath.startsWith('/memories/')) relativePath = relativePath.slice('/memories/'.length);
	else if (relativePath === '/memories') relativePath = '';
	relativePath = relativePath.replace(/^\/+/u, '');
	const segments = [];
	for (const segment of relativePath.split('/')) {
		if (segment.length === 0 || segment === '.') continue;
		if (segment === '..') {
			throw new Error(`memory: path "${requestedPath}" must not contain ".." segments`);
		}
		if (isInternalName(segment) || (process.platform === 'win32' && invalidWindowsName(segment))) {
			throw new Error(`memory: invalid or reserved path component "${segment}"`);
		}
		segments.push(segment);
	}
	return segments;
}

/** Resolve validated components and verify lexical containment. The store
 * checks for symlinks before accessing the actual file or its parents.
 */
export function resolveMemoryPath(memoryDir, requestedPath) {
	if (typeof memoryDir !== 'string' || memoryDir.length === 0) {
		throw new TypeError('resolveMemoryPath: memoryDir must be a non-empty string');
	}
	const segments = memoryPathParts(requestedPath);
	if (segments.length === 0) return memoryDir;
	const target = join(memoryDir, ...segments);
	const base = memoryDir.endsWith(sep) ? memoryDir.slice(0, -1) : memoryDir;
	if (target !== base && !target.startsWith(`${base}${sep}`)) {
		throw new Error(`memory: path "${requestedPath}" escapes the project memory directory`);
	}
	return target;
}


// Never probe a network share or an unrelated removable volume merely
// because it occurs in an old identity file.
function volume(path) {
	if (process.platform === 'win32') return parse(path).root.toLowerCase();
	if (process.platform === 'linux')
		return /^\/(?:(?:mnt|net)\/[^/]+|(?:run\/)?media\/[^/]+(?:\/[^/]+)?)/u.exec(path)?.[0];
	return /^\/(?:Volumes|Network|net)\/[^/]+/iu.exec(path)?.[0]?.normalize('NFC').toLowerCase();
}

export function mayResolve(path, roots) {
	if (/^[/\\]{2}/u.test(path)) return false;
	const target = volume(path);
	return !target || roots.some((root) => volume(root) === target);
}

/** Never use a decoded path as a storage location. All paths are derived
 * from directory entries below the verified projects directory. */
export function directoryLocation(projects, slug) {
	const projectDir = join(projects, slug);
	return { slug, projectDir, memoryDir: join(projectDir, 'memory'), projectFile: join(projectDir, IDENTITY_FILE) };
}

export function bindingKey(record, slug) {
	const key = boundOwner(record, slug);
	if (!key || record.legacy === undefined) return key;
	if (!legacyIdentity(record.legacy) || !isAbsolute(record.legacy.path)) return;
	// The old spelling may be a symlink or a volume that is now offline.
	if (ownsSlug(resolve(record.legacy.path), slug) ||
		(typeof record.main === 'string' && isAbsolute(record.main) && ownsSlug(record.main, slug))) return key;
}

/** Scan only host metadata. A full lookup must see conflicting owners and
 * read failures even in a folder whose display name is no longer current. */
export async function projectIdentities(projects, signal, checkMemory = false) {
	const folders = (await readdir(projects, { withFileTypes: true }))
		.filter(e => !isInternalName(e.name) && (e.isDirectory() || (e.isSymbolicLink() && projectName(e.name))));
	const rows = [];
	for (let i = 0; i < folders.length; i += 8) {
		signal?.throwIfAborted();
		const batch = await Promise.all(folders.slice(i, i + 8).map(async ({ name }) => {
			const row = directoryLocation(projects, name);
			try {
				if (!(await checkDirectory(row.projectDir))) return;
				if (checkMemory) row.hasMemory = !!(await statIfPresent(row.memoryDir));
				const info = await readIdentity(row.projectDir, signal);
				if (info) Object.assign(row, info);
				if (!checkMemory && projectName(name) &&
					!(pathIdentity(row.record) && typeof row.record.path === 'string' && isAbsolute(row.record.path)) &&
					!workspaceIdentity(row.record) && await statIfPresent(row.memoryDir))
					throw Error('memory: unverified project identity');
			} catch (error) {
				signal?.throwIfAborted();
				row.error = error;
			}
			return row;
		}));
		rows.push(...batch.filter(Boolean));
	}
	return rows;
}

/** Only a registered main directory can match an old store. Secondary
 * roots never participate, even if one of them shares its parent. */
export async function matchesLegacy(row, main, paths) {
	const path = row.record?.path;
	if (!legacyIdentity(row.record) || !isAbsolute(path) || /[\p{Cc}]/u.test(path) ||
		!mayResolve(path, [main])) return false;
	const spelled = resolve(path);
	if (spelled !== main) {
		const real = paths?.get(spelled) ?? await canonicalProjectPath(spelled);
		paths?.set(spelled, real);
		if (real !== main) return false;
	}
	if (!ownsSlug(spelled, row.slug) && !ownsSlug(main, row.slug)) throw new PanelError('migration-owner');
	return true;
}

/** Reverse lookup for upgrades only. Duplicate owners, even a copy with
 * an incorrect name, make both registrations ineligible for conversion. */
export async function migrationRegistry(home, signal, activeRoot) {
	const roots = activeRoot ? [resolve(home), activeRoot] : [resolve(home)];
	const projects = join(resolve(home), PROJECTS_DIRECTORY_NAME);
	const rows = new Map();
	if (!(await checkDirectory(resolve(home))) || !(await checkDirectory(projects))) return rows;
	const seen = new Map();
	for (const entry of await projectIdentities(projects, signal, true)) {
		signal?.throwIfAborted();
		const { record, error, hasMemory, ...row } = entry;
		// A copied descriptor is still a duplicate even if it has no
		// memory directory yet. Only actual libraries need scheduling.
		if (hasMemory && (projectName(row.slug) || record)) rows.set(row.projectDir, row);
		if (!record || error) continue;
		try {
			let key;
			if (record.workspaceId !== undefined) {
				key = workspaceKey(record.workspaceId);
				if (!key) continue;
				row.ownerKey = key;
				row.verified = bindingKey(record, row.slug) === key;
			} else {
				const path = record.path;
				if (!pathIdentity(record) || typeof path !== 'string' || !isAbsolute(path) ||
					/[\p{Cc}]/u.test(path) || /^[/\\]{2}/u.test(path)) continue;
				const spelled = resolve(path);
				const local = mayResolve(spelled, roots);
				const canonical = local ? await canonicalProjectPath(spelled) : spelled;
				if (!local) row.unresolvedVolume = true;
				row.projectRoot = canonical;
				row.legacy = legacyIdentity(record);
				key = !local && ['win32', 'darwin'].includes(process.platform)
					? canonical.normalize('NFC').toLowerCase() : canonical;
				row.verified = ownsSlug(spelled, row.slug) || ownsSlug(canonical, row.slug);
			}
			const previous = seen.get(key);
			if (previous) {
				previous.verified = row.verified = false;
			} else seen.set(key, row);
		} catch {
			signal?.throwIfAborted();
			row.verified = false;
		}
	}
	return rows;
}
