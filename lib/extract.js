/** Live-turn collection and auxiliary LLM calls for automatic project memory. */
import { randomUUID } from 'node:crypto';
import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm';
import { createActivity } from './activity.js';
import { excluded, normalized, sensitive, subject } from './records.js';
import { createExtractionUsage } from './extraction-usage.js';
import { ownerLocation } from './workspace-store.js';
import { sameLocation, sessionWorkspace, turnWorkspace } from './workspace.js';
import { applyProposals, assess, sourceOf } from './decisions.js';
import { blockedLibrary, library, readLocked } from './library.js';
import { PanelError } from './memory-write.js';
import { digest, invalid, withProject } from './transactions.js';
import { reviewFacts, ReviewResponseError, MANUAL_SYSTEM, SYSTEM } from './review.js';

// A coding rule such as "never store passwords in memory" is not a request
// about the conversation. Match the object of save/record as well as the verb.
const NEGATION_ZH =
	/(?:不要|别|禁止|无需|无须|不用|不必|不想|不需要|切勿)\s*(?:再|自动|永久|长期|帮我|给我|让你)?\s*/gu;
// Capture an adjacent first-person subject in the same pass. Rescanning the
// entire prefix at each negation makes a pasted English document quadratic.
const NEGATION_EN = /\b(?:(I)\s+)?(?:(?:do not|don['’]t)(?: need to)?|never|no need to)\s+/giu;
const MEMORY_DESTINATION = /^(?:to|in|into|as)\s+(?:(?:your|project|long[- ]term|a)\s+){0,2}memory\b/iu;

export function optsOut(text) {
	if (
		/(?:请|帮我|麻烦|^)(?:(?:忘记|忘掉)(?:这|那|刚才|之前|此前|上述|我|本次|本轮)|(?:清除|删除)(?:项目|自动|长期)?记忆)/u.test(
			text
		) ||
		/(?:把|将).{0,32}(?:记忆|偏好|那条|这条|说的).{0,8}(?:删掉|删除|清除|忘掉|抹掉)/u.test(text) ||
		/\b(?:delete|erase|remove|clear) (?:this|that|my|the|our) (?:saved |project )?(?:memory|memories|preference)\b/iu.test(
			text
		) ||
		/(?:本轮|这次|本次|这段)(?:对话|聊天|会话).{0,6}(?:不要|别|禁止|无需|无须|不用)(?:记录|保存|留存|记忆)/u.test(
			text
		) ||
		/(?:^|please )forget (?:this|that|my|our|the (?:previous |last )?(?:chat|conversation|message|preference|memory))\b/iu.test(
			text
		)
	)
		return true;
	for (const match of text.matchAll(NEGATION_ZH)) {
		const start = match.index + match[0].length;
		const rest = text.slice(start, start + 96);
		if (
			/^(?:记住|记忆|记下)(?:这|那|本轮|本次|此次|上述|前面|刚才|我|以下|对话|聊天|任何|[\s，。！？,.!?]|$)/u.test(
				rest
			) ||
			/^.{0,32}(?:写入|加入|存入|存到|保存到|记入|记录到|记到)(?:项目|长期|自动)?记忆/u.test(rest) ||
			/^(?:记录|存档|保存|留存)(?:(?:这|那|本|此)(?:次|条|段|些|个|轮)?|刚才的?|上述的?|我的?)(?:对话|聊天|会话|内容|消息|回答|偏好|请求|记忆|发言|说的)/u.test(
				rest
			) ||
			/^(?:记录|存档|保存|留存)(?:对话|聊天|会话|消息|回答|偏好|记忆)(?:[，。！？,.!?\s]|$)/u.test(rest) ||
			/^(?:记录|存档|保存|留存)(?:这|那|本|此)(?:条信息|件事|段话)/u.test(rest) ||
			/^(?:把|将).{0,12}(?:对话|聊天|会话|消息|回答|这段话).{0,6}(?:记录|保存|留存|存档|记下|记住)/u.test(rest) ||
			/^(?:记录|存档|保存|留存)(?:这|那|本轮|本次|此次|上述)(?:[，。！？,.!?]|$)/u.test(rest)
		)
			return true;
		if (
			/^(?:记录|存档|保存|留存)(?:[，。！？,.!?]|$)/u.test(rest) &&
			/(?:^|[，。！？,.!?\s]|这段话|这条消息|这些|这个|本轮|本次)请?$/u.test(
				text.slice(Math.max(0, match.index - 8), match.index)
			)
		)
			return true;
	}
	for (const match of text.matchAll(NEGATION_EN)) {
		const start = match.index + match[0].length;
		const rest = text.slice(start, start + 128);
		if (match[1] && /^remember the (?:exact|full) (?:error|command|message)\b/iu.test(rest))
			continue;
		if (/^(?:remember|memorize)(?:\s+(?:this|that|it|me|my|our|anything|what|the)\b|[.!?,]|$)/iu.test(rest))
			return true;
		const save = /^(?:save|store|retain|record|add|write)\s+(.+)/iu.exec(rest);
		if (!save) continue;
		if (
			/^(?:this|that|it|anything)(?:[.!?,]|$)/iu.test(save[1]) ||
			/^(?:this|that|our|my|the)\s+(?:chat|conversation|message|turn|session|preferences?|information|details?)\b/iu.test(
				save[1]
			) ||
			/^(?:our|my|this|that)\s+.{1,72}\s+(?:to|into|in)\s+(?:(?:your|project|long[- ]term)\s+)?memory\b/iu.test(
				save[1]
			) ||
			MEMORY_DESTINATION.test(save[1].replace(/^(?:this|that|it|anything)\s+/iu, ''))
		)
			return true;
	}
	return false;
}

function textBlocks(content) {
	if (!Array.isArray(content)) return '';
	return content
		.filter((block) => block?.type === 'text' && typeof block.text === 'string')
		.map((block) => block.text)
		.join('\n');
}

function visibleText(content) {
	return textBlocks(content).trim();
}

function isMemoryRead(args) {
	try {
		return ['view', 'search'].includes(JSON.parse(args)?.command);
	} catch {
		return false;
	}
}

// Cutting out a clause can change a fact's meaning. Admit whole fields only.
const oversized = (text, limit) => Buffer.byteLength(text ?? '', 'utf8') > limit;

export function prepareExtraction(llm, task, signal, allowReasoningTime) {
	const reasoner = /(?:^|[-_/])(?:reasoner|thinking|o[134]|r1|qwq)(?:$|[-_/])/iu.test(task.model);
	if (reasoner) allowReasoningTime();
	return llm.prepareCall(
		{
			provider: task.provider,
			model: task.model,
			maxTokens: reasoner ? 4096 : 2048,
		},
		signal,
		(controls, model) => {
			if (!model?.reasoning) return controls;
			allowReasoningTime();
			const efforts = model.reasoning.efforts;
			const ids = Array.isArray(efforts)
				? efforts.map((e) => e?.id).filter((id) => typeof id === 'string' && id)
				: [];
			const effort = ['none', 'minimal', 'low'].find((id) => ids.includes(id)) ?? ids[0];
			return { ...controls, maxTokens: 4096, ...(effort ? { reasoningEffort: effort } : {}) };
		}
	);
}

/** No tools, history replay, new agent, or session append for this one-shot call. */
export async function auxiliaryRequest(call, sessionId, { manual, system, text }, signal, usage, cancelled, context) {
	signal.throwIfAborted();
	const stream = call.stream({
		...call.config,
		system: system ?? (manual ? MANUAL_SYSTEM : SYSTEM),
		messages: [
			createUserMessage({ content: [{ type: 'text', text }], source: { kind: system ? 'project-memory-dream' : 'project-memory-extract' } }),
		],
		purpose: 'project-memory',
		sessionId,
		signal,
	});
	// Count dispatches, not preparations or scheduled jobs. The last usage
	// sample is cumulative, including on a refusal or malformed response.
	const record = usage.begin(sessionId, context);
	let sample, finished = false, outcome = 'failed';
	async function read() {
		const assembler = new BlockAssembler();
		for await (const chunk of stream) {
			signal.throwIfAborted();
			if (chunk.type === 'usage') sample = chunk.usage;
			if (chunk.type === 'finish') finished = true;
			assembler.push(chunk);
		}
		if (!finished || assembler.finish?.kind !== 'stop') throw new Error('Incomplete automatic memory response');
		const content = assembler.blocks();
		if (content.some((block) => block.type !== 'text' && block.type !== 'reasoning'))
			throw new Error('Unexpected response block');
		return visibleText(content);
	}
	try {
		const reading = read();
		context?.onStream?.(reading);
		const result = await Promise.race([reading, cancelled]);
		outcome = 'ok';
		return result;
	} finally {
		// Promise.race observes rejection of every input. Ask a cancelled
		// iterator to release its connection without waiting on a stuck one.
		if (signal.aborted && typeof stream.return === 'function') {
			void Promise.resolve()
				.then(() => stream.return())
				.catch(() => {});
		}
		if (signal.aborted) outcome = signal.reason?.name === 'TimeoutError' ? 'timeout' : 'cancelled';
		record(sample, { finished, outcome });
	}
}

/** Use only workspace conventions already admitted by DSH, never arbitrary workspace files. */
export function workspaceRules(session, events) {
	if (!session?.surface?.nodes && !Array.isArray(events)) return;
	const rules = [];
	for (const seq of events ?? session.surface.nodes) {
		const event = events ? seq : session.eventAt(seq);
		if (event?.type !== 'user/message' || event.data?.source?.kind !== 'agent-instructions') continue;
		if (event.data.source.baseline) rules.length = 0;
		const text = visibleText(event.data.content);
		if (text) rules.push(text);
	}
	// Never drop one active veto silently or disclose a sensitive rule.
	if (!rules.some(sensitive)) return rules;
}

// Forgetting a fact adds no new claim and needs no model or workspace text.
function rulesFor(session, note) {
	return note?.op === 'delete' ? [] : workspaceRules(session);
}

function supplementalLines(user, covered) {
	const compact = (text) =>
		normalized(text)
			.replace(/[\s\u3000]/gu, '')
			.replace(/^(?:用户|我)的?(?:媳妇儿?|妻子|老婆|太太)/u, '妻子');
	const lines = user.split(/\n+/u).filter((v) => v.trim());
	if (lines.length < 2) return;
	const accounted = new Set();
	for (const note of covered) {
		const fact = compact(note.text);
		const matches = lines.filter((line) => compact(line).includes(fact));
		if (!fact || !matches.length) return;
		for (const match of matches) accounted.add(match);
	}
	return lines.filter((v) => !accounted.has(v)).join('\n');
}

function touchesRemoved(proposals, removed, source) {
	return proposals.some(({ note, verdict }) => {
		if (note.target_id) return removed.some((item) => item.id === note.target_id);
		return ['duplicate', 'pending', 'replace', 'ambiguous'].includes(assess(note, removed, source, verdict).status);
	});
}

// The model may rename the topic when retrying. Preserve different people,
// deadlines, negations, supporting details and explicit update targets.
const factId = (note) => digest([note.target_id, subject(normalized(note.text)), normalized(note.detail)]);
const turnSaves = () => ({ failed: new Map(), additions: new Map() });
const RETRYABLE = new Set(['timeout', 'model', 'catalog-failed', 'response', 'context-limit', 'unchecked', 'write', 'unstable']);
const SKIP_SAVE = new Set([
	'route-missing', 'read', 'recovery', 'record-invalid', 'index-mismatch', 'index-limit',
	'index-full', 'source-limit', 'replacement-backup', 'sensitive-rules',
]);

/** The deadline covers route selection, all comparison batches and at most
 * one optimistic retry. Providers which ignore abort cannot publish later. */
async function processTask(ctx, config, task, lifetime, usage) {
	const deadline = new AbortController();
	const signal = AbortSignal.any([lifetime, deadline.signal]);
	const started = performance.now();
	let extended = false;
	const expire = () => deadline.abort(new DOMException('Review deadline', 'TimeoutError'));
	let timer = setTimeout(expire, config.autoExtractTimeoutMs);
	function allowReasoningTime() {
		if (extended || signal.aborted) return;
		extended = true;
		clearTimeout(timer);
		const timeout = Math.min(2147483647, config.autoExtractTimeoutMs * 2);
		timer = setTimeout(expire, Math.max(1, timeout - (performance.now() - started)));
	}
	const cancel = Promise.withResolvers();
	const abort = () => cancel.reject(signal.reason);
	cancel.promise.catch(() => {});
	signal.addEventListener('abort', abort, { once: true });
	const guard = (value) => Promise.race([value, cancel.promise]);
	const root = { dshHome: config.dshHome, ownerKey: task.ownerKey, signal };
	// Bind the review to its original workspace even when its library didn't
	// exist yet. Never redirect a late result to the session's next workspace.
	async function verifyWorkspace(expected = task, candidate) {
		signal.throwIfAborted();
		const current = candidate ?? await ownerLocation(ctx, { ...root, verifyOnly: true });
		if (!sameLocation(expected, current) || await sessionWorkspace(ctx, task.session) !== task.ownerKey)
			invalid('stale');
		signal.throwIfAborted();
		return current;
	}
	const retired = [];
	let stage = 'read';
	try {
		for (let attempt = 0; attempt < 2; attempt++) {
			signal.throwIfAborted();
			stage = 'read';
			if (attempt) {
				const workspace = rulesFor(task.session, task.note);
				if (!workspace) invalid('sensitive-rules');
				task = { ...task, workspace, source: { ...task.source, workspace, rulesHash: digest(workspace) } };
			}
			const checkOwner = candidate => verifyWorkspace(task, candidate);
			const loc = await guard(ownerLocation(ctx, { ...root, beforeClaim: checkOwner }).then(checkOwner));
			if (!task.workspace) invalid('sensitive-rules');
			const book = await library(loc, config, signal, { allowPreview: true, writing: !!task.manual });
			const blocked = blockedLibrary(book);
			if (blocked) invalid(blocked);
			if (book.issues.includes('source-limit')) invalid('source-limit');
			if (book.migration?.preview && !task.manual) return {};
			if (book.migration?.preview)
				invalid(book.migration.issue ?? (book.migration.rolledBack ? 'migration-required' : 'migration-busy'));
			const local = task.note && assess(task.note, book.items, task.source);
			if (local && ['excluded', 'duplicate'].includes(local.status)) return { statuses: [local.status] };
			// applyProposals cannot publish against a damaged library. Do not pay
			// for a review or share a partial history when this is already known.
			if (book.issues.some((issue) => issue !== 'index-mismatch')) invalid('record-invalid');
			const hasContext = book.items.length || task.workspace.length;
			// An explicit ID disambiguates one target, but does not clear a
			// conflict with another saved fact or a workspace instruction.
			const direct = task.note?.target_id && !task.workspace.length && book.items.length === 1;
			const needsModel = !task.manual || (hasContext && !direct && task.note.op !== 'delete');
			let proposals;
			if (task.offline || !needsModel) {
				if (!task.manual) return {};
				proposals = [{ note: task.note }];
			} else {
				if (!task.provider || !task.model) invalid('model');
				const llm = ctx.get('llm');
				if (config.extractProvider) {
					stage = 'catalog-failed';
					if (!(await guard(llm.isModelInCatalog(task.provider, task.model)))) invalid('route-missing');
				}
				stage = 'model';
				async function prepare() {
					const call = await guard(prepareExtraction(llm, task, signal, allowReasoningTime));
					signal.throwIfAborted();
					if (call.config.provider !== task.provider || call.config.model !== task.model) invalid('model');
					return call;
				}
				// DSH prepares a single dispatch. Use the first call for sizing and
				// the first request, then prepare a fresh call for each later batch.
				let call = await prepare();
				proposals = await reviewFacts(task, book.items, call, async (request) => {
					stage = 'model';
					if (!call) {
						await guard(verifyWorkspace(loc));
						call = await prepare();
					}
					const current = call;
					call = undefined;
					await guard(verifyWorkspace(loc));
					const response = await auxiliaryRequest(current, task.sessionId, request, signal, usage, cancel.promise, {
						ownerKey: task.ownerKey, purpose: 'memory', timeoutMs: config.autoExtractTimeoutMs * 2,
						operation: task.retry ? 'retry' : task.manual ? 'save' : task.covered?.length ? 'supplement' : 'extract',
					});
					stage = 'response';
					return response;
				});
			}
			signal.throwIfAborted();
			const source = { ...task.source, extractedAt: new Date().toISOString(), user: task.user };
			if (!proposals.length || proposals.every((p) => p.verdict?.skip)) return { statuses: ['excluded'] };
			// A fresh response must not bring back another window's deletion.
			if (retired.length && touchesRemoved(proposals, retired, source)) invalid('stale');
			stage = 'write';
			const currentLocation = await guard(verifyWorkspace(loc));
			const target = currentLocation.memoryDir ? currentLocation : await ownerLocation(ctx, {
				...root, create: true, beforeClaim: checkOwner,
			});
			if (!sameLocation(task, target) || (loc.memoryDir && loc.memoryDir !== target.memoryDir)) invalid('stale');
			// A previously unbound workspace may have acquired an old library
			// during review. Run the normal upgrade gate before any write.
			if (!loc.projectDir && await config.upgrades?.before(target, signal, { allowPreview: true, writing: true }))
				invalid('migration-busy');
			const result = await withProject(target, signal, async (dir) => {
				const current = await readLocked(dir, config, signal);
				if (current.revision !== book.revision) {
					const live = new Set(current.items.map((item) => item.id));
					const removed = book.items.filter((item) => !live.has(item.id));
					if (removed.length && touchesRemoved(proposals, removed, source)) invalid('stale');
					retired.push(...removed);
					return;
				}
				if (digest(rulesFor(task.session, task.note)) !== source.rulesHash) return;
				return applyProposals(dir, current, proposals, source, signal, async () => {
					await verifyWorkspace(target);
					if (digest(rulesFor(task.session, task.note)) !== source.rulesHash) invalid('stale');
				}, config.replacements, task.manual ? task.saves?.additions : undefined);
			});
			if (result) return { ...result, local: task.offline };
		}
		invalid('unstable');
	} catch (error) {
		if (lifetime.aborted) return { issue: 'cancelled' };
		if (error.backgroundContention) return { statuses: ['unavailable'], issueCode: 'busy' };
		const issue = deadline.signal.aborted ? 'timeout' : error instanceof PanelError ? error.message : stage;
		const reason = issue === 'response' && error instanceof ReviewResponseError ? error.reason : undefined;
		if (!['excluded', 'migration-required', 'stale', 'unchecked'].includes(issue))
			ctx.logger.warn('project-memory: review failed (%s)', reason ? issue + '/' + reason : issue);
		return { issue, reason };
	} finally {
		clearTimeout(timer);
		signal.removeEventListener('abort', abort);
	}
}

export function installAutoExtraction(
	ctx,
	config,
	pending,
	notices,
	paused = new Set(),
	usage = createExtractionUsage()
) {
	const turns = new WeakMap();
	const routes = new WeakMap();
	const retries = new WeakMap();
	const retrying = new WeakSet();
	let nextReview = 0;
	const runtime = randomUUID();
	const activity = createActivity(notices, paused);
	// Every panel in a workspace should wait for the final wording. Only the
	// originating turn receives the map that authorizes refining an insertion.
	const openAdditions = new Map();
	function finishAdditions(saves) {
		if (!saves?.additions) return;
		openAdditions.delete(saves.additions);
		if (saves.additions.size) config.notifications?.memory();
		delete saves.additions;
	}
	function pendingAdditions(session, ownerKey) {
		const own = routes.get(session)?.saves?.additions;
		const versions = new Map(), events = new Set();
		for (const [items, key] of openAdditions) {
			if (key !== ownerKey) continue;
			for (const [id, item] of items) {
				versions.set(id, item.version);
				if (items === own) events.add(item.at);
			}
		}
		return { versions, events };
	}
	// A length hint is transient session state, independent of model failures,
	// retries and saved-note notifications from background jobs.
	function inputNotice(session, code) {
		const state = notices.get(session);
		if (state && state.extractionNotice !== code) {
			state.extractionNotice = code;
			config.notifications?.memory();
		}
	}
	const lifetime = new AbortController();
	const active = new Set();
	// The one-shot CLI exits as soon as the final turn is flushed. Its
	// normal teardown is the last opportunity to finish bounded review.
	const headless = ctx.get('profileContext')?.name === 'headless';
	ctx.effect(
		() => async () => {
			if (headless) await Promise.allSettled(active);
			lifetime.abort();
			await Promise.allSettled(active);
		},
		'project-memory.extraction'
	);

	// Journal/undo follows actual commits. The panel's diagnostic and retry
	// follow request order, so a late background check cannot erase a newer
	// failure. A different successful fact in the same turn also leaves it intact.
	function recordReview(task, result, order, retry = false) {
		const state = notices.get(task.session);
		const previous = retries.get(task.session);
		const late = order < (state?.reviewOrder ?? 0);
		const preserve = late || (
			!retry && !result.issue && previous?.manual && previous.saves === task.saves &&
			task.note?.op !== 'delete' && previous.ownerKey === task.ownerKey
		);
		if (state?.ownerKey === task.ownerKey && !late) {
			state.reviewOrder = order;
			if (!preserve) {
				if (RETRYABLE.has(result.issue) && !task.offline && task.provider && task.model) retries.set(task.session, task);
				else retries.delete(task.session);
			}
		}
		activity.record(task, result, preserve);
		config.notifications?.memory();
	}

	function schedule(task, external, { fact, retry } = {}) {
		if (!task.offline && (paused.has(task.sessionId) || !config.autoExtract))
			return Promise.resolve({ issue: 'cancelled' });
		const order = ++nextReview;
		// Tool calls on the same turn share its timestamp. Keep retries at
		// their original position and never order writers from different hosts.
		if (!retry && task.manual)
			task.source.toolOrder = { writer: digest([runtime, task.sessionId]), order };
		const saves = fact && task.saves;
		const key = task.ownerKey;
		if (task.manual && task.saves?.additions) openAdditions.set(task.saves.additions, key);
		const leave = config.autoDream?.enter(key);
		const job = activity.job(task.sessionId);
		let cleanup = false;
		const signal = AbortSignal.any([lifetime.signal, job.signal, ...(external ? [external] : [])]);
		async function run() {
			if (signal.aborted) return { issue: 'cancelled' };
			// A queued save can have arrived before the previous check failed.
			// Leave the original issue and the owner's retry untouched.
			const failed = saves?.failed.get(fact);
			if (failed) return failed;
			const result = await processTask(ctx, config, task, signal, usage);
			if (result.issueCode === 'busy') return result;
			cleanup = result.refined || result.changes?.some(kind => ['replaced', 'updated', 'removed'].includes(kind));
			if (!signal.aborted || result.journal || result.changes?.includes('replaced')) {
				recordReview(task, result, order, retry);
				if (retry && task.manual && !result.issue) task.saves?.failed.delete(factId(task.note));
				if (saves && (RETRYABLE.has(result.issue) || SKIP_SAVE.has(result.issue))) {
					const uncertain = result.issue === 'write' || result.issue === 'recovery';
					const outcome = {
						statuses: [uncertain ? 'unconfirmed' : 'unavailable'],
						issueCode: result.issue,
						reason: result.reason,
					};
					saves.failed.set(fact, outcome);
					return outcome;
				}
			}
			return result;
		}
		// Serialize live checks only within their originating turn. A panel retry
		// or another conversation never waits on this turn's model.
		const previous = (task.manual ? saves?.pending : pending.get(key)) ?? Promise.resolve();
		const work = previous.then(run, run).finally(() => {
			leave?.();
			if (cleanup) config.autoDream?.cleanup(key);
			job.finish();
			active.delete(work);
			if (saves?.pending === work) delete saves.pending;
			if (pending.get(key) === work) {
				pending.delete(key);
				config.notifications?.memory();
			}
		});
		active.add(work);
		if (saves) saves.pending = work;
		if (!task.manual) {
			pending.set(key, work);
			config.notifications?.memory();
		}
		return work;
	}

	// Panel actions, tools and preloading all observe the same scope. Cancel
	// work for a former group even if a panel is the first to see the move.
	function observeWorkspace(session, ownerKey) {
		const previous = notices.get(session);
		const route = routes.get(session);
		if (!ownerKey || (previous && previous.ownerKey !== ownerKey)) {
			activity.cancel(session.id);
			if (notices.delete(session)) config.notifications?.memory();
			retries.delete(session);
			turns.delete(session);
		}
		if (route && (!ownerKey || (route.ownerKey && route.ownerKey !== ownerKey))) {
			finishAdditions(route.saves);
			routes.set(session, { changed: true });
		}
	}

	// Pin the owner observed at turn/start. A preload must not attach the
	// next workspace's notes to an earlier message, even at the same cwd.
	// Keep the model route available to tools if preloading times out.
	function selectRoute(session, turn, selection) {
		const route = routes.get(session);
		if (route && !route.changed && route.turn === turn) {
			route.selection = selection;
			route.provider = config.extractProvider || selection?.provider;
			route.model = config.extractModel || selection?.model;
		}
		// An adapter can deliver pre-step without turn/start. A completed
		// earlier route must not pin the next turn, or replace a newer one.
		return ownerKey => routes.get(session) === route && (!route || (!route.changed &&
			(route.turn < turn || (route.turn === turn && (!route.ownerKey || route.ownerKey === ownerKey)))));
	}

	function begin(session, project, selection) {
		observeWorkspace(session, project.ownerKey);
		if (routes.get(session)?.changed) return;
		activity.begin(session, project);
		const initial = routes.get(session);
		const sameTurn = initial?.turn === project.turn ? initial : undefined;
		if (!sameTurn) finishAdditions(initial?.saves);
		const route = {
			...project,
			session,
			sessionId: session.id,
			started: sameTurn?.started ?? Date.now(),
			expireThrough: sameTurn?.expireThrough,
			saves: sameTurn?.saves ?? turnSaves(),
			optedOut: sameTurn?.optedOut,
			user: sameTurn?.user,
			selection,
			provider: config.extractProvider || selection?.provider,
			model: config.extractModel || selection?.model,
		};
		routes.set(session, route);
		if (
			!config.autoExtract ||
			route.optedOut ||
			paused.has(session.id) ||
			session.header?.origin === 'subagent' ||
			session.header?.delegationDepth > 0
		)
			return;
		turns.set(session, {
			...route,
			user: route.user ?? '',
			answer: '',
			covered: [],
		});
	}

	ctx.on('session/event', (session, event) => {
		const task = turns.get(session);
		const { type } = event;
		const data = event.data ?? {};
		if (type === 'turn/start') {
			// DSH opens a turn before it knows whether a user message can be
			// claimed. Empty and rejected turns must not imply acceptance.
			const expireThrough = config.replacements.sequence;
			inputNotice(session, undefined);
			turns.delete(session);
			finishAdditions(routes.get(session)?.saves);
			routes.delete(session);
			const group = turnWorkspace(ctx, session.id);
			if (group !== undefined) observeWorkspace(session, group);
			routes.set(session, {
				turn: data.turn, started: Date.now(), expireThrough,
				ownerKey: group ?? undefined, changed: group === null, saves: turnSaves(),
			});
			return;
		}
		if (type === 'workspace-root/change' || type === 'working-directory/change' || type === 'environment/change') {
			const group = turnWorkspace(ctx, session.id);
			if (type === 'environment/change' && group === undefined) return;
			const current = routes.get(session)?.ownerKey ?? notices.get(session)?.ownerKey;
			if (!group || (current && group !== current)) observeWorkspace(session, undefined);
			config.notifications?.memory();
			return;
		}
		const route = routes.get(session);
		if (
			route && !route.changed && type === 'assistant/message' && data.turn === route.turn &&
			!data.interrupted && event.surfaceOp === 'append' && data.message?.source?.kind === 'model'
		) {
			route.provider ||= config.extractProvider || data.message.source.provider;
			route.model ||= config.extractModel || data.message.source.model;
		}
		if (
			route &&
			type === 'user/message' &&
			data.source?.kind === 'user' &&
			event.surfaceOp === 'append' &&
			!event.sourceEventSeqs?.length
		) {
			if (route.expireThrough !== undefined) {
				config.replacements.nextTurn(session.id, route.expireThrough);
				delete route.expireThrough;
			}
			const text = textBlocks(data.content);
			const visible = text.trim();
			if (sensitive(visible) || optsOut(visible)) {
				turns.delete(session);
				retries.delete(session);
				route.optedOut = true;
				route.user = undefined;
			} else if (visible && !route.optedOut) {
				// In-turn saves still need the full local context for exclusions.
				// Count the separators between all user messages in this turn.
				route.user = route.user ? route.user + '\n' + text : text;
				if (task) task.user = route.user;
			}
			return;
		}
		if (type === 'turn/end' && route && route.turn === data.turn) {
			finishAdditions(route.saves);
			if (oversized(route.user, config.maxExtractUserBytes)) route.user = undefined;
		}
		if (!task) return;
		if (type === 'tool/call' && data.name === 'memory') {
			if (!isMemoryRead(data.arguments)) task.edited = true;
		} else if (type === 'assistant/message' && data.turn === task.turn && event.surfaceOp === 'append') {
			task.answer = '';
			task.answerOmitted = false;
			const { message } = data;
			if (data.interrupted || message?.source?.kind !== 'model') return;
			task.provider = config.extractProvider || message.source.provider || task.provider;
			task.model = config.extractModel || message.source.model || task.model;
			if (!Array.isArray(message.content) || message.content.some((b) => b?.type === 'tool-call')) return;
			const text = textBlocks(message.content);
			if (!text.trim() || sensitive(text)) return;
			task.answerOmitted = oversized(text, config.maxExtractAnswerBytes);
			if (!task.answerOmitted) task.answer = text;
		} else if (type === 'turn/end') {
			turns.delete(session);
			if (
				data.turn !== task.turn ||
				data.reason?.kind !== 'completed' ||
				!task.user ||
				(!task.answer && !task.answerOmitted) ||
				!task.provider ||
				!task.model
			)
				return;
			const workspace = workspaceRules(session);
			if (!workspace) {
				recordReview(task, { issue: 'sensitive-rules' }, ++nextReview);
				return;
			}
			// A write can leave work for extraction only on a separate line.
			// Stay quiet when a size change could not enable any extraction.
			if (task.edited && (task.blocked || !task.covered.length || !task.user.trim().includes('\n'))) return;
			// Check the original user input before trying to separate any
			// supplemental lines. A short tail cannot revive a skipped turn.
			if (oversized(task.user, config.maxExtractUserBytes)) {
				inputNotice(session, 'user-too-long');
				return;
			}
			if (task.edited) {
				// Only forward independent, separable lines. Never re-send an
				// undivided turn or a deletion request after using a write tool.
				const rest = supplementalLines(task.user, task.covered);
				if (!rest) return;
				task.user = rest;
				task.answer = undefined;
			} else if (task.answerOmitted) {
				inputNotice(session, 'answer-too-long');
				task.answer = undefined;
			}
			const source = sourceOf(session.id, task.turn, workspace, task.ownerKey, task.started);
			return schedule({ ...task, source, workspace });
		}
	});

	// Staging and locked verification must never pin a proposed location.
	function checkAccess(session, ownerKey, location) {
		const route = routes.get(session);
		if (!route) return;
		if (route.changed || (route.ownerKey && route.ownerKey !== ownerKey) ||
			(location && route.slug && !sameLocation(route, location))) invalid('stale');
		return route;
	}
	// The first tool access can bind a turn after a disabled or timed-out preload.
	function bindAccess(session, ownerKey, location) {
		observeWorkspace(session, ownerKey);
		const route = checkAccess(session, ownerKey, location);
		if (!route) return;
		route.ownerKey = ownerKey;
		if (location) {
			route.slug = location.slug;
			route.memoryDir = location.memoryDir;
		}
	}
	async function save(session, project, note, signal) {
		const route = routes.get(session);
		const task = turns.get(session);
		if (route?.changed || (route?.slug && !sameLocation(route, project))) invalid('stale');
		if (route?.optedOut && note.op !== 'delete') return { statuses: ['excluded'] };
		const offline = !config.autoExtract || paused.has(session.id) || !route;
		const fact = !offline && note.op !== 'delete' ? factId(note) : undefined;
		const failed = fact && route.saves.failed.get(fact);
		if (failed) return failed;
		if (task) {
			task.edited = true;
			if (note.op === 'delete') task.blocked = true;
		}
		const workspace = rulesFor(session, note);
		if (!workspace && offline) invalid('unchecked');
		const source = sourceOf(session.id, route?.turn, workspace, project.ownerKey, route?.started);
		if (offline) source.noExport = true;
		// Exclusions govern new claims, not an owner's request to remove one.
		const user = note.op === 'delete' ? undefined : (task?.user ?? route?.user);
		if (oversized(user, config.maxExtractUserBytes)) {
			// Consult the original text locally. Never retain it in a queued
			// review or retry, even when the main model invoked save itself.
			if (excluded(note, user)) return { statuses: ['excluded'] };
		} else source.user = user;
		activity.begin(session, project);
		const result = await schedule(
			{
				...route,
				...project,
				session,
				sessionId: session.id,
				manual: true,
				offline,
				workspace,
				note,
				source,
				user: source.user,
			},
			signal,
			{ fact }
		);
		if (['replacement-backup', 'index-full', 'index-limit', 'source-limit'].includes(result.issue))
			return { statuses: ['unavailable'], issueCode: result.issue };
		if (result.issue) invalid(result.issue);
		// Omit attempted facts from supplements, including terminal failures.
		// Never resend the failed line, but allow independent user lines.
		if (task && note.op !== 'delete') task.covered.push(note);
		return result;
	}
	function setPaused(sessionId, session, value) {
		if (value && session) {
			turns.delete(session);
			retries.delete(session);
		}
		activity.setPaused(sessionId, value);
	}
	function retry(session, ownerKey, signal) {
		const task = retries.get(session);
		if (
			!task || retrying.has(session) ||
			task.ownerKey !== ownerKey ||
			paused.has(session.id) ||
			!config.autoExtract ||
			task.source.rulesHash !== digest(workspaceRules(session))
		)
			invalid();
		retrying.add(session);
		return schedule({ ...task, retry: true, offline: false }, signal, { retry: true }).finally(() => retrying.delete(session));
	}
	function canRetry(session, ownerKey) {
		const task = retries.get(session);
		return (
			!!task && !retrying.has(session) &&
			task.ownerKey === ownerKey &&
			task.source.rulesHash === digest(workspaceRules(session)) &&
			!paused.has(session.id)
		);
	}
	return {
		begin,
		selectRoute,
		pendingAdditions,
		previousFailure: (session, note) => routes.get(session)?.saves?.failed.get(factId(note)),
		activity,
		observeWorkspace,
		checkAccess,
		bindAccess,
		save,
		retry,
		canRetry,
		setPaused,
		selection: (session) => routes.get(session)?.selection,
	};
}

/** A fresh, tool-free call with its own timeout and an independent countercheck.
 * No inbox admission, maintenance task, prior answers or conversation history. */
export async function askDream({ llm, route, request, usage, signal: parent, id, timeout, beforeDispatch, context }) {
	const deadline = new AbortController(), started = performance.now();
	const signal = AbortSignal.any([parent, deadline.signal]);
	const cancelled = Promise.withResolvers();
	const stop = () => cancelled.reject(signal.reason);
	signal.throwIfAborted();
	signal.addEventListener('abort', stop, { once: true });
	cancelled.promise.catch(() => {});
	const expire = () => deadline.abort(new DOMException('Dream deadline', 'TimeoutError'));
	let timer = setTimeout(expire, timeout).unref();
	let extended = false;
	function extend() {
		if (extended || signal.aborted) return;
		extended = true;
		clearTimeout(timer);
		timer = setTimeout(expire, Math.min(2147483647, Math.max(1, timeout * 2 - (performance.now() - started)))).unref();
	}
	try {
		const call = await Promise.race([prepareExtraction(llm, route, signal, extend), cancelled.promise]);
		if (call.config.provider !== route.provider || call.config.model !== route.model) invalid('route-unavailable');
		const output = call.config.maxTokens ?? 4096;
		if (!Number.isSafeInteger(output) || output <= 0 || output > 4096) invalid('context-limit');
		const cost = request.estimate + output;
		const limit = call.context?.contextWindow;
		if (!Number.isSafeInteger(limit) || limit <= 0 || cost > limit) invalid('context-limit');
		if (cost + (request.reserve ? request.reserve + output : 0) > request.remaining) return;
		await Promise.race([beforeDispatch(), cancelled.promise]);
		signal.throwIfAborted();
		const reply = await auxiliaryRequest(call, id, request, signal, usage, cancelled.promise, context);
		return { reply, cost };
	} finally {
		clearTimeout(timer);
		signal.removeEventListener('abort', stop);
	}
}
