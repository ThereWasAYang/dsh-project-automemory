/** Multi-file changes share the project's directory lock with memory tools.
 * Check the exact input before each replacement. In particular a failed
 * promotion may never lose the only copy of an automatic note.
 */
import { unlink } from 'node:fs/promises';
import { publishText, readRegularBytes, retryWindows, statIfPresent } from '../../lib/filesystem.js';

export class PanelError extends Error {
	constructor(code, status = 409) {
		super(code);
		this.status = status;
	}
}

async function replace({ path, before, after, mode }) {
	const expected = before === undefined ? undefined : Buffer.from(before);
	async function verify() {
		if (expected === undefined) {
			if (await statIfPresent(path)) throw new PanelError('stale');
		} else {
			const bytes = await readRegularBytes(path, expected.length);
			if (!bytes.equals(expected)) throw new PanelError('stale');
		}
	}
	try {
		if (after === undefined) {
			// An editor may replace the file while a Windows sharing lock clears.
			await retryWindows(async () => { await verify(); await unlink(path); });
		} else {
			await verify();
			await publishText(path, after, { mode, exclusive: before === undefined });
		}
	} catch (error) {
		if (['ENOENT', 'ENOTDIR', 'EEXIST'].includes(error.code)) throw new PanelError('stale');
		throw error;
	}
}

/** Only call while holding the project lock. Restore prior writes when a
 * subsequent file fails, unless an external editor has since replaced them. */
export async function writeChanges(changes, signal) {
	const written = [];
	try {
		for (const change of changes) {
			if (change.before === change.after) continue;
			signal.throwIfAborted();
			await replace(change);
			written.push(change);
		}
	} catch (error) {
		for (const change of written.reverse()) {
			// One file can already belong to an external edit. Still attempt
			// all other restorations and preserve the original failure.
			await replace({ ...change, before: change.after, after: change.before }).catch(() => {});
		}
		throw error;
	}
}
