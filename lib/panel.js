/** Owner-only Session panel API. Resolve every path on the Host, including on open. */
import { backupDirectory } from './backup.js';
import { contextUsage } from './context.js';
import { checkDirectory, statIfPresent } from './filesystem.js';
import { checkLocal, decide, decisionRows } from './decisions.js';
import { workspaceRules } from './extract.js';
import { Edition, library, readLocked, readState, rebuildLocked, restoreLocked } from './library.js';
import { rollback } from './migration.js';
import { decodeRecord, isDailyProposal, normalized, proposal, record, SLOTS, TYPES } from './records.js';
import { digest, guarded, INTENT, invalid, readText, STATE, withProject } from './transactions.js';
import { PanelError } from './memory-write.js';
import { resolveProjectLocation } from './paths.js';
import { panelWorkspace, sameLocation } from './workspace.js';

export const MAX_RECENT_COUNT = 20;

function json(data, status = 200) {
	return Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

// A failed rules lookup cannot authorize a write from a saved session.
async function panelRules(ctx, sessionId, signal) {
	const current = ctx.sessions.get(sessionId);
	if (current) return workspaceRules(current);
	try {
		const snapshot = await ctx.get('sessionQuery')?.readSurface?.(sessionId);
		signal.throwIfAborted();
		return workspaceRules(undefined, snapshot?.events);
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
		if (action === 'retry') return { action };
		if (typeof id === 'string' && /^[a-f0-9]{64}$/u.test(id)) {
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
const stamp = (root, state) => digest([root, state.store_revision, state.pending_revision, state.migration]);
function undoInfo(entry, revision) {
	if (entry?.journal.revision === revision) return { id: entry.journal.id, at: entry.at, keys: entry.keys };
}

// A migrated queue needs only the state file. During a rolling upgrade,
// the badge must not advertise unactionable pre-release alternatives.
async function actionableCount(root, disk) {
	if (!disk.pending.length || disk.binary_queue) return disk.pending.length;
	if (disk.pending.length > SLOTS) return 0;
	let count = 0;
	for (const path of disk.pending) {
		try {
			const raw = await readText(root, 'TEMP_MEMORY/' + path, 64 * 1024);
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
	const { projectRoot, location } = project;
	const state = session && notices.get(session);
	const current = state?.projectRoot === projectRoot;
	const updates = current ? state.updates : [];
	const data = {
		enabled: config.autoExtract && !paused.has(sessionId),
		now: Date.now(),
		pending: pending.has(projectRoot),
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
	// Only the state file is needed for routine polling. Never return the
	// queue contents to the dock, even immediately after a proposal.
	const progress = config.upgrades.status(location.projectDir);
	// Polling must never replay a journal or read a half-committed state.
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
		pendingReviewCount: await actionableCount(location.projectDir, disk),
		stamp: stamp(projectRoot, disk),
		issue: current && !progress.issue ? sessionIssue(state.issue) : undefined,
		...lengthNotice(config, current && !progress.phase && !progress.issue && !disk.migration?.rolledBack && state),
		upgrading: progress.phase ?? (progress.issue ? 'paused' : undefined),

		undo: current ? undoInfo(extraction.activity.latest(session, projectRoot), disk.store_revision) : undefined,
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

function pageOf(book, params, count, offset, root, manage) {
	const type = params.get('type');
	const search = normalized(params.get('q')).toLowerCase();
	const matches = (text) => !search || text.toLowerCase().includes(search);
	const items = book.items.filter((i) => (!type || i.type === type) && matches([i.key, i.text, i.detail].join('\n')));
	const focus = params.get('focus');
	const index = focus ? items.findIndex((i) => i.key === focus || handle(root, i) === focus) : -1;
	const start =
		index >= 0
			? Math.floor(index / count) * count
			: Math.min(offset, Math.floor(Math.max(0, items.length - 1) / count) * count);
	return {
		items: items.slice(start, start + count).map((i) => summarize(root, i, manage, book.migration?.preview)),
		total: items.length,
		offset: start,
		hasMore: start + count < items.length,
		issues: [...book.issues],
		types: Object.fromEntries(TYPES.map((t) => [t, book.items.filter((i) => i.type === t).length])),
	};
}

async function perform(root, config, project, sessionId, session, services, op, verify, signal) {
	const { action, id, note } = op;
	const { activity } = services.extraction;
	const { projectRoot } = project;
	const book = await readLocked(root, config, signal, { owner: true });
	await verify();
	function refreshed() {
		activity.invalidate(projectRoot);
		const last = session && services.notices.get(session);
		if (
			last?.projectRoot === projectRoot &&
			[
				'record-invalid',
				'source-limit',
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
		if (version(root, book) !== id) invalid();
		if (action === 'rollback') await rollback(root, book, signal, verify);
		else await rebuildLocked(root, book, config, signal, verify);
		refreshed();
		return { changed: true };
	}
	if (action === 'undo') {
		const last = activity.latest(session, projectRoot);
		if (!last || last.journal.id !== id) invalid();
		await restoreLocked(root, book, last.journal, signal, verify);
		activity.undoComplete(session, projectRoot, id);
		return { undone: true };
	}
	const workspace = await project.rules();
	let result;
	if (['accept', 'reject', 'recheck', 'recreate'].includes(action)) {
		result = await decide(root, book, workspace, op, signal, verify);
	} else {
		const item = book.items.find((row) => handle(root, row) === id);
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
			edition.set(record(note, { sessionId: null, extractedAt: null }, item, true), item);
		}
		edition.close(edition.pending.get(item.id), action === 'delete' ? 'deleted' : 'edited');
		result = await edition.save(signal, { verify, undo: action !== 'delete' });
	}
	if (result.changes?.includes('removed') || result.journal) activity.invalidate(projectRoot);
	if (session && result.changes?.length) {
		activity.begin(session, project);
		activity.record({ ...project, session }, result);
	}
	return { changed: result.changed, status: result.statuses?.[0] };
}

async function panelRequest(ctx, config, services, request) {
	const params = new URL(request.url).searchParams;
	const sessionId = params.get('sessionId');
	const count = params.has('count') ? Number(params.get('count')) : config.recentMemoryCount;
	const offset = Number(params.get('offset') ?? 0);
	const reportOffset = Number(params.get('reportOffset') ?? 0);
	const manage = params.get('manage') === '1';
	if (
		!sessionId ||
		sessionId.length > 256 ||
		/[/\\\0]/u.test(sessionId) ||
		sessionId === '.' ||
		sessionId === '..' ||
		!Number.isInteger(count) ||
		count < 1 ||
		count > MAX_RECENT_COUNT ||
		[offset, reportOffset].some((n) => !Number.isSafeInteger(n) || n < 0) ||
		params.get('q')?.length > 256 ||
		(params.get('type') && !TYPES.includes(params.get('type')))
	)
		return json({ error: 'invalid-request' }, 400);
	const { signal } = request;
	const { pending, notices, paused, extraction } = services;
	try {
		const op = request.method === 'POST' ? await command(request) : undefined;
		const session = ctx.sessions.get(sessionId);
		const projectRoot = await panelWorkspace(ctx, sessionId, signal);
		signal.throwIfAborted();
		if (session) extraction.observeWorkspace(session, projectRoot);
		if (!projectRoot) return json({ error: 'no-session' }, 404);
		if (op?.action === 'pause') {
			if (!config.autoExtract) throw new PanelError('disabled');
			extraction.setPaused(sessionId, session, op.paused);
			return json({ paused: op.paused });
		}
		const pollCache = !op && params.has('updates') ? services.pollCache : undefined;
		const source = { dshHome: config.dshHome, projectRoot, pollCache };
		const open = op?.action === 'open';
		async function checkWorkspace(candidate) {
			if ((candidate.projectRoot && candidate.projectRoot !== projectRoot) ||
				await panelWorkspace(ctx, sessionId, signal) !== projectRoot) invalid();
			signal.throwIfAborted();
		}
		const location = await resolveProjectLocation({ ...source, create: open, preview: true, beforeClaim: checkWorkspace });
		signal.throwIfAborted();
		if (location.projectRoot && location.projectRoot !== projectRoot) invalid();
		if (open) {
			return await openDirectory(ctx, location.memoryDir, signal, verify);
		}
		if (op?.action === 'open-backup') {
			if (!location.projectDir) invalid('backup-missing');
			const dir = await backupDirectory(location.projectDir);
			if (!dir) invalid('backup-missing');
			return await openDirectory(ctx, dir, signal, verify);
		}
		const project = { projectRoot, location, rules: () => panelRules(ctx, sessionId, signal) };
		if (!op && params.has('updates')) {
			const response = await status(config, services, project, sessionId, session, manage);
			await verify();
			return response;
		}
		async function verify() {
			signal.throwIfAborted();
			const current = await resolveProjectLocation({ ...source, create: false, preview: true });
			if (!sameLocation({ ...location, projectRoot }, current)) invalid();
			await checkWorkspace(current);
		}
		if (op?.action === 'migrate' || op?.action === 'retry-migration') {
			await config.upgrades.run(location, op.action, op.id, verify, signal);
			extraction.activity.invalidate(projectRoot);
			const last = session && notices.get(session);
			if (last?.projectRoot === projectRoot) {
				last.issue = undefined;
				last.extractionNotice = undefined;
			}
			return json({ migrated: true });
		}
		if (op?.action === 'retry') {
			const result = await extraction.retry(session, projectRoot, signal);
			if (result.issue) invalid(result.issue);
			return json({ retried: true, status: result.statuses?.[0] });
		}
		// Reading the selected, eligible note is always passive, even when
		// the project can supply only a verified read-only preview.
		if (op?.action === 'detail') {
			const book = await library(location, config, signal, { allowPreview: true, passive: true });
			await verify();
			const item = book.items.find((row) => handle(location.projectDir, row) === op.id);
			if (!item) invalid();
			return json({ text: item.detail ?? item.text, detail: item.detail ?? '', file: item.path });
		}
		if (op) {
			const preview = await config.upgrades.before(location, signal, { allowPreview: true });
			if (preview) invalid(preview.migration.issue ?? 'migration-busy');
			return json(
				await withProject(location, signal, (root) =>
					perform(root, config, project, sessionId, session, services, op, verify, signal)
				)
			);
		}
		if (!manage && location.memoryDir) await checkDirectory(location.memoryDir);
		const extracting = pending.has(projectRoot);
		const lastReview = session && notices.get(session)?.reviewOrder;
		const book = await library(location, config, signal, {
			owner: manage,
			passive: true,
			allowPreview: true,
			report: manage && params.has('reportOffset') ? { offset: reportOffset, count } : undefined,
		});
		const workspace = manage && await project.rules();
		await verify();
		const root = location.projectDir;
		const page = pageOf(book, params, count, offset, root, manage);
		if (manage && book.state.skipped) page.issues.push('repair-skipped');
		const data = { ...page, defaultCount: config.recentMemoryCount, pending: extracting };
		if (!manage) return json(data);
		const state = session && notices.get(session);
		const active = state?.projectRoot === projectRoot && !book.migration?.preview ? state : undefined;
		// A successful full read under the project lock has replayed any
		// committed journal. Do not clear a newer failure or a read-only preview.
		if (root && active?.issue === 'recovery' && active.reviewOrder === lastReview && !book.issues.length)
			active.issue = undefined;
		const issue = active && sessionIssue(active.issue);
		if (issue && !data.issues.includes(issue)) data.issues.push(issue);
		const rows = decisionRows(root, book, workspace);
		if (!workspace && !data.issues.includes('sensitive-rules'))
			data.issues.push(session ? 'sensitive-rules' : 'rules-unavailable');
		return json({
			...data,
			context: contextUsage(config, session, location, book, extraction.selection(session)),
			profile: digest(ctx.get('profileContext')?.dir ?? config.dshHome),
			stamp: stamp(projectRoot, book.state),
			version: version(root, book),
			canRetry: !!session && !paused.has(sessionId) && extraction.canRetry(session, projectRoot),
			pendingReviewCount: rows.length,
			reviews: rows,
			migration: book.migration,
			migrationRows: book.migrationRows,
			extractionUsage: services.usage.snapshot(sessionId),
			...lengthNotice(config, active),
			paused: paused.has(sessionId),
			disabled: config.extractionDisabled,
			undo: !book.issues.length
				? undoInfo(extraction.activity.latest(session, projectRoot), book.state.store_revision)
				: undefined,
		});
	} catch (error) {
		if (error instanceof PanelError) return json({ error: error.message }, error.status);
		if (error?.code === 'SESSION_QUERY_SESSION_NOT_FOUND') return json({ error: 'no-session' }, 404);
		// Filesystem and model errors may contain private paths or note text.
		return json({ error: 'unavailable' }, 503);
	}
}

export function installMemoryPanel(ctx, config, services) {
	// DSH's exact /api Fetch routes admit only the authenticated owner.
	// Profiles without the Web transport keep the tool and extraction unchanged.
	ctx.inject(['connection', 'sessions'], (scope) => {
		if (!scope.connection.fetch?.register) return;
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
