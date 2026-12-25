/** DSH reports uncached input separately from cache reads and writes.
 * totalTokens, when available, already includes output (including reasoning).
 * Some adapters omit zero cache buckets. Do not invent a cache hit when the
 * total has an unexplained remainder and the read bucket is unknown.
 */
const count = value => Number.isSafeInteger(value) && value >= 0;

function counters(usage) {
	const { inputTokens: uncached, cacheReadTokens: read, cacheWriteTokens: write,
		outputTokens: output, totalTokens: total } = usage ?? {};
	const result = { output: count(output) ? output : undefined };
	if (!count(uncached) || (read !== undefined && !count(read)) || (write !== undefined && !count(write))) return result;
	const known = uncached + (read ?? 0) + (write ?? 0);
	if (!count(known)) return result;
	let input = known;
	if (total !== undefined && count(output)) {
		if (!count(total) || total - output < known
			|| (read !== undefined && write !== undefined && total - output !== known)) return result;
		input = total - output;
	}
	result.input = input;
	if (read !== undefined) result.read = read;
	else if (input === known && total !== undefined && count(output)) result.read = 0;
	return result;
}

/** Owned by the parent plugin, so a live configuration edit or a temporary
 * session detach does not reset the totals. No prompts, routes or responses.
 */
export function createExtractionUsage(ledger) {
	const sessions = new Map();
	function trim() {
		// Never evict a running request or change the owner's pause choice.
		if (sessions.size <= 1024) return;
		for (const [id, entry] of sessions) {
			if (!entry.inFlight) sessions.delete(id);
			if (sessions.size <= 1024) break;
		}
	}
	function begin(sessionId, context) {
		const finish = ledger?.begin(context);
		if (context?.purpose === 'dream') return finish ?? (() => {});
		const state = sessions.get(sessionId) ?? { calls: 0, inFlight: 0, incomplete: false, pairedInput: 0 };
		sessions.delete(sessionId);
		sessions.set(sessionId, state);
		state.calls++;
		state.inFlight++;
		trim();
		let settled = false;
		return (usage, details) => {
			if (settled) return;
			settled = true;
			finish?.(usage, details);
			state.inFlight--;
			trim();
			const { input, output, read } = counters(usage);
			const hasOutput = count(output) && count((state.output ?? 0) + output);
			if (hasOutput) state.output = (state.output ?? 0) + output;
			const hasInput = count(input) && count((state.input ?? 0) + input);
			if (!hasOutput || !hasInput || !count(read)) state.incomplete = true;
			if (!hasInput) return;
			state.input = (state.input ?? 0) + input;
			if (!count(read)) return;
			state.read = (state.read ?? 0) + read;
			state.pairedInput += input;
		};
	}
	function snapshot(sessionId) {
		const state = sessions.get(sessionId);
		return {
			calls: state?.calls ?? 0,
			...(state?.inFlight ? { inFlight: state.inFlight } : {}),
			inputTokens: state?.input ?? null,
			cacheReadTokens: state?.read ?? null,
			hitRate: state?.pairedInput ? state.read / state.pairedInput : null,
			outputTokens: state?.output ?? null,
			incomplete: state?.incomplete ?? false,
		};
	}
	return { begin, snapshot, ledger };
}
