/** Safe error codes for the owner UI and model-facing tools. */
export class PanelError extends Error {
	constructor(code, status = 409) {
		super(code);
		this.status = status;
	}
}

/** Keep failures to inspect old data distinct from a destination that
 * cannot store a backup. Never interpolate a private filename into errors. */
export async function inspectSource(operation, signal) {
	try {
		return await operation();
	} catch (error) {
		signal?.throwIfAborted();
		if (error instanceof PanelError) throw error;
		if (['ENOENT', 'ESTALE', 'EBUSY', 'EAGAIN', 'ETIMEDOUT', 'EIO'].includes(error.code))
			throw new PanelError('migration-changed');
		throw new PanelError('migration-unsafe');
	}
}

/** Both migration directions expose the same safe recovery diagnostics. */
export function migrationIssue(error) {
	if (error.code === 'ENOSPC' || error.code === 'EDQUOT') return 'backup-space';
	if (error instanceof PanelError) return error.message === 'unreadable' ? 'migration-unsafe' : error.message;
	if (['ENOENT', 'ESTALE'].includes(error.code)) return 'migration-changed';
	if (error.code === 'EACCES' || error.code === 'EPERM' || error.code === 'EROFS') return 'backup-access';
	return 'backup-failed';
}
