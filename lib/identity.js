/** Project metadata is host-only. Slugs are display names, never authority. */
import { createHash } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { join } from 'node:path';
import { checkDirectory, readRegularBytes, retryPublication, statIfPresent } from './filesystem.js';

export const IDENTITY_FILE = '.project.json';
export const IDENTITY_BYTES = 65536;
export const projectName = name => /^[-_\p{L}\p{M}\p{N}]+$/u.test(name);
export const workspaceKey = id => typeof id === 'string' && id.trim() && id.isWellFormed()
	&& !/\p{Cc}/u.test(id) && Buffer.byteLength(id) <= 4096 ? 'ws:' + id : null;

export function shortName(name, units, bytes) {
	let text = '', size = 0;
	for (const char of name) {
		size += Buffer.byteLength(char);
		if (text.length + char.length > units || size > bytes) break;
		text += char;
	}
	return text;
}

export function workspaceSlugs({ id, title }) {
	const digest = createHash('sha256').update(id).digest('hex');
	const safe = (typeof title === 'string' ? title : '').normalize('NFC')
		.replace(/[^\p{L}\p{N}\p{M}_-]+/gu, '-').replace(/^[-\p{M}]+|-+$/gu, '') || 'workspace';
	return [8, 16, 32, 64].map(n => shortName(safe, 98 - n, 190 - n) + '--' + digest.slice(0, n));
}

export function legacyIdentity(record) {
	return record && typeof record.path === 'string' && !Object.hasOwn(record, 'kind')
		&& !Object.hasOwn(record, 'version') && !Object.hasOwn(record, 'workspaceId');
}

export function pathIdentity(record) {
	return legacyIdentity(record) || (record?.version === 2 && record.kind === 'path' && !Object.hasOwn(record, 'workspaceId'));
}

// Knowing which ID a copy claims lets us quarantine that ID alone. The
// claim still needs to pass the directory checks below before it is usable.
export function workspaceIdentity(record) {
	return record?.version === 2 && record.kind === 'workspace' && !Object.hasOwn(record, 'path')
		? workspaceKey(record.workspaceId) : null;
}

// The binding is immutable. Refresh display names from DSH, never from
// ownership metadata. A renamed copy cannot authorize itself by its ID alone.
export function boundOwner(record, slug) {
	const key = workspaceIdentity(record);
	if (!key || record.dirName !== slug.normalize('NFC')) return;
	if (record.legacy === undefined && !workspaceSlugs({ id: record.workspaceId, title: record.title }).includes(record.dirName))
		return;
	return key;
}

/** Reject links and changes while opening the identity. All reads are
 * bounded; a transient replacement must not be mistaken for an empty store. */
export async function readIdentity(dir, signal) {
	return retryPublication(async () => {
		if (!(await checkDirectory(dir))) return;
		const file = join(dir, IDENTITY_FILE);
		const meta = await statIfPresent(file, { bigint: true });
		if (!meta) return;
		if (!meta.isFile() || meta.nlink !== 1n || meta.size > IDENTITY_BYTES) throw Error('memory: unsafe identity');
		const bytes = await readRegularBytes(file, IDENTITY_BYTES);
		const current = await statIfPresent(file, { bigint: true });
		if (!current || !current.isFile() || current.nlink !== 1n || current.dev !== meta.dev || current.ino !== meta.ino ||
			current.ctimeNs !== meta.ctimeNs || current.size !== BigInt(bytes.length)) throw Error('memory: identity changed');
		if (!isUtf8(bytes)) throw new SyntaxError('invalid project identity');
		const record = JSON.parse(bytes.toString());
		return { record, identity: createHash('sha256').update(bytes).digest('hex') };
	}, signal);
}
