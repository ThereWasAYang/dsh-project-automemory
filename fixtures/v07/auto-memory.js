export { HEADER, containsCredential, unsafeInstruction } from '../../lib/auto-memory.js';
export const AUTO_FILE = 'AUTO_MEMORY.md';
/** Legacy v0.7 Markdown, only used to describe migration fixtures. */
export function bullet(key, text, path) {
	return '- **' + key + '**: ' + text + (path ? ' [details](' + path + ')' : '') + '\n';
}
