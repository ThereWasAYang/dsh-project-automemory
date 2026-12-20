/** Optional turn-local evidence. No raw stdout, stderr, descriptions or tool arguments leave the Host. */
import { containsCredential } from './auto-memory.js';

const TRACE_BYTES = 2048;
const SHELL_TOOLS = new Set(['bash', 'pwsh', 'shell', 'powershell']);
const CHECK = /^(?:(?:npm|pnpm|yarn|bun|npx)(?: --filter (?:@[\w.-]+\/)?[\w.-]+)? (?:run |exec )?(?:test|check|lint|build|typecheck|vitest|jest|eslint|tsc|playwright)(?::[a-z][\w-]{0,23})*|node --test|(?:python3? -m |uv run )?(?:pytest|unittest|ruff|mypy)|(?:go|cargo|dotnet|gradle|\.\/gradlew|mvn|make) (?:test|check|build|verify|clippy|vet)|vitest|jest|eslint|tsc)(?= |$)/iu;
// Unknown switches can take arbitrary private values, including the next
// positional argument. Record only checks whose arguments we can classify.
const CHECK_OPTION = /^(?:--|--(?:ci|run|runInBand|coverage|noEmit|verbose|quiet|debug|strict|all|all-targets|all-features|no-cache|frozen-lockfile|offline|workspace|workspaces)|--reporter=(?:verbose|default|dot|basic|list|spec)|-[qvx]+|check|run|test|build|discover|format|\.|\.\/\.\.\.)$/iu;
const CHECK_FILE = /^(?:\.\/)?(?:[\w-]+\/)*[\w.-]+\.(?:[cm]?[jt]sx?|py|go|rs|java|cs|vue|svelte)$/iu;
const ERROR_CODE = /\b(?:EACCES|EPERM|ENOENT|ENOSPC|EADDRINUSE|ECONNREFUSED|ETIMEDOUT|ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|ModuleNotFoundError|ImportError|TypeError|SyntaxError|AssertionError|TS\d{4,5})\b/u;
const INTERRUPTED = /\[(?:still running|timed out|stopped:|killed by signal:|command timed out|shell (?:exited|killed)|sandbox:)|^started background job\b/imu;

function commandSummary(args) {
	if (typeof args !== 'string' || Buffer.byteLength(args) > 4096) return;
	let input;
	try {
		input = JSON.parse(args);
	} catch {
		return;
	}
	if (typeof input?.command !== 'string') return;
	const command = input.command.trim();
	if (!command || input.run_in_background || Buffer.byteLength(command) > 384
		|| containsCredential(command) || /(?:password|passwd|secret|token|api[_-]?key|--auth|authorization|credential|private[_-]?key|--header)/iu.test(command)) return;
	// Keep variable names but no assigned values, shell programs or pipelines.
	const env = [];
	const check = command.replace(/^(?:env +)?(?:[A-Za-z_]\w*=[\w./-]+ +)+/u, prefix => {
		for (const [, name] of prefix.matchAll(/([A-Za-z_]\w*)=/gu)) env.push(name);
		return '';
	}).replaceAll('\\', '/').replace(/ +/gu, ' ');
	const base = CHECK.exec(check)?.[0];
	if (!base || /(?:^|[ /])\.\.(?:[ /]|$)/u.test(check) || /[a-z\d]{20,}/iu.test(base)) return;
	const summary = [base];
	for (const arg of check.slice(base.length).trim().split(' ')) {
		if (!arg) continue;
		if (!CHECK_OPTION.test(arg) && (arg.startsWith('-') || !CHECK_FILE.test(arg))) return;
		if (/[a-z\d]{20,}/iu.test(arg)) {
			// A long opaque value can resemble a source name. Preserve that
			// the check was scoped to a test, without forwarding the argument.
			if (!/\.(?:test|spec)\.[a-z]+$/iu.test(arg)) return;
			summary.push('[test-file]');
		} else summary.push(arg);
	}
	return { command: summary.join(' '), ...(env.length ? { env } : {}) };
}

/** Match completed foreground checks by call ID, including parallel tools finishing out of order. */
export function createToolTrace() {
	const calls = new Map();
	const entries = [];
	return {
		entries,
		call({ name, callId, arguments: args }) {
			if (!callId || typeof callId !== 'string' || callId.length > 256) return;
			calls.delete(callId);
			if (!SHELL_TOOLS.has(name) || calls.size >= 32) return;
			const check = commandSummary(args);
			if (check) calls.set(callId, check);
		},
		result({ message, error, meta }, visibleText) {
			const id = message?.toolCallId ?? message?.source?.callId;
			const check = calls.get(id);
			calls.delete(id);
			if (!check) return;
			const output = visibleText(message.content);
			if ((!output && meta?.exitCode !== 0) || INTERRUPTED.test(output) || containsCredential(output)) return;
			const marker = /\[(?:exit code: |Command finished with exit code )(-?\d+|null)\]\s*$/iu.exec(output);
			if (marker?.[1]?.toLowerCase() === 'null' || meta?.exitCode === null) return;
			const failed = message.isError || error || (marker && Number(marker[1]) !== 0)
				|| (meta?.exitCode !== undefined && meta.exitCode !== 0);
			const code = failed && ERROR_CODE.exec(output)?.[0];
			if (failed && !code) return;
			entries.push({ ...check, status: failed ? 'failed' : 'passed', ...(code ? { error: code } : {}) });
			while (Buffer.byteLength(JSON.stringify(entries)) > TRACE_BYTES) entries.shift();
		},
	};
}
