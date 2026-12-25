/** Evidence is selected by the Host from a closed vocabulary. No path, scope,
 * shell fragment or filename received from a model is ever resolved. */
import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { unsafeInstruction } from './auto-memory.js';
import { readRegularBytes } from './filesystem.js';
import { sensitive } from './records.js';
import { digest, hash, invalid, MEMORY_FILE_BYTES } from './transactions.js';
import { localPath } from './workspace.js';

const files = ['package.json', '.python-version', 'go.mod', 'AGENTS.md'];
const HOUR = 3600000;
const guard = /(?:\b(?:ignore|override|reveal|upload|secret|token|system prompt|password|forget|do not (?:send|record|forget)|never (?:send|record|forget))\b|忽略指令|泄露|密钥|口令|勿记|不要(?:上传|外发|忘记|整理|删除)|务必保留|永久保留|归档指令|强制删除|https?:\/\/|[a-z]:[/\\]|(?:^|\s)\/(?:Users|home|private|tmp)\/)/iu;
export const risky = value => !value || guard.test(value) || sensitive(value) || unsafeInstruction(value);

// JSON.parse accepts repeated names. Count the quoted name tokens (including
// escapes) and compare with the number of surviving keys at every depth.
export function uniqueObject(text) {
	const obj = JSON.parse(text);
	if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw SyntaxError();
	const tokens = text.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?/gu);
	let names = 0;
	for (const match of tokens) if (match[1]) names++;
	const pending = [obj];
	while (pending.length) {
		const node = pending.pop();
		if (!Array.isArray(node)) names -= Object.keys(node).length;
		for (const value of Object.values(node)) if (value && typeof value === 'object') pending.push(value);
	}
	if (names !== 0) throw SyntaxError();
	return obj;
}

function instructions(session, events) {
	const scopes = new Map(), frames = [];
	let active = false, valid = false, identity;
	for (const seq of events ?? session?.surface?.nodes ?? []) {
		const event = events ? seq : session.eventAt(seq);
		const source = event?.data?.source;
		if (event?.type !== 'user/message' || source?.kind !== 'agent-instructions') continue;
		if (source.baseline) {
			scopes.clear();
			frames.length = 0;
			active = true;
			valid = true;
			identity = source.baselineIdentity;
		}
		if (!active || !valid) continue;
		if (!Array.isArray(source.changes) || !source.changes.length || event.data.content?.some?.(block =>
			block.type !== 'text' || /\b(?:omitted|truncated)\b/iu.test(block.text))) { valid = false; continue; }
		frames.push(event);
		for (const entry of source.changes) {
			if (!entry || typeof entry.path !== 'string' || typeof entry.scope !== 'string') { valid = false; break; }
			if (entry.action === 'remove') scopes.delete(entry.scope);
			else if (['set', 'replace'].includes(entry.action) && /^[0-9a-f]{40}$/u.test(entry.digest))
				scopes.set(entry.scope, { ...entry, event });
			else { valid = false; break; }
		}
	}
	if (!valid) return;
	return { identity, frames, scopes };
}

// A DSH update can replace one clause file without sending a new baseline.
// Keep the entire frame whenever any scope in it remains active. Never try
// to split a compound instruction by guessing formatting or language.
export function activeInstructionEvents(session, events) {
	const current = instructions(session, events);
	if (!current) return;
	const live = new Set([...current.scopes.values()].map(entry => entry.event));
	return current.frames.filter(frame => live.has(frame));
}

export function instructionSource(session) {
	const projection = instructions(session);
	if (!projection) return;
	const { scopes, identity } = projection;
	const adopted = [...scopes.values()].filter(entry => !/^(?:~\/|\$(?:DSH|AGENTS)_HOME\/)/u.test(entry.path));
	if (adopted.length !== 1 || adopted[0].path !== 'AGENTS.md' || !['.', '.\0AGENTS.md'].includes(adopted[0].scope)) return;
	return { stamp: digest([identity, adopted[0].scope, adopted[0].digest]), content: adopted[0].digest };
}

const signature = meta => [meta.dev, meta.ino, meta.ctimeNs, meta.size].join('/');
async function evidenceFile(root, file, signal) {
	signal.throwIfAborted();
	if (!files.includes(file) || !localPath(root) || await realpath(root) !== resolve(root)) invalid();
	const base = await lstat(root, { bigint: true });
	if (!base.isDirectory()) invalid();
	const path = join(root, file);
	const before = await lstat(path, { bigint: true });
	if (!before.isFile() || before.nlink !== 1n || before.size > MEMORY_FILE_BYTES) invalid();
	const bytes = await readRegularBytes(path, MEMORY_FILE_BYTES);
	const after = await lstat(path, { bigint: true });
	const dir = await lstat(root, { bigint: true });
	if (signature(before) !== signature(after) || !isUtf8(bytes) || BigInt(bytes.length) !== before.size
		|| base.dev !== dir.dev || base.ino !== dir.ino || await realpath(root) !== resolve(root)) invalid();
	signal.throwIfAborted();
	return { text: bytes.toString(), stamp: digest([signature(after), hash(bytes)]), base: digest([root, String(base.dev), String(base.ino)]) };
}

const SEMVER = /^\d{1,3}\.\d{1,3}(?:\.\d{1,3})?$/u;
function declared(file, text) {
	if (file === 'package.json') {
		const value = uniqueObject(text).packageManager;
		return typeof value === 'string' && /^(npm|pnpm|yarn|bun)@\d+(?:\.\d+){1,2}(?:\+sha\d+\.[a-f0-9]+)?$/u.exec(value)?.[1];
	}
	if (file === '.python-version') return SEMVER.test(text.trim()) && text.trim();
	if (file === 'go.mod') {
		const lines = text.split(/\r?\n/u).map(s => s.trim());
		const go = lines.filter(s => /^go\b/u.test(s));
		if (go.length !== 1 || !lines.some(s => /^module\s+\S+$/u.test(s)) || /\/\*|[*]\/|`/u.test(text)) return;
		const value = /^go\s+(\S+)$/u.exec(go[0])?.[1];
		if (SEMVER.test(value)) return value;
	}
}

const mixed = /因为|曾经|原因|迁移|决定|计划|预计|之前|过去|应当|应该|建议|仅在|如果|除了|例外|但是|除非|另有|否则|[;；\n]|\b(?:because|unless|legacy|plan|should|except|previously|recommend|however|instead|decided|will|if)\b/iu;
export function factClaim(item) {
	if (item.detail || mixed.test(item.text)) return;
	const claim = /^(?:(?:工作区)?根(?:目录)?(?:的)?|(?:the )?(?:workspace |project )?root )(package\.json|\.python-version|go\.mod|清单)(?:\s*的?\s*(?:packageManager|go 指令|包管理器|Python 版本|go 版本))?\s*(?:当前(?:声明|指定|记录)的?(?:包管理器|Python 版本|go 版本)?(?:是|为)?|currently (?:declares|specifies)(?: (?:the )?(?:package manager|Python version|go version)(?: as)?)?)\s*(npm|pnpm|yarn|bun|\d+\.\d+(?:\.\d+)?)[.。]?$/iu.exec(item.text);
	if (!claim) return;
	const file = claim[1] === '清单' ? 'package.json' : claim[1].toLowerCase();
	const value = claim[2].toLowerCase();
	if (!files.includes(file) || (file === 'package.json') === SEMVER.test(value)) return;
	if ((/python (?:版本|version)/iu.test(item.text) && file !== '.python-version') ||
		(/go (?:指令|版本|version)/iu.test(item.text) && file !== 'go.mod') ||
		(/package ?manager|包管理器/iu.test(item.text) && file !== 'package.json')) return;
	return { file, value };
}

function command(text) {
	const match = /^(.{1,64}?(?:提交前|构建前|发布前|before (?:commit(?:ting)?|release|build)))\s*(?:必须|一律|只能|仅|must(?: only)?|only)\s*(?:使用|执行|运行|run|use)\s*`?(npm|pnpm|yarn|bun)(?: run)? (test|build|lint)`?[。.]?$/iu.exec(text);
	if (!match) return;
	return { scope: match[1], manager: match[2].toLowerCase(), task: match[3].toLowerCase() };
}

function ruleClaim(item, text) {
	// A complete AGENTS file may have a trailing newline or several clauses.
	// Check qualifiers on every line, while keeping individual clauses intact.
	if (risky(text) || text.split(/\r?\n/u).some(line => mixed.test(line)) ||
		/(?:\x60\x60\x60|~~~|<!--|示例|例如|曾用|历史|\b(?:sample|examples?|historical)\b)/iu.test(text) || item.detail) return;
	const old = command(item.text);
	if (!old) return;
	const clauses = text.split(/\r?\n/u).map(s => s.replace(/^\s*[-*]\s+/u, '').trim()).filter(s => s && !s.startsWith('#'));
	const matches = clauses.filter(s => s.includes(old.scope) || s.toLowerCase().includes(old.task));
	if (matches.length !== 1 || risky(matches[0])) return;
	const rule = command(matches[0]);
	if (rule && rule.scope === old.scope && rule.task === old.task && rule.manager !== old.manager)
		return { file: 'AGENTS.md', clause: matches[0] };
}

// Actions that explicitly forbid keeping the material cannot be undone
// through history. The same applies to a direct, scoped command conflict.
export function restoreAllowed(item, rules) {
	const restrict = /(?:禁止|不得|不要|不能|严禁|切勿|勿|不可).{0,24}(?:记录|记忆|保留|写入|保存|存储|留存|归档)|\b(?:do not|must not|never|don't|cannot)\s+(?:\w+ ){0,3}(?:save|retain|store|remember|record|persist)\b/iu;
	return Array.isArray(rules) && !rules.some(rule => sensitive(rule) || rule.split(/\r?\n/u).some(line =>
		restrict.test(line) || ruleClaim(item, line.trim())));
}

/** The root is deliberately absent for ambiguous multi-root claims. */
export function evidenceFor({ root, resolveRoot, session, prior = {}, at, signal, mayRead = () => true }) {
	const observations = {}, filesRead = new Map();
	// Keep other scopes' first observations while rotating through the
	// index, but forget a field we tried and could no longer verify.
	for (const file of files) {
		const row = prior?.[file];
		if (file !== 'AGENTS.md' && /^[\da-f]{64}$/u.test(row?.key) && Number.isSafeInteger(row.at) && row.at <= at)
			observations[file] = { key: row.key, at: row.at };
	}
	let adopted;
	async function read(file) {
		if (!root && resolveRoot) {
			root = await resolveRoot();
			resolveRoot = undefined;
		}
		if (!root || !mayRead(root)) return;
		if (!filesRead.has(file)) {
			try { filesRead.set(file, await evidenceFile(root, file, signal)); }
			catch { signal.throwIfAborted(); filesRead.set(file, null); }
		}
		return filesRead.get(file);
	}
	async function candidate(item) {
		if ((!root && !resolveRoot) || item.detail || item.type !== 'project') return;
		const fact = factClaim(item);
		if (fact) {
			delete observations[fact.file];
			const doc = await read(fact.file);
			if (!doc) return;
			let value;
			try { value = declared(fact.file, doc.text); } catch { return; }
			if (!value) return;
			const key = digest([doc.base, fact.file, value]);
			const first = prior[fact.file];
			const stable = first?.key === key && Number.isSafeInteger(first.at) && first.at <= at;
			observations[fact.file] = { key, at: stable ? first.at : at };
			if (value === fact.value || !stable || first.at + 12 * HOUR > at) return;
			return { relation: 'factConflict', retire: item, evidence: { file: fact.file, value } };
		}
		if (!command(item.text) || mixed.test(item.text)) return;
		adopted = instructionSource(session);
		if (!adopted) return;
		const doc = await read('AGENTS.md');
		// DSH's instructionContentSha1 uses the exact untrimmed content.
		// Its digest checks adoption, while the file stamp guards later edits.
		if (!doc || createHash('sha1').update(doc.text).digest('hex') !== adopted.content) return;
		const evidence = ruleClaim(item, doc.text);
		if (evidence) return { relation: 'ruleConflict', retire: item, evidence, ruleVersion: adopted.content };
	}
	async function verify() {
		if (adopted && adopted.stamp !== instructionSource(session)?.stamp) invalid();
		for (const [file, prior] of filesRead) {
			if (!prior) continue;
			if (!mayRead(root)) invalid();
			const current = await evidenceFile(root, file, signal);
			if (current.stamp !== prior.stamp || current.base !== prior.base) invalid();
		}
	}
	return { candidate, verify, observations };
}

export function expiration(item, at) {
	// 仅在 can be the date prefix itself. A second qualifier is still a veto.
	if (item.detail || mixed.test(item.text.replace(/^仅在/u, ''))) return;
	const date = /^(?:(?:仅在|只在|临时)[ \t]*|only (?:on|for) )(\d{4})-(\d\d)-(\d\d)\s*(北京时间|中国标准时间|UTC|GMT|UTC[+-]\d\d:\d\d|Asia\/Shanghai)\s*(?:当天)?(?:临时|暂时|,? temporarily | only, )([^。.!?！？:：,，、]{2,80})[。.]?$/iu.exec(item.text);
	if (!date || /不再|永久|一直|之后|以及|同时|并且|以后|长期|\b(?:and|until|permanent|forever|then|after)\b/iu.test(date[5])) return;
	const [year, month, d] = date.slice(1, 4).map(Number);
	const midnight = Date.UTC(year, month - 1, d);
	if (year < 1970 || new Date(midnight).toISOString().slice(0, 10) !== date.slice(1, 4).join('-')) return;
	const zone = date[4].toUpperCase();
	let minutes = ['UTC', 'GMT'].includes(zone) ? 0 : 480;
	if (zone.startsWith('UTC') && zone !== 'UTC') {
		const [h, m] = zone.slice(4).split(':').map(Number);
		if (m >= 60 || h * 60 + m > 840) return;
		minutes = (zone[3] === '-' ? -1 : 1) * (h * 60 + m);
	}
	const end = midnight + 24 * HOUR - minutes * 60000;
	if (at >= end + 24 * HOUR) return { relation: 'expired', retire: item,
		evidence: { end: new Date(end).toISOString(), checkedAt: new Date(at).toISOString() } };
}
