/**
 * Pure path helpers for the `dsh-project-automemory` bundle.
 *
 * This module deliberately depends only on Node.js builtins: it owns the
 * project-slug layout under `$DSH_HOME/projects`, upward project-root
 * discovery, memory-directory display spelling, and the lexical containment
 * rules that keep every memory path inside one project's memory directory.
 * Keeping these helpers free of plugin-runtime imports makes them unit
 * testable in isolation.
 *
 * @module dsh-project-automemory/paths
 */

import { createHash } from 'node:crypto';
import { readdir, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, parse, resolve, sep } from 'node:path';
import { checkDirectory, isInternalName, publishText, readRegularBytes, statIfPresent, withDirectoryLock } from './filesystem.js';

/** Directory under the DSH home that holds one directory per project. */
const PROJECTS_DIRECTORY_NAME = 'projects';

/** Both transaction replay and record validation use this fixed layout. */
export const MEMORY_TYPES = Object.freeze(['Character', 'experience', 'project', 'reference']);
// Pre-release v8 files can still be referenced by an index or recovery
// journal. Recognize their physical directory without offering a fifth type.
export const STORED_TYPES = Object.freeze([...MEMORY_TYPES, 'feedback']);

/** Identity file inside a project directory that records the project path. */
const PROJECT_IDENTITY_FILE = '.project.json';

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

/**
 * Find the nearest ancestor directory (including `cwd`) that contains any of
 * the given marker names.
 *
 * Walking stops at the filesystem root and never leaves it. Only ENOENT and
 * ENOTDIR count as "marker absent"; any other fs error is rethrown so a
 * permission or I/O failure is not silently misread as "no project root".
 * @param cwd - absolute directory to start from.
 * @param markers - marker file or directory names, for example `.git`.
 * @returns the nearest directory containing a marker, or `cwd` when none does.
 * @throws TypeError for a non-absolute `cwd`, a non-array `markers`, or an
 * invalid marker entry.
 */
export async function findProjectRoot(cwd, markers) {
	if (typeof cwd !== 'string' || !isAbsolute(cwd)) {
		throw new TypeError('findProjectRoot: cwd must be an absolute path');
	}
	if (!Array.isArray(markers)) {
		throw new TypeError('findProjectRoot: markers must be an array');
	}
	for (const marker of markers) {
		if (typeof marker !== 'string' || marker.length === 0) {
			throw new TypeError('findProjectRoot: every marker must be a non-empty string');
		}
	}
	const start = resolve(cwd);
	let current = start;
	for (;;) {
		for (const marker of markers) {
			try {
				await stat(join(current, marker));
				return canonicalProjectPath(current);
			} catch (error) {
				if (!isAbsentError(error)) throw error;
			}
		}
		const parent = dirname(current);
		if (parent === current) return canonicalProjectPath(start);
		current = parent;
	}
}

/**
 * Use the disk spelling on macOS and Windows. Lowercasing would incorrectly
 * merge distinct projects on case-sensitive APFS or NTFS volumes.
 */
async function canonicalProjectPath(path) {
	const absolute = resolve(path);
	if (!['win32', 'darwin'].includes(process.platform)) return absolute;
	try {
		return await realpath(absolute);
	} catch (error) {
		if (!isAbsentError(error)) throw error;
		return absolute;
	}
}

/** Return "free" only for a missing or empty directory. Never adopt unowned memory. */
async function projectOwnership(projectDir, projectPath) {
	const directory = await statIfPresent(projectDir);
	if (!directory) return 'free';
	if (directory.isSymbolicLink()) throw new Error(`memory: refusing symbolic link project directory "${projectDir}"`);
	if (!directory.isDirectory()) return 'occupied';
	const file = join(projectDir, PROJECT_IDENTITY_FILE);
	const identity = await statIfPresent(file);
	if (!identity) return (await readdir(projectDir)).length === 0 ? 'free' : 'occupied';
	if (!identity.isFile()) return 'occupied';
	try {
		const parsed = JSON.parse((await readRegularBytes(file)).toString('utf8'));
		if (typeof parsed?.path !== 'string' || !isAbsolute(parsed.path) || parsed.path.includes('\0')) return 'occupied';
		if (parsed.path === projectPath) return 'owned';
		// An existing identity can use an 8.3 alias such as RUNNER~1. Compare
		// on-disk spellings without resolving a path on an unrelated drive or share.
		if (['win32', 'darwin'].includes(process.platform) && parse(parsed.path).root.toLowerCase() === parse(projectPath).root.toLowerCase()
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
 * @returns verified absolute paths, or just `{ slug }` for an unclaimed preview. Other read-only misses return undefined.
 * @throws TypeError when `dshHome` or `projectRoot` is invalid.
 */
export async function resolveProjectLocation({ dshHome, projectRoot, create = true, preview = false } = {}) {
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
	const location = (slug) => {
		const projectDir = join(projectsDir, slug);
		return { slug, projectDir, projectRoot: projectPath, memoryDir: join(projectDir, 'memory'), projectFile: join(projectDir, PROJECT_IDENTITY_FILE) };
	};
	// Reuse verified legacy long slugs, but never allocate another one.
	const legacy = projectPath.replaceAll('\\', '/').replace(/\/+$/u, '').replace(SLUG_UNSAFE_CHARACTERS, '-');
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
	async function legacyLocation() {
		if (!['win32', 'darwin'].includes(process.platform)) return;
		const folders = await readdir(projectsDir, { withFileTypes: true });
		for (const entry of folders.sort((a, b) => a.name.localeCompare(b.name))) {
			if (!entry.isDirectory() || !/^[-a-z0-9_]+$/iu.test(entry.name) || existing.includes(entry.name)) continue;
			const candidate = location(entry.name);
			try {
				if (await projectOwnership(candidate.projectDir, projectPath) === 'owned') return candidate;
			} catch (error) {
				if (!isAbsentError(error) && !['EACCES', 'EPERM', 'ELOOP'].includes(error.code)) throw error;
			}
		}
	}
	const old = await legacyLocation();
	if (old) return old;
	if (!create) {
		if (!preview) return;
		if (!free) throw new Error('memory: unable to verify ownership of any project directory');
		return { slug: free };
	}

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
		await checkDirectory(available.projectDir, true);
		const payload = { path: projectPath, createdAt: new Date().toISOString() };
		await publishText(available.projectFile, `${JSON.stringify(payload, null, 2)}\n`, { exclusive: true });
		return available;
	});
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


/** Reverse lookup for upgrades only. A copied folder is not a registered
 * project. Mark *both* copies ambiguous even if one has the normal slug.
 * Do not probe network shares or unrelated Windows volumes at startup. */
export async function migrationRegistry(home, signal, activeRoot) {
	const projects = join(resolve(home), PROJECTS_DIRECTORY_NAME);
	const rows = new Map();
	if (!(await checkDirectory(resolve(home))) || !(await checkDirectory(projects))) return rows;
	const seen = new Map();
	for (const entry of await readdir(projects, { withFileTypes: true })) {
		signal?.throwIfAborted();
		if (!entry.isDirectory() || !/^[-a-z0-9_]+$/iu.test(entry.name)) continue;
		const slug = entry.name,
			projectDir = join(projects, slug);
		const row = {
			slug,
			projectDir,
			memoryDir: join(projectDir, 'memory'),
			projectFile: join(projectDir, PROJECT_IDENTITY_FILE),
		};
		try {
			if (!(await checkDirectory(projectDir)) || !(await statIfPresent(row.memoryDir))) continue;
			rows.set(projectDir, row);
			const st = await statIfPresent(row.projectFile);
			if (!st?.isFile() || st.nlink !== 1 || st.size > 65536) continue;
			const bytes = await readRegularBytes(row.projectFile, 65536);
			const path = JSON.parse(bytes.toString()).path;
			if (typeof path !== 'string' || !isAbsolute(path) || /[\p{Cc}]/u.test(path)) continue;
			if (/^[/\\]{2}/u.test(path)) continue;
			const spelled = resolve(path);
			// A currently open secondary drive or external volume is already
			// reachable. Do not resolve paths on other, possibly offline mounts.
			const drive = (p) => parse(p).root.toLowerCase();
			const volume = (p) => /^\/(?:Volumes|Network|net)\/[^/]+/iu.exec(p)?.[0]?.normalize('NFC').toLowerCase();
			const local =
				process.platform === 'win32'
					? drive(spelled) === drive(resolve(home)) || (activeRoot && drive(spelled) === drive(activeRoot))
					: process.platform === 'darwin' &&
						(!volume(spelled) || volume(spelled) === volume(activeRoot ?? ''));
			const canonical = local ? await canonicalProjectPath(spelled) : spelled;
			row.projectRoot = canonical;
			row.identity = createHash('sha256').update(bytes).digest('hex');
			const key =
				!local && ['win32', 'darwin'].includes(process.platform)
					? canonical.normalize('NFC').toLowerCase()
					: canonical;
			const previous = seen.get(key);
			if (previous) {
				previous.verified = false;
				continue;
			}
			seen.set(key, row);
			const accepts = (value) => {
				const digest = sha1Hex(value);
				const old = value.replaceAll('\\', '/').replace(/\/+$/u, '').replace(SLUG_UNSAFE_CHARACTERS, '-');
				return [encodeProjectSlug(value), old].some((base) =>
					[base, base + '-' + digest.slice(0, 8), base + '-' + digest].includes(slug)
				);
			};
			row.verified = accepts(spelled) || accepts(canonical);
		} catch {
			// Keep an unreadable candidate in the registry as ineligible.
			signal?.throwIfAborted();
		}
	}
	return rows;
}
