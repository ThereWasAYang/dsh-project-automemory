/** Handwritten Markdown is outside the formal index. Keep it behind the
 * same project lock, migration gate, file checks and journal as the library. */
import { statIfPresent } from './filesystem.js';
import { readLocked } from './library.js';
import { invalidWindowsName, memoryPathParts } from './paths.js';
import { sensitive } from './records.js';
import { change, commit, guarded, invalid, readText, withProject } from './transactions.js';

export const scratch = (path) =>
	/^notes\/[\p{L}\p{N}_-][\p{L}\p{N}_ .-]*\.md$/u.test(path) &&
	!invalidWindowsName(path.slice(6)) &&
	!sensitive(path);

function requireText(text) {
	if (typeof text !== 'string' || !text.isWellFormed() || text.includes('\0')) invalid('invalid-note');
	return text;
}

function insert(content, args) {
	const at = args.insert_line;
	const text = requireText(args.insert_text);
	const bom = content.startsWith('\uFEFF') ? 1 : 0;
	const body = content.slice(bom);
	const eol = /\r\n?|\n/u.exec(body)?.[0] ?? (text.includes('\r\n') ? '\r\n' : '\n');
	const lines = body.match(/[^\r\n]+(?:\r\n?|\n)?|\r\n?|\n/gu) ?? [];
	if (!Number.isSafeInteger(at) || at < 0 || at > lines.length) invalid('invalid-line');
	const offset = lines.slice(0, at).reduce((n, line) => n + line.length, bom);
	const terminated = /[\r\n]$/u.test(body);
	const prefix = at === lines.length && body && !terminated ? eol : '';
	let inserted = text.replace(/\r\n?|\n/gu, eol);
	if ((at < lines.length || terminated) && !inserted.endsWith(eol)) inserted += eol;
	return content.slice(0, offset) + prefix + inserted + content.slice(offset);
}

function replace(content, args) {
	const before = requireText(args.old_str);
	const after = requireText(args.new_str ?? '');
	const index = content.indexOf(before);
	if (!before || index < 0 || content.indexOf(before, index + 1) !== -1) invalid('match-not-unique');
	return content.slice(0, index) + after + content.slice(index + before.length);
}

export async function handwritten(location, config, path, args, signal, verify) {
	if (!scratch(path) || args.target_id !== undefined) invalid('protected');
	const maxBytes = Math.min(config.maxSourceBytes, 65536);
	const preview = await config.upgrades?.before(location, signal, {
		allowPreview: true,
		writing: args.command !== 'view',
	});
	if (preview && args.command !== 'view') invalid(preview.migration.issue ?? 'migration-busy');
	return withProject(location, signal, async (root) => {
		await verify?.();
		const target = 'memory/' + path;
		const file = await guarded(root, target);
		const meta = file && (await statIfPresent(file));
		if (meta?.isFile() && meta.nlink !== 1) invalid('hard-linked');
		if (meta?.size > maxBytes) invalid('source-limit');
		const original = await readText(root, target, maxBytes);
		if (args.command === 'create') {
			if (original !== null) invalid('already-exists');
		} else if (original === null) invalid('not-found');
		if (args.command === 'view') {
			if (sensitive(original)) invalid('sensitive');
			await verify?.();
			return original;
		}
		const book = await readLocked(root, config, signal);
		if (book.migration?.preview) invalid('migration-required');
		let updated = null;
		const edits = [];
		switch (args.command) {
			case 'create':
				updated = requireText(args.file_text);
				break;
			case 'delete':
				break;
			case 'insert':
				updated = insert(original, args);
				break;
			case 'str_replace':
				updated = replace(original, args);
				break;
			case 'rename': {
				const destination = memoryPathParts(args.new_path).join('/');
				if (!scratch(destination)) invalid('protected');
				if (sensitive(original)) invalid('sensitive');
				const next = 'memory/' + destination;
				if ((await readText(root, next, maxBytes)) !== null) invalid('already-exists');
				edits.push(change(next, null, original));
				break;
			}
			default:
				invalid('invalid-request');
		}
		if (updated !== null) {
			if (Buffer.byteLength(updated) > maxBytes) invalid('source-limit');
			if (sensitive(updated)) invalid('sensitive');
		}
		edits.push(change(target, original, updated));
		await commit(root, edits, signal, { verify });
		return 'Updated handwritten Markdown. This file is outside automatic context and formal memory.';
	});
}
