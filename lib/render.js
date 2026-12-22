/** Output limits and safe rendering shared by the host and review code. */
// DSH advertises a token window, but the plugin has no provider tokenizer.
// Use one conservative estimate for reminders and review requests. Count
// both halves of supplementary characters and keep byte caps separate.
export function estimatedTokens(text) {
	let cost = 0;
	for (let i = 0; i < text.length; i++) cost += text.charCodeAt(i) < 128 ? 2 : 9;
	return Math.ceil(cost / 6);
}

/**
 * Truncate a string to at most `maxBytes` UTF-8 bytes without splitting a
 * multi-byte character.
 * @param value - source text.
 * @param maxBytes - byte budget.
 * @returns the longest character-boundary prefix that fits.
 */
export function truncateUtf8(value, maxBytes) {
	const bytes = Buffer.from(value, 'utf8');
	if (bytes.length <= maxBytes) return value;
	let end = Math.max(0, Math.trunc(maxBytes));
	while (end > 0 && (bytes[end] & 0xc0) === 0x80) end -= 1;
	return bytes.subarray(0, end).toString('utf8');
}

/**
 * Escape any literal closing system-reminder tag in user-controlled text.
 * @param text - memory file name or content.
 * @returns text where `</system-reminder>` cannot terminate the frame.
 */
export function escapeSystemReminder(text) {
	if (typeof text !== 'string') throw new TypeError('escapeSystemReminder: text must be a string');
	return text.replace(/<\/system-reminder(?=\s*>)/giu, tag => '<\\' + tag.slice(1));
}
