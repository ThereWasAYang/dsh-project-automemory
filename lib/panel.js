/** Owner-only Session panel API. Resolve every path on the Host, including on open. */
import { backupDirectory } from './backup.js';
import { journalApplies, opaqueId } from './dream-state.js';
import { crossSite, registerDreamRoutes } from './dream-api.js';
import { activeInstructionEvents } from './dream-evidence.js';
import { restoreDream } from './dream-store.js';
import { contextUsage } from './context.js';
import { checkDirectory, statIfPresent } from './filesystem.js';
import { checkLocal, decide, decisionRows } from './decisions.js';
import { workspaceRules } from './extract.js';
import { Edition, library, readLocked, readState, rebuildLocked, restoreLocked } from './library.js';
import { rollback } from './migration.js';
import { decodeRecord, INDEX, isDailyProposal, normalized, proposal, record, SLOTS, TEMP_INDEX, TYPES } from './records.js';
import { digest, guarded, INTENT, invalid, MEMORY_FILE_BYTES, readText, STATE, withProject } from './transactions.js';
import { PanelError } from './memory-write.js';
import { ownerLocation } from './workspace-store.js';
import { panelWorkspace, sameLocation } from './workspace.js';

export const MAX_RECENT_COUNT = 20;
const validCount = (n) => Number.isInteger(n) && n >= 1 && n <= MAX_RECENT_COUNT;
const replacementActions = new Set(['undo-replacement', 'approve-replacement', 'replacement-detail']);

function json(data, status = 200) {
	return Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

// A failed rules lookup cannot authorize a write from a saved session.
async function panelRules(ctx, sessionId, signal, restoring = false) {
	const applicable = (session, events) => workspaceRules(session,
		restoring ? activeInstructionEvents(session, events) ?? events : events);
	const current = ctx.sessions.get(sessionId);
	if (current) return applicable(current);
	try {
		const snapshot = await ctx.get('sessionQuery')?.readSurface?.(sessionId);
		signal.throwIfAborted();
		return applicable(undefined, snapshot?.events);
	} catch {
		signal.throwIfAborted();
	}
}

async function openDirectory(ctx, memoryDir, signal, verify) {
	await checkDirectory(memoryDir, true);
	signal.throwIfAborted();
	const desktop = ctx.get('desktopFiles');
	let available;
	try {
		available = desktop?.canOpen();
	} catch {
		// A remote or headless Host may have no usable file manager.
	}
	await verify();
	if (available) {
		try {
			await desktop.open({ path: memoryDir }, signal);
			return json({ opened: true });
		} catch {
			// Recheck before revealing the fallback path after a slow failure.
			await verify();
		}
	}
	return json({ opened: false, directory: memoryDir });
}

async function command(request) {
	if (request.headers.get('sec-fetch-site') === 'cross-site') throw new PanelError('forbidden', 403);
	if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
		throw new PanelError('invalid-content-type', 415);
	}
	const text = await request.text();
	if (Buffer.byteLength(text) > 16384) throw new PanelError('invalid-request', 413);
	let body;
	try {
		body = JSON.parse(text);
	} catch {
		/* Rejected below. */
	}
	if (body && typeof body === 'object' && !Array.isArray(body)) {
		const { action = 'open', id, paused } = body;
		if (action === 'open' || action === 'open-backup') return { action };
		if (action === 'pause' && typeof paused === 'boolean') return { action, paused };
		if (action === 'page-size' && validCount(body.count) && validCount(body.previous))
			return { action, count: body.count, previous: body.previous };
		if (action === 'retry') return { action };
		if (action === 'restore-dream' && !crossSite(request) && opaqueId(id) && opaqueId(body.actionToken)
			&& Object.keys(body).length === 3) return { action, id, actionToken: body.actionToken };
		if (typeof id === 'string' && /^[a-f0-9]{64}$/u.test(id)) {
			if (replacementActions.has(action)) return { action, id };
			if (
				['delete', 'detail', 'undo', 'reject', 'migrate', 'retry-migration', 'rollback', 'rebuild'].includes(
					action
				)
			)
				return { action, id };
			if (['accept', 'recreate', 'recheck'].includes(action)) {
				if (Object.hasOwn(body, 'alternative')) invalid();
				return { action, id };
			}
			if (action === 'edit' && TYPES.includes(body.type)) {
				const { key, text, type, detail } = body;
				const note = proposal({ key, text, type, detail });
				if (note) return { action, id, note };
				throw new PanelError('invalid-note', 400);
			}
		}
	}
	throw new PanelError('invalid-request', 400);
}

const handle = (root, item) => digest([root, item.id, item.path, item.version]);

const version = (root, book) => digest([root, book.revision, book.pendingRevision, book.stateRaw]);
// Background migration progress belongs to the memory panel, never a
// request for an owner decision in the session header.
const sessionIssue = (issue) => (/^(?:migration-|backup-)/u.test(issue) ? undefined : issue);
const stamp = (root, state, display, adding) =>
	digest([root, state.store_revision, state.pending_revision, state.migration, display, adding]);
function undoInfo(entry, state, hidden) {
	if (entry && hidden.has(entry.at)) return;
	if (journalApplies(entry?.journal, state)) return { id: entry.journal.id, at: entry.at, keys: entry.keys };
}

// Don't advertise a decision the owner cannot take. For a current queue
// only check file metadata, without loading notes or replaying the journal.
async function actionableCount(root, disk, checked) {
	if (!disk.pending.length || disk.pending.length > SLOTS) return 0;
	// A complete owner read may have found a damaged target or queue
	// that cannot be diagnosed from file sizes alone.
	if (checked?.revision === stamp(root, disk)) return checked.count;
	const paths = [INDEX, TEMP_INDEX, ...disk.pending.map(path => 'TEMP_MEMORY/' + path)];
	const ready = await Promise.all(paths.map(async path => {
		const file = await guarded(root, path);
		const meta = file && await statIfPresent(file);
		return meta?.isFile() && meta.nlink === 1 && meta.size <= MEMORY_FILE_BYTES;
	})).catch(() => []);
	if (!ready.length || !ready.every(Boolean)) return 0;
	if (disk.binary_queue) return disk.pending.length;
	// A pre-release queue can still contain non-actionable alternatives.
	let count = 0;
	for (const path of disk.pending) {
		try {
			const raw = await readText(root, 'TEMP_MEMORY/' + path, MEMORY_FILE_BYTES);
			if (raw && isDailyProposal(decodeRecord(path, raw, true))) count++;
		} catch {
			/* The full panel diagnoses invalid queue data. */
		}
	}
	return count;
}

function lengthNotice(config, state) {
	const code = state?.extractionNotice;
	if (!code) return {};
	return {
		extractionNotice: code,
		extractionLimitBytes: code === 'user-too-long' ? config.maxExtractUserBytes : config.maxExtractAnswerBytes,
	};
}

async function status(config, services, project, sessionId, session, manage) {
	const { notices, pending, extraction, paused } = services;
	const { ownerKey, location } = project;
	const state = session && notices.get(session);
	const current = state?.ownerKey === ownerKey;
	const { versions, events: hidden } = extraction.pendingAdditions(session, ownerKey);
	const updates = current ? state.updates.filter(item => !hidden.has(item.at)) : [];
	const data = {
		enabled: config.autoExtract && !paused.has(sessionId),
		now: Date.now(),
		pending: pending.has(ownerKey),
		scope: current ? state.scope : undefined,
		updates: manage
			? updates
			: updates
					.map(({ turn, at, changes }) => ({
						turn,
						at,
						changes: changes.filter((kind) => kind !== 'added' && kind !== 'review'),
					}))
					.filter((item) => item.changes.length),
	};
	if (!manage) return json(data);
	// Never return queue contents to the dock, even immediately after a proposal.
	const progress = config.upgrades.status(location.projectDir, location.identity);
	// A status read must never replay a journal or read a half-committed state.
	if (location.projectDir && !progress.phase && !progress.issue) {
		const intent = await guarded(location.projectDir, INTENT);
		if (intent && (await statIfPresent(intent))) progress.phase = 'converting';
	}
	const disk =
		location.projectDir && !progress.phase && !progress.issue
			? readState(await readText(location.projectDir, STATE))
			: readState(null);
	return json({
		...data,
		libraryId: digest(ownerKey),
		replacements: config.replacements.list(location.projectDir, sessionId, ownerKey),
		pendingReviewCount: await actionableCount(location.projectDir, disk, current && state.filteredQueue),
		stamp: stamp([ownerKey, location.projectDir], disk, services.display.values, versions.size),
		issue: current && !progress.issue ? sessionIssue(state.issue) : undefined,
		...lengthNotice(config, current && !progress.phase && !progress.issue && !disk.migration?.rolledBack && state),
		upgrading: progress.phase ?? (progress.issue ? 'paused' : undefined),

		undo: current ? undoInfo(extraction.activity.latest(session, ownerKey), disk, hidden) : undefined,
	});
}

function summarize(root, item, manage, preview) {
	const {
		key,
		text,
		path: file,
		type,
		line,
		session_id: sessionId,
		extracted_at: extractedAt,
		updated_at: updatedAt,
		confirmed_at: confirmedAt,
		protectedBlock,
	} = item;
	return {
		key,
		text,
		file,
		type,
		line,
		...(manage && {
			id: handle(root, item),
			sessionId,
			extractedAt,
			updatedAt,
			confirmedAt,
			protected: protectedBlock,
			preview: preview || undefined,
			hasDetail: !!item.detail,
		}),
	};
}

function pageOf(book, params, count, offset, root, manage, limit) {
	const type = params.get('type');
	const search = normalized(params.get('q')).toLowerCase();
	// Browse the most recent notes in index order. A deliberate search may
	// reach older records, including a match in a less frequent category.
	const scope = search
		? book.items.filter((i) => [i.key, i.text, i.detail].join('\n').toLowerCase().includes(search))
		: book.items.slice(0, limit);
	const items = (type ? scope.filter((i) => i.type === type) : scope).slice(0, limit);
	const focus = params.get('focus');
	const index = focus ? items.findIndex((i) => i.key === focus || handle(root, i) === focus) : -1;
	const start =
		index >= 0
			? Math.floor(index / count) * count
			: Math.floor(Math.min(offset, Math.max(0, items.length - 1)) / count) * count;
	return {
		items: items.slice(start, start + count).map((i) => summarize(root, i, manage, book.migration?.preview)),
		total: items.length,
		allCount: Math.min(scope.length, limit),
		recentLimit: limit,
		offset: start,
		hasMore: start + count < items.length,
		issues: [...book.issues],
		types: Object.fromEntries(TYPES.map((t) => [t, Math.min(limit, scope.filter((i) => i.type === t).length)])),
	};
}

async function perform(root, config, project, sessionId, session, services, op, verify, signal) {
	const { action, id, note } = op;
	const { activity } = services.extraction;
	const { ownerKey, scope } = project;
	if (action === 'approve-replacement')
		return config.replacements.decide(root, sessionId, ownerKey, op, null, signal, verify);
	const book = await readLocked(root, config, signal, { owner: true });
	await verify();
	if (action === 'restore-dream') {
		if (digest(book.state) !== op.expected) invalid();
		const rules = await project.rules();
		return restoreDream(project.location, book, id, rules, signal, async () => {
			await verify();
			if (digest(await project.rules()) !== digest(rules)) invalid('stale-action');
		});
	}
	if (book.indexStamp && action !== 'rollback') invalid('index-limit');
	if (action === 'replacement-detail')
		return config.replacements.details(root, sessionId, ownerKey, id, book, verify);
	function refreshed() {
		activity.invalidate(ownerKey);
		const last = session && services.notices.get(session);
		if (
			last?.ownerKey === ownerKey &&
			[
				'record-invalid',
				'source-limit',
				'index-limit',
				'index-full',
				'migration-required',
				'index-missing',
				'index-mismatch',
				'queue-invalid',
			].includes(last.issue)
		) {
			last.issue = undefined;
		}
	}
	if (action === 'rollback' || action === 'rebuild') {
		if (version(scope, book) !== id) invalid();
		if (action === 'rollback') await rollback(root, book, signal, verify);
		else await rebuildLocked(root, book, config, signal, verify);
		config.replacements.invalidate(root);
		refreshed();
		return { changed: true };
	}
	if (action === 'undo-replacement') {
		const result = await config.replacements.decide(root, sessionId, ownerKey, op, book, signal, verify);
		refreshed();
		return result;
	}
	if (action === 'undo') {
		const last = activity.latest(session, ownerKey);
		if (!last || last.journal.id !== id) invalid();
		await restoreLocked(root, book, last.journal, signal, verify);
		activity.undoComplete(session, ownerKey, id);
		return { undone: true };
	}
	const workspace = await project.rules();
	const noExport = !config.autoExtract || services.paused.has(sessionId);
	let result;
	if (['accept', 'reject', 'recheck', 'recreate'].includes(action)) {
		result = await decide(root, book, workspace, op, signal, verify, scope, noExport);
	} else {
		const item = book.items.find((row) => handle(scope, row) === id);
		if (!item) invalid();
		const edition = new Edition(root, book);
		if (action === 'delete') edition.remove(item);
		else {
			checkLocal(
				note,
				workspace,
				book.items.filter((i) => i !== item),
				true
			);
			if (['text', 'detail', 'key', 'type'].every((key) => item[key] === note[key])) return { changed: false };
			edition.set(record(note, { sessionId: null, extractedAt: null }, item, true), item, noExport);
		}
		edition.close(edition.pending.get(item.id), action === 'delete' ? 'deleted' : 'edited');
		edition.state.closed[item.id] = { at: Date.now(), reason: action === 'delete' ? 'deleted' : 'edited' };
		result = await edition.save(signal, { verify, undo: action !== 'delete' });
	}
	if (result.edited?.size) config.replacements.invalidate(root, result.edited);
	if (result.changes?.includes('removed') || result.journal) activity.invalidate(ownerKey);
	if (session && result.changes?.length) {
		activity.begin(session, project);
		activity.record({ ...project, session }, result);
	}
	return { changed: result.changed, status: result.statuses?.[0] };
}

async function panelRequest(ctx, config, services, request) {
	const params = new URL(request.url).searchParams;
	const sessionId = params.get('sessionId');
	const display = services.display.values;
	const count = params.has('count') ? Number(params.get('count')) : display.recentMemoryCount;
	const offset = Number(params.get('offset') ?? 0);
	const reportOffset = Number(params.get('reportOffset') ?? 0);
	const manage = params.get('manage') === '1';
	if (
		!sessionId ||
		sessionId.length > 256 ||
		/[/\\\0]/u.test(sessionId) ||
		sessionId === '.' ||
		sessionId === '..' ||
		!validCount(count) ||
		[offset, reportOffset].some((n) => !Number.isSafeInteger(n) || n < 0) ||
		params.get('q')?.length > 256 ||
		(params.get('type') && !TYPES.includes(params.get('type')))
	)
		return json({ error: 'invalid-request' }, 400);
	const { signal } = request;
	const { pending, notices, paused, extraction } = services;
	let leave, revoked, writing;
	try {
		const op = request.method === 'POST' ? await command(request) : undefined;
		if (replacementActions.has(op?.action) && !manage) throw new PanelError('forbidden', 403);
		const session = ctx.sessions.get(sessionId);
		const ownerKey = await panelWorkspace(ctx, sessionId, signal);
		signal.throwIfAborted();
		if (session) extraction.observeWorkspace(session, ownerKey);
		if (!ownerKey) return json({ error: 'no-session' }, 404);
		writing = op && !['open', 'open-backup', 'detail', 'replacement-detail'].includes(op.action);
		if (op && !['page-size', 'detail', 'replacement-detail', 'open-backup', 'restore-dream'].includes(op.action))
			leave = config.autoDream?.enter(ownerKey);
		if (op?.action === 'page-size') {
			if (!manage || !services.display.writable) throw new PanelError('readOnly', 403);
			const saved = await services.display.setCount(op.count, op.previous).catch(() => false);
			if (!saved) throw new PanelError('pageSaveFailed');
			return json({ count: op.count });
		}
		if (op?.action === 'pause') {
			if (!config.autoExtract) throw new PanelError('disabled');
			extraction.setPaused(sessionId, session, op.paused);
			return json({ paused: op.paused });
		}
		const pollCache = !op && params.has('updates') ? services.pollCache : undefined;
		const source = { dshHome: config.dshHome, ownerKey, pollCache, signal };
		const open = op?.action === 'open';
		async function checkWorkspace(candidate) {
			if ((candidate.ownerKey && candidate.ownerKey !== ownerKey) ||
				await panelWorkspace(ctx, sessionId, signal) !== ownerKey) invalid();
			signal.throwIfAborted();
		}
		const restoring = op?.action === 'restore-dream';
		const passive = config.autoDream?.enabled && (!op || op.action === 'detail' || op.action === 'replacement-detail');
		const location = await ownerLocation(ctx, { ...source, create: open, verifyOnly: restoring || passive,
			preview: passive, beforeClaim: checkWorkspace });
		if (restoring) {
			if (!manage || !config.autoDream || !location.projectDir) invalid();
			op.expected = config.autoDream.authorizeRestore(sessionId, ownerKey, op.id, op.actionToken, location);
			leave = config.autoDream.enter(ownerKey);
		}
		signal.throwIfAborted();
		const scope = ownerKey.startsWith('ws:') ? [ownerKey, location.projectDir] : location.projectDir;
		if (open) {
			return await openDirectory(ctx, location.memoryDir, signal, verify);
		}
		if (op?.action === 'open-backup') {
			if (!location.projectDir) invalid('backup-missing');
			const dir = await backupDirectory(location.projectDir);
			if (!dir) invalid('backup-missing');
			return await openDirectory(ctx, dir, signal, verify);
		}
		const project = { ownerKey, location, scope, rules: () => panelRules(ctx, sessionId, signal, restoring) };
		if (!op && params.has('updates')) {
			const response = await status(config, services, project, sessionId, session, manage);
			await verify();
			return response;
		}
		async function verify() {
			signal.throwIfAborted();
			const current = await ownerLocation(ctx, { ...source, verifyOnly: true });
			if (!sameLocation(location, current)) invalid();
			await checkWorkspace(current);
		}
		if (op?.action === 'migrate' || op?.action === 'retry-migration') {
			await config.upgrades.run(location, op.action, op.id, verify, signal);
			config.replacements.invalidate(location.projectDir);
			extraction.activity.invalidate(ownerKey);
			const last = session && notices.get(session);
			if (last?.ownerKey === ownerKey) {
				last.issue = undefined;
				last.extractionNotice = undefined;
			}
			return json({ migrated: true });
		}
		if (op?.action === 'retry') {
			const result = await extraction.retry(session, ownerKey, signal);
			if (result.issue) invalid(result.issue);
			return json({ retried: true, status: result.statuses?.[0] });
		}
		// Reading the selected, eligible note is always passive, even when
		// the project can supply only a verified read-only preview.
		if (op?.action === 'detail') {
			const book = await library(location, config, signal, { allowPreview: true, passive: true });
			await verify();
			const item = book.items.find((row) => handle(scope, row) === op.id);
			if (!item) invalid();
			return json({ text: item.detail ?? item.text, detail: item.detail ?? '', file: item.path });
		}
		if (op) {
			const preview = await config.upgrades.before(location, signal, { allowPreview: true });
			if (preview) invalid(preview.migration.issue ?? 'migration-busy');
			const result = await withProject(location, signal, (root) =>
				perform(root, config, project, sessionId, session, services, op, verify, signal));
			if (['delete', 'edit', 'accept', 'undo', 'undo-replacement'].includes(op.action)) revoked = ownerKey;
			return json(result);
		}
		if (!manage && location.memoryDir) await checkDirectory(location.memoryDir);
		const extracting = pending.has(ownerKey);
		const lastReview = session && notices.get(session)?.reviewOrder;
		const book = await library(location, config, signal, {
			owner: manage,
			passive: true,
			allowPreview: true,
			report: manage && params.has('reportOffset') ? { offset: reportOffset, count } : undefined,
		});
		// The tool can read its own writes. The panel waits until turn/end so
		// refreshing or searching mid-turn cannot reveal an intermediate wording.
		const { versions, events: hidden } = extraction.pendingAdditions(session, ownerKey);
		const visible = versions.size ? {
			...book,
			items: book.items.filter(item => versions.get(item.id) !== item.version),
		} : book;
		const workspace = manage && await project.rules();
		await verify();
		const root = location.projectDir;
		const page = pageOf(visible, params, count, offset, scope, manage, display.recentMemoryLimit);
		if (manage && book.state.skipped) page.issues.push('repair-skipped');
		const data = { ...page, defaultCount: display.recentMemoryCount, pending: extracting };
		if (!manage) return json(data);
		const state = session && notices.get(session);
		const active = state?.ownerKey === ownerKey && !book.migration?.preview ? state : undefined;
		// A successful full read confirms recovery or a manually shortened
		// file. Do not clear a newer failure, a failed write or a preview.
		if (root && ['recovery', 'index-limit', 'source-limit'].includes(active?.issue) &&
			active.reviewOrder === lastReview && !book.issues.length) {
			active.issue = undefined;
			config.notifications?.memory();
		}
		const issue = active && sessionIssue(active.issue);
		if (issue && !data.issues.includes(issue)) data.issues.push(issue);
		const rows = book.indexStamp || book.issues.includes('queue-invalid') ? []
			: decisionRows(scope, book, workspace).filter(row => row.op !== 'delete' || row.state !== 'missing');
		if (active) {
			// Only invalidate the lightweight badge when the full check changes
			// its answer. An unchanged panel read must never trigger a read loop.
			const prior = active.filteredQueue;
			const next = rows.length === book.state.pending.length ? undefined
				: { revision: stamp(root, book.state), count: rows.length };
			active.filteredQueue = next;
			if (prior?.revision !== next?.revision || prior?.count !== next?.count) config.notifications?.memory();
		}
		if (!workspace && !data.issues.includes('sensitive-rules'))
			data.issues.push(session ? 'sensitive-rules' : 'rules-unavailable');
		return json({
			...data,
			libraryId: digest(ownerKey),
			dreamAvailable: !!config.autoDream && ownerKey.startsWith('ws:'),
			context: contextUsage(config, session, location, visible, extraction.selection(session)),
			replacements: config.replacements.list(root, sessionId, ownerKey),
			profile: digest(ctx.get('profileContext')?.dir ?? config.dshHome),
			stamp: stamp([ownerKey, root], book.state, display, versions.size),
			canSetPageSize: services.display.writable,
			version: version(scope, book),
			canRetry: !!session && !paused.has(sessionId) && extraction.canRetry(session, ownerKey),
			pendingReviewCount: rows.length,
			reviews: rows,
			migration: book.migration,
			migrationRows: book.migrationRows,
			extractionUsage: services.usage.snapshot(sessionId),
			...lengthNotice(config, active),
			paused: paused.has(sessionId),
			disabled: config.extractionDisabled,
			undo: !book.issues.length
				? undoInfo(extraction.activity.latest(session, ownerKey), book.state, hidden)
				: undefined,
		});
	} catch (error) {
		if (error instanceof PanelError) return json({ error: error.message }, error.status);
		if (error?.code === 'SESSION_QUERY_SESSION_NOT_FOUND') return json({ error: 'no-session' }, 404);
		// Filesystem and model errors may contain private paths or note text.
		return json({ error: 'unavailable' }, 503);
	} finally {
		leave?.();
		if (revoked) config.autoDream?.cleanup(revoked);
		if (writing) config.notifications?.memory();
	}
}

export function installMemoryPanel(ctx, config, services) {
	// DSH's exact /api Fetch routes admit only the authenticated owner.
	// Profiles without the Web transport keep the tool and extraction unchanged.
	ctx.inject(['connection', 'sessions'], (scope) => {
		if (!scope.connection.fetch?.register) return;
		if (config.autoDream) registerDreamRoutes(scope, config.autoDream, services.usage.ledger);
		const panelServices = { ...services, pollCache: new Map() };
		scope.effect(
			() =>
				scope.connection.fetch.register({
					path: '/api/project-memory/recent',
					methods: ['GET', 'POST'],
					requestBody: 'buffered',
					fetch: (request) => panelRequest(scope, config, panelServices, request),
				}),
			'project-memory.panel'
		);
	});
}
