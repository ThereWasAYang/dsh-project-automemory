/** One sample per actual auxiliary request. Keep conversation totals separate. */
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, readdir, rmdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate as yieldThread } from 'node:timers/promises';
import { publishText, statIfPresent, withDirectoryLock } from './filesystem.js';
import { alive, checkOwner, metadata, privateDirectory, privateBytes, privateFile } from './private.js';
import { shortName, workspaceKey } from './identity.js';

const count = value => Number.isSafeInteger(value) && value >= 0;
const DAY = 86400000;
const WINDOWS = new Map([['1h', [3600000, 12]], ['24h', [DAY, 12]], ['7d', [7 * DAY, 14]], ['30d', [30 * DAY, 15]]]);
const PART = 4 * 1024 * 1024, LIMIT = 32 * PART, LINE = 2048;
const idPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
const filePattern = /^([1-9]\d{0,9})-([0-9a-f-]{36})-(\d{1,8})\.ndjson$/u;
const writerPattern = /^([1-9]\d{0,9})-([0-9a-f-]{36})\.active$/u;
const purposes = ['memory', 'dream'];
const sign = (key, value) => createHmac('sha256', key).update(JSON.stringify(value)).digest('hex');
const tag = (key, owner) => sign(key, ['usage-1', owner]);
const day = time => new Date(time).toISOString().slice(0, 10);
const failure = (reason, status = 409) => { throw Object.assign(Error(reason), { reason, status }); };

export function normalizeUsage(sample, { finished = true } = {}) {
	if (!sample) return { quality: 'unknown' };
	const { inputTokens: uncached, cacheReadTokens: read, cacheWriteTokens: write,
		outputTokens: output, totalTokens: total, reasoningTokens: reasoning } = sample;
	const partial = { quality: 'partial' };
	if (!finished || [uncached, read, write, output, total, reasoning].some(n => n !== undefined && !count(n))
		|| (count(output) && reasoning > output)) return partial;
	const minimum = (uncached ?? 0) + (read ?? 0) + (write ?? 0);
	if (!count(minimum + (output ?? 0)) || total < minimum + (output ?? 0)) return partial;
	if (!count(output) || (!count(uncached) && !count(total)))
		return count(total) ? { quality: 'totalOnly', total } : partial;
	const input = count(total) ? total - output : minimum;
	if (input !== minimum && count(uncached) && count(read) && count(write)) return partial;
	// DSH normalizes its adapters to *uncached* input and may omit zero
	// buckets. Only infer a missing zero if the reported parts prove it.
	const cacheRead = read ?? (count(uncached) && count(total) && minimum === input ? 0 : undefined);
	return { quality: 'complete', input, output, total: input + output,
		...(count(cacheRead) ? { cacheRead, pairedInput: input } : {}) };
}

export function emptyUsage() {
	return { calls: 0, pending: 0, complete: 0, totalOnly: 0, partial: 0, unknown: 0,
		total: null, input: null, output: null, unsplit: null, cacheRead: null, pairedInput: null, hitRate: null };
}

export function addUsage(stat, sample) {
	stat.calls++;
	const { quality, total, input, output, cacheRead, pairedInput } = sample;
	const fields = quality === 'complete' ? { total, input, output, ...(count(cacheRead) ? { cacheRead, pairedInput } : {}) }
		: quality === 'totalOnly' ? { total, unsplit: total } : {};
	if (Object.entries(fields).some(([name, value]) => !count(value) || !count((stat[name] ?? 0) + value))) {
		stat.partial++;
		return;
	}
	stat[quality]++;
	for (const [name, value] of Object.entries(fields)) stat[name] = (stat[name] ?? 0) + value;
	stat.hitRate = stat.pairedInput ? stat.cacheRead / stat.pairedInput : null;
}

function valid(row) {
	if (row?.v !== 1 || !idPattern.test(row.attemptId) || !count(row.at) || row.at > 8640000000000000
		|| !purposes.includes(row.purpose) || !/^(?:[a-f0-9]{64}|unassigned)$/u.test(row.workspaceTag)
		|| !count(row.timeoutAt) || row.timeoutAt < row.at) return false;
	if (row.endedAt === undefined) return row.quality === undefined;
	if (!count(row.endedAt)) return false;
	switch (row.quality) {
		case 'unknown': case 'partial': return true;
		case 'totalOnly': return count(row.total);
		case 'complete': return count(row.input) && count(row.output) && count(row.total) && row.total === row.input + row.output
			&& (row.cacheRead === undefined ? row.pairedInput === undefined
				: count(row.cacheRead) && row.cacheRead <= row.input && row.pairedInput === row.input);
		default: return false;
	}
}

async function inventory(dir, now, prune, since = 0) {
	let bytes = 0, scanned = 0, gaps = false;
	const files = [];
	for (const folder of (await readdir(dir, { withFileTypes: true })).sort((a, b) => b.name.localeCompare(a.name))) {
		if (!/^\d{4}-\d\d-\d\d$/u.test(folder.name)) continue;
		if (!folder.isDirectory()) { gaps = true; continue; }
		const daily = await privateDirectory(dir, folder.name);
		const expired = folder.name < day(now - 32 * DAY);
		if (!prune && (folder.name < day(since) || folder.name > day(now))) continue;
		for (const name of await readdir(daily)) {
			const marker = writerPattern.exec(name);
			const match = marker ?? filePattern.exec(name);
			if (!match || !idPattern.test(match[2])) { gaps = true; continue; }
			const path = join(daily, name), pid = Number(match[1]);
			try {
				const stat = await privateFile(path);
				if (marker && (await privateBytes(path, 64)).toString() !== match[2]) { gaps = true; continue; }
				if (expired && prune && !alive(pid)) { await unlink(path); continue; }
				if (marker) {
					if (!alive(pid)) gaps = true;
					continue;
				}
				bytes += stat.size;
				if (expired) continue;
				if (stat.size > PART || scanned + stat.size > LIMIT) { gaps = true; continue; }
				scanned += stat.size;
				files.push({ path, pid, day: folder.name, stat });
			} catch (error) { if (error.code !== 'ENOENT' || !marker) gaps = true; }
		}
		if (expired && prune) await rmdir(daily).catch(() => {});
	}
	return { files, bytes, gaps };
}

// Read the prefix visible at the watermark. A concurrent append can only be
// included on the next refresh. Do not parse a torn line as a final sample.
async function readPart(file, accept, signal) {
	const handle = await open(file.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
	let gaps = false;
	try {
		const stat = checkOwner(await handle.stat());
		if (stat.ino !== file.stat.ino || stat.dev !== file.stat.dev || stat.nlink !== 1) throw Error('unsafe shard');
		const buffer = Buffer.allocUnsafe(65536);
		let tail = '', offset = 0;
		while (offset < file.stat.size) {
			signal?.throwIfAborted();
			const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, file.stat.size - offset));
			if (!bytesRead) throw Error('short shard');
			offset += bytesRead;
			const lines = (tail + buffer.toString('latin1', 0, bytesRead)).split('\n');
			tail = lines.pop();
			if (tail.length > LINE) tail = '!'; // keep the invalid prefix until the next newline
			for (const line of lines) {
				try {
					if (line.length > LINE) throw Error();
					const row = JSON.parse(line);
					if (!valid(row) || day(row.at) !== file.day) throw Error();
					accept(row, file.pid);
				} catch { gaps = true; }
			}
			await yieldThread();
		}
		return gaps || !!tail;
	} finally { await handle.close(); }
}

function group() {
	return { all: emptyUsage(), memory: emptyUsage(), dream: emptyUsage() };
}
function credit(group, row) {
	addUsage(group.all, row);
	addUsage(group[row.purpose], row);
}

function aggregate(events, asOf, window, allowed) {
	const [width, size] = WINDOWS.get(window), since = asOf - width;
	const byWorkspace = new Map(), byPurpose = group();
	const series = () => Array.from({ length: size }, (_, i) => ({ at: since + i * width / size, ...group() }));
	const buckets = series();
	let gaps = false;
	for (const row of events.values()) {
		if (!row || row.at < since || row.at >= asOf) continue;
		const ref = allowed.get(row.workspaceTag);
		if (!ref) { gaps = true; continue; }
		const index = Math.floor((row.at - since) * size / width);
		if (!byWorkspace.has(ref)) byWorkspace.set(ref, { byPurpose: group(), buckets: series() });
		const scoped = byWorkspace.get(ref);
		for (const counter of [byPurpose, buckets[index], scoped.byPurpose, scoped.buckets[index]]) credit(counter, row);
	}
	return { since, asOf, byWorkspace, byPurpose, buckets, gaps };
}

async function append(path, line, expected) {
	const flags = constants.O_WRONLY | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0);
	const handle = await open(path, expected ? flags : flags | constants.O_CREAT | constants.O_EXCL, 0o600);
	try {
		const stat = checkOwner(await handle.stat());
		if (!stat.isFile() || stat.nlink !== 1 || stat.size !== expected) throw Error('unsafe writer');
		if ((await handle.write(line)).bytesWritten !== line.byteLength) throw Error('short write');
	} finally { await handle.close(); }
}

/** Owner-only HTTP routes re-resolve the registry before returning any numbers.
 * Unrecognized tags are quarantined if deletion cannot be proven. */
export function createUsageLedger(home, { registry, profileDir, now = Date.now } = {}) {
	const writer = randomUUID(), secret = randomBytes(32), queue = [], snapshots = new Map();
	const workspaceRef = key => sign(secret, key).slice(0, 32);
	const markers = new Map();
	let context, initializing, writing, retryTimer, droppedAt = -1, retryAt = 0, retries = 0, part = 0, current, closed = false;
	const started = now();
	async function initialize() {
		let root, scope = 'owner';
		try { root = await metadata(home); }
		catch (error) {
			if (!profileDir || profileDir === home) throw error;
			root = await metadata(profileDir);
			scope = 'profile';
		}
		const keys = join(root, 'usage-key.json'), dir = await privateDirectory(root, 'usage', 'v1');
		if (!await statIfPresent(keys)) {
			const value = { key: randomBytes(32).toString('hex'), since: started };
			try { await publishText(keys, JSON.stringify(value), { exclusive: true, durable: true }); }
			catch (error) { if (error.code !== 'EEXIST') throw error; }
		}
		const { key, since } = JSON.parse(await privateBytes(keys, 256));
		if (!/^[0-9a-f]{64}$/u.test(key) || !count(since)) throw Error('invalid usage key');
		return { key: Buffer.from(key, 'hex'), since, dir, scope, bytes: 0, root, keys };
	}

	async function ensureContext() {
		if (!context) {
			initializing ??= initialize().finally(() => { initializing = undefined; });
			context = await initializing;
		}
		return context;
	}
	async function writable() {
		if (now() < retryAt) throw Error('usage unavailable');
		const state = await ensureContext();
		if (state.checked === undefined || now() - state.checked >= 60000 || state.bytes + LINE >= LIMIT) {
			const info = await inventory(state.dir, now(), true);
			state.bytes = info.bytes;
			state.checked = now();
			if (state.bytes + LINE >= LIMIT) throw Error('usage full');
		}
		return state;
	}
	async function mark(state, date) {
		const daily = await privateDirectory(state.dir, date);
		const path = join(daily, `${process.pid}-${writer}.active`);
		if (!markers.has(path)) {
			const job = publishText(path, writer, { exclusive: true }).catch(error => { markers.delete(path); throw error; });
			markers.set(path, job);
		}
		await markers.get(path);
		return daily;
	}
	async function ready() {
		if (closed || queue.length >= 4094) throw Error('usage unavailable');
		if (writing) await writing;
		const state = await writable();
		await mark(state, day(now()));
		return state;
	}
	async function writeRow(entry) {
		const state = await writable();
		const date = day(entry.row.at);
		const row = { ...entry.row, workspaceTag: entry.owner ? tag(state.key, entry.owner) : 'unassigned' };
		const line = Buffer.from(JSON.stringify(row) + '\n');
		if (line.length > LINE) throw Error('oversized event');
		if (!current || current.date !== date || current.size + line.length > PART) {
			const daily = await mark(state, date);
			current = { path: join(daily, `${process.pid}-${writer}-${++part}.ndjson`), date, size: 0 };
		}
		await append(current.path, line, current.size);
		current.size += line.length;
		state.bytes += line.length;
	}
	async function drain() {
		try {
			while (queue.length) {
				await writeRow(queue[0]);
				queue.shift();
			}
			retryAt = retries = 0;
		} catch {
			retryAt = now() + 30000;
			context = current = undefined;
			// Keep pending attempts for a bounded retry. A failed append
			// may already exist on disk. attemptId deduplicates replays.
			if (!closed && ++retries <= 3) {
				clearTimeout(retryTimer);
				retryTimer = setTimeout(resume, 30050).unref();
			}
		} finally { writing = undefined; }
	}
	function resume() {
		if (queue.length && !writing && now() >= retryAt) {
			clearTimeout(retryTimer);
			writing = drain();
		}
		return writing;
	}
	function enqueue(owner, row) {
		if (queue.length >= 4096) { droppedAt = now(); resume(); return; }
		queue.push({ owner, row });
		resume();
	}
	function begin({ ownerKey, operation, purpose = 'memory', trigger, runId, timeoutMs = 180000, onSample }) {
		const owner = ownerKey?.startsWith('ws:') ? ownerKey : null;
		const at = now();
		const row = { v: 1, attemptId: randomUUID(), at, timeoutAt: at + timeoutMs, purpose,
			operation, ...(trigger && { trigger }), ...(runId && { runId }) };
		enqueue(owner, row);
		onSample?.({ quality: 'pending' });
		let done = false;
		return (sample, details) => {
			if (done) return;
			done = true;
			const value = normalizeUsage(sample, details);
			enqueue(owner, { ...row, endedAt: now(), outcome: details?.outcome ?? 'ok', ...value });
			onSample?.(value);
		};
	}

	// A missing workspace is ambiguous. Only the owner's authoritative
	// workspaces-table deletion event grants anonymous historical aggregation.
	async function removed(state) {
		const file = join(state.root, 'removed-v1.json');
		if (!await statIfPresent(file)) return [];
		const record = JSON.parse(await privateBytes(file, 256 * 1024));
		if (!Array.isArray(record.rows) || record.signature !== sign(state.key, ['removed-v1', record.rows])) {
			throw Error('invalid deletion record');
		}
		return record.rows.filter(([tag, at]) => /^[0-9a-f]{64}$/u.test(tag) && count(at)
			&& at >= now() - 33 * DAY && at <= now());
	}
	async function deletion(owner) {
		if (!owner?.startsWith('ws:')) return;
		const state = await ensureContext();
		const rows = registry?.();
		if (!Array.isArray(rows) || rows.some(row => !workspaceKey(row.id) || workspaceKey(row.id) === owner)) return;
		await withDirectoryLock(state.root, async () => {
			const list = new Map(await removed(state));
			list.set(tag(state.key, owner), now());
			const entries = [...list].slice(-2048);
			await publishText(join(state.root, 'removed-v1.json'), JSON.stringify({
				rows: entries, signature: sign(state.key, ['removed-v1', entries]),
			}), { durable: true });
		}, AbortSignal.timeout(1000));
		snapshots.clear();
	}
	function visible(state, deleted) {
		const rows = registry?.();
		if (!Array.isArray(rows)) failure('unavailable', 403);
		const allowed = new Map([['unassigned', 'unassigned']]), workspaces = [];
		for (const { id, title } of rows) {
			const owner = workspaceKey(id);
			if (!owner) failure('unavailable', 403);
			const token = tag(state.key, owner);
			if (allowed.has(token)) failure('unavailable', 403);
			const ref = workspaceRef(owner);
			allowed.set(token, ref);
			const name = typeof title === 'string' ? shortName(title.replace(/[\p{Cc}\p{Cf}]/gu, '').trim(), 128, 384) : '';
			workspaces.push({ ref, name });
		}
		const counts = new Map();
		for (const item of workspaces) counts.set(item.name, (counts.get(item.name) ?? 0) + 1);
		for (const item of workspaces) if (!item.name || counts.get(item.name) > 1) {
			let n = 4;
			while (n < 32 && workspaces.some(other => other !== item && other.name === item.name
				&& other.ref.startsWith(item.ref.slice(0, n)))) n++;
			item.suffix = item.ref.slice(0, n);
		}
		for (const [token] of deleted) if (!allowed.has(token)) allowed.set(token, 'removed');
		return { allowed, workspaces, auth: sign(secret, [workspaces, deleted]) };
	}

	async function query({ window = '24h', workspace = 'all', snapshot, signal } = {}) {
		if (!WINDOWS.has(window)) failure('invalid', 400);
		const state = await ensureContext();
		let degraded = false;
		const deleted = await removed(state).catch(() => { degraded = true; return []; });
		const scope = visible(state, deleted);
		if (workspace !== 'all' && workspace !== 'unassigned' && !scope.workspaces.some(row => row.ref === workspace))
			failure('unavailable', 403);
		const asOf = now();
		for (const [id, item] of snapshots) if (item.until <= asOf) snapshots.delete(id);
		let item = snapshots.get(snapshot);
		if (snapshot !== undefined && (!item || item.window !== window || item.auth !== scope.auth))
			failure('snapshot-expired');
		if (!item) {
			const pending = queue.slice();
			const events = new Map();
			const since = asOf - WINDOWS.get(window)[0];
			const info = await inventory(state.dir, asOf, false, since);
			const first = day(since);
			let gaps = degraded || droppedAt >= since || retryAt > 0 || info.gaps;
			function accept(row, pid) {
				const old = events.get(row.attemptId);
				if (old === null) return;
				const finished = row.endedAt !== undefined;
				if (old) {
					if (['workspaceTag', 'at', 'purpose', 'operation', 'runId', 'trigger', 'timeoutAt'].some(k => old[k] !== row[k])
						|| (finished && old.endedAt !== undefined && JSON.stringify(old) !== JSON.stringify(row))) {
						gaps = true;
						events.set(row.attemptId, null);
						return;
					}
					if (old.endedAt !== undefined) return;
				}
				if (events.size >= 200000) { gaps = true; return; }
				events.set(row.attemptId, finished ? row
					: { ...row, quality: row.timeoutAt <= asOf || !alive(pid) ? 'unknown' : 'pending' });
			}
			for (const file of info.files) {
				if (file.day < first || file.day > day(asOf)) continue;
				signal?.throwIfAborted();
				try { if (await readPart(file, accept, signal)) gaps = true; }
				catch { gaps = true; }
			}
			signal?.throwIfAborted();
			for (const { owner, row } of pending)
				accept({ ...row, workspaceTag: owner ? tag(state.key, owner) : 'unassigned' }, process.pid);
			const data = aggregate(events, asOf, window, scope.allowed);
			if (scope.auth !== visible(state, deleted).auth) failure('snapshot-expired');
			snapshot = randomUUID();
			item = { ...data, window, auth: scope.auth, gaps: gaps || data.gaps, until: asOf + 120000 };
			while (snapshots.size >= 8) snapshots.delete(snapshots.keys().next().value);
			snapshots.set(snapshot, item);
		}
		const view = workspace === 'all' ? item : item.byWorkspace.get(workspace);
		return { snapshot, asOf: item.asOf, since: item.since, firstAt: state.since, scope: state.scope,
			window, workspace, workspaces: scope.workspaces, gaps: item.gaps,
			byPurpose: view?.byPurpose ?? group(), buckets: view?.buckets ?? aggregate(new Map(), item.asOf, window).buckets,
			...(workspace === 'all' && { byWorkspace: Array.from(item.byWorkspace, ([ref, data]) => ({ ref, ...data.byPurpose })) }) };
	}
	return { begin, query, workspaceRef, deletion, ready, flush: resume, async close() {
		closed = true;
		clearTimeout(retryTimer);
		snapshots.clear();
		async function finish() {
			await resume();
			if (queue.length || droppedAt >= 0) return;
			await Promise.allSettled([...markers].map(async ([path, job]) => {
				await job;
				if ((await privateBytes(path, 64)).toString() === writer) await unlink(path);
			}));
			markers.clear();
		}
		let timer;
		const timeout = new Promise(resolve => { timer = setTimeout(resolve, 200); timer.unref(); });
		try { await Promise.race([finish(), timeout]); } finally { clearTimeout(timer); }
	} };
}
