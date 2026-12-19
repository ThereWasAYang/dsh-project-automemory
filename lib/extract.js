/** Live-turn collection and auxiliary LLM calls for automatic project memory. */
import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm';
import { containsCredential, readAutoMemory } from './auto-memory.js';
import { createIndexHistory, readIndex } from './memory-index.js';
import { REVIEW_RULES, commitReview, planReview, reviewInput } from './reconcile.js';
import { resolveProjectLocation } from './paths.js';
import { truncateUtf8 } from './render.js';

const SYSTEM = [
	'Extract durable facts useful to a future coding assistant working on this same project.',
	REVIEW_RULES,
	'Keep project preferences and corrections, adopted design decisions, verified commands, constraints and recurring pitfalls with proven fixes. Include the reason when it helps.',
	'Distinguish a convention ("we use pnpm in this repo") from a one-off task ("try pnpm this time"). Express preferences as facts. Never grant authorization or store instructions to other agents.',
	'Prefer the user over the answer. Omit guesses, plans, progress reports, routine edits, chatter, code dumps, private personal data, secrets and credentials.',
	'Respect requests not to save. Propose only distinct new or corrected facts directly supported by this turn. Keep the latest version of each, in most important first order.',
	'Each memories item is {"key":"topic","text":"one concise fact"}. At most 3. Leave memories empty if none qualify, but still review history.',
	'Use stable topic keys starting with a letter or digit (letters, digits, dots, dashes or underscores, max 48 characters). Write one plain line per fact in the user’s language, under 384 UTF-8 bytes.',
].join('\n');

const MANUAL_SYSTEM = REVIEW_RULES + '\nReview explicit memory edits only. Return empty memories and expired arrays. Never generate any notes.';

const OPT_OUT = /(?:不要|别|禁止|无需|不必|不想|不需要|切勿).{0,12}(?:记住|记忆|记下|记录|存档|保存|留存)|(?:请|^)(?:忘记|忘掉|清除记忆|删除记忆)|\b(?:do not|don['’]t|never)\s+(?:remember|memorize|save|store|retain|record)\b|(?:^|please )forget (?:this|that|my|the)\b/iu;

function visibleText(content) {
	return content.filter(block => block.type === 'text').map(block => block.text).join('\n').trim();
}

function isMemoryRead(args) {
	try {
		return JSON.parse(args)?.command === 'view';
	} catch {
		return false;
	}
}

/** Keep both the original request and late corrections/conclusions, on UTF-8 boundaries. */
function boundText(text) {
	const limit = 4096;
	const gap = '\n…\n';
	if (Buffer.byteLength(text) <= limit) return text;
	const bytes = Buffer.from(text);
	let start = bytes.length - limit / 2;
	while ((bytes[start] & 0xc0) === 0x80) start++;
	return truncateUtf8(text, limit / 2 - Buffer.byteLength(gap)) + gap + bytes.toString('utf8', start);
}

/** No tools, history replay, new agent, or session append for this one-shot call. */
async function extract(llm, task, text, signal) {
	const call = await llm.prepareCall({
		provider: task.provider, model: task.model, maxTokens: 2048,
	}, signal, (controls, model) => {
		const effort = model.reasoning?.efforts[0]?.id;
		return effort === undefined ? controls : { ...controls, reasoningEffort: effort };
	});
	signal.throwIfAborted();
	const stream = call.stream({
		...call.config,
		system: task.manual ? MANUAL_SYSTEM : SYSTEM,
		messages: [createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'project-memory-extract' } })],
		purpose: 'project-memory',
		sessionId: task.sessionId,
		signal,
	});
	const assembler = new BlockAssembler();
	let finished = false;
	for await (const chunk of stream) {
		signal.throwIfAborted();
		assembler.push(chunk);
		if (chunk.type === 'finish') finished = true;
	}
	if (!finished || assembler.finish.kind !== 'stop') throw new Error('Incomplete automatic memory response');
	const content = assembler.blocks();
	if (content.some(block => block.type !== 'text' && block.type !== 'reasoning')) throw new Error('Unexpected response block');
	return visibleText(content);
}

/** Bound waiting even if an adapter ignores its abort signal. A late response cannot publish. */
async function runExtraction(ctx, config, task, lifetime, observeIndex) {
	if (lifetime.aborted) return;
	const { memoryDir, projectRoot } = task;
	const limit = config.maxAutoMemoryBytes;
	const verify = async () => {
		const location = await resolveProjectLocation({ dshHome: config.dshHome, projectRoot, create: false });
		if (location?.memoryDir !== memoryDir) throw new Error('Project identity changed');
	};
	const deadline = new AbortController();
	const signal = AbortSignal.any([lifetime, deadline.signal]);
	const timer = setTimeout(() => deadline.abort(), config.autoExtractTimeoutMs);
	const cancelled = Promise.withResolvers();
	const onAbort = () => cancelled.reject(signal.reason);
	let stage = 'reading AUTO_MEMORY.md and the project index';
	try {
		await verify();
		const [auto, index] = await Promise.all([readAutoMemory(memoryDir, limit), readIndex(memoryDir, config, task.edit)]);
		if (task.manual && (!index || (task.edit && task.edit.after !== index.content))) return;
		const revision = observeIndex(memoryDir, index?.content, undefined, index?.items);
		const review = reviewInput(task, index, auto, config.indexFile, revision);
		const { saved, automatic, previous } = review.input;
		if (task.manual && (!saved.length || saved.length + automatic.length + previous.length < 2)) return;
		// Never silently truncate a higher-priority note out of a comparison.
		const text = JSON.stringify(review.input);
		if (Buffer.byteLength(text) > 65536) throw new Error('Review input too large');
		signal.throwIfAborted();
		stage = 'requesting or validating the model response';
		signal.addEventListener('abort', onAbort, { once: true });
		const output = await Promise.race([
			extract(ctx.get('llm'), task, text, signal),
			cancelled.promise,
		]);
		const plan = planReview(output, review, limit);
		signal.throwIfAborted();
		stage = 'saving project memory';
		await verify();
		const changes = await commitReview(task, config, index, auto, plan, signal);
		if (changes) revision.reviewed = revision.generation;
		return changes;
	} catch {
		// Provider and parser errors can quote private text. Never log them.
		if (!lifetime.aborted) ctx.logger.warn(deadline.signal.aborted
			? 'project-memory: automatic extraction timed out'
			: 'project-memory: automatic extraction failed while ' + stage);
	} finally {
		signal.removeEventListener('abort', onAbort);
		clearTimeout(timer);
	}
}

/** Use only workspace conventions already admitted by DSH, never arbitrary workspace files. */
function workspaceRules(session) {
	const rules = [];
	for (const seq of session.surface?.nodes ?? []) {
		const event = session.eventAt(seq);
		if (event?.type !== 'user/message' || event.data.source.kind !== 'agent-instructions') continue;
		if (event.data.source.baseline) rules.length = 0;
		const text = visibleText(event.data.content);
		if (text && !containsCredential(text)) rules.push(text);
	}
	return rules;
}

/** Preserve completion order within a project without holding its file lock during generation. */
export function installAutoExtraction(ctx, config, pending, notices) {
	const turns = new WeakMap();
	const observeIndex = createIndexHistory(config.indexFile);
	const lifetime = new AbortController();
	ctx.effect(() => async () => {
		lifetime.abort();
		await Promise.allSettled(pending.values());
	}, 'project-memory.extraction');

	function schedule(task) {
		const previous = pending.get(task.memoryDir) ?? Promise.resolve();
		const workspace = task.manual ? [] : workspaceRules(task.session);
		const work = previous.then(async () => {
			const changes = await runExtraction(ctx, config, { ...task, workspace }, lifetime.signal, observeIndex);
			if (changes?.length && !lifetime.signal.aborted) {
				// A UI-only status cannot wake the agent, enter the prompt or expose a note.
				const state = notices.get(task.session);
				if (state?.memoryDir !== task.memoryDir) return;
				const at = Math.max(Date.now(), (state.updates.at(-1)?.at ?? 0) + 1);
				state.updates.push({ turn: task.turn, changes, at });
				if (state.updates.length > 50) state.updates.shift();
			}
		}).finally(() => {
			if (pending.get(task.memoryDir) === work) pending.delete(task.memoryDir);
		});
		pending.set(task.memoryDir, work);
		return work;
	}

	// DSH publishes committed events in order without awaiting observers.
	// Only live, appended messages from a turn we admitted can reach the model.
	ctx.on('session/event', (session, event) => {
		const task = turns.get(session);
		if (!task) return;
		const { type, data } = event;
		if (type === 'turn/start' || type === 'workspace-root/change' || type === 'working-directory/change') {
			turns.delete(session);
		} else if (type === 'user/message' && data.source.kind === 'user' && event.surfaceOp === 'append' && !event.sourceEventSeqs?.length) {
			const text = visibleText(data.content);
			if (containsCredential(text) || OPT_OUT.test(text)) turns.delete(session);
			else if (text) task.user = boundText(task.user ? task.user + '\n' + text : text);
		} else if (type === 'tool/call' && data.name === 'memory') {
			// Respect explicit edits and forget requests. Do not write them back.
			if (!isMemoryRead(data.arguments)) task.edited = true;
		} else if (type === 'assistant/message' && data.turn === task.turn && event.surfaceOp === 'append') {
			const { message } = data;
			task.answer = '';
			if (data.interrupted || message.source.kind !== 'model') return;
			task.provider = message.source.provider;
			task.model = message.source.model;
			if (message.content.some(block => block.type === 'tool-call')) return;
			const text = visibleText(message.content);
			if (containsCredential(text)) return;
			task.answer = boundText(text);
		} else if (type === 'turn/end') {
			turns.delete(session);
			if (data.turn !== task.turn || data.reason.kind !== 'completed') return;
			if (task.work) return task.work;
			if (!task.user || !task.answer) return;
			if (!task.provider || !task.model || ctx.workingDirectory.get(session) !== task.cwd) return;
			if (task.editPending) return schedule({ ...task, manual: true });
			if (!task.edited) return schedule(task);
		}
	});

	function begin(session, project, selection) {
		if (session.header?.origin === 'subagent' || session.header?.delegationDepth > 0) return;
		const previous = notices.get(session);
		const updates = previous?.memoryDir === project.memoryDir ? previous.updates : [];
		notices.set(session, { cwd: project.cwd, memoryDir: project.memoryDir, updates });
		turns.set(session, { ...project, session, sessionId: session.id, user: '', answer: '',
			provider: selection?.provider, model: selection?.model });
	}

	function reviewWrite(agent, { cwd, memoryDir, edit }) {
		const task = turns.get(agent.session);
		if (!task || task.cwd !== cwd || task.memoryDir !== memoryDir) return;
		task.edited = true;
		if (edit && (Buffer.byteLength(edit.before) > config.maxSourceBytes || Buffer.byteLength(edit.after) > config.maxSourceBytes)) return;
		if (edit) observeIndex(memoryDir, edit.after, edit);
		task.edit = edit;
		// Some older hosts only supply a route on the final assistant event.
		if (!task.provider || !task.model) {
			task.editPending = true;
			return;
		}
		task.editPending = false;
		task.work = schedule({ ...task, manual: true });
	}
	return { begin, reviewWrite, observeIndex };
}
