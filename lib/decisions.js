/** Candidate comparison is host-local. Only committed records go to the LLM. */
import { Edition } from './library.js';
import { protectVersion } from './dream-state.js';
import {
	canonical,
	isDailyProposal,
	comparable,
	subject,
	decodeRecord,
	encodeRecord,
	equivalent,
	excluded,
	normalized,
	record,
	storedType,
} from './records.js';
import { digest, hash, invalid, MEMORY_FILE_BYTES, readText } from './transactions.js';

export function sourceOf(sessionId, turn, workspace, scope, started = Date.now(), event) {
	return {
		sessionId,
		time: new Date(started).toISOString(),
		seq: String(turn ?? 0).padStart(16, '0'),
		workspace,
		scope: digest(scope),
		rulesHash: digest(workspace ?? []),
		event: event ?? digest([scope, sessionId, turn, started]),
		extractedAt: new Date().toISOString(),
	};
}

const distinct = [
	[/(?:前端|前后端|front[- ]?end)/iu, /(?:后端|back[- ]?end)/iu],
	[/(?:妻子|太太|老婆|媳妇|wife)/iu, /^(?:我|用户|I |the user )(?:自己|本人)?(?:喜欢|偏好|prefer|like)/iu],
];
function customer(text) {
	const match =
		/(?:^|\s)([a-z0-9]+|[甲乙丙丁戊己庚辛壬癸])\s*客户|客户\s*([a-z0-9]+|[甲乙丙丁戊己庚辛壬癸])|\b(?:customer|client)\s+([a-z0-9]+)\b/iu.exec(
			text
		);
	return (match?.[1] ?? match?.[2] ?? match?.[3])?.toUpperCase();
}

function batch(text) {
	const value = /首批|第\s*([一二三四五六七八九十\d]+)\s*批/u.exec(text);
	if (!value) return;
	if (!value[1]) return '1';
	const n = value[1];
	if (/^\d+$/u.test(n)) return n.replace(/^0+(?=\d)/u, '');
	const digit = (c) => '零一二三四五六七八九'.indexOf(c);
	if (n.length === 1 && n !== '十') return String(digit(n));
	const tens = /^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/u.exec(n);
	if (tens) return String((tens[1] ? digit(tens[1]) : 1) * 10 + (tens[2] ? digit(tens[2]) : 0));
}
function distinctScope(a, b) {
	if (
		distinct.some(
			([one, two]) => one.test(a) !== one.test(b) && two.test(a) !== two.test(b) && one.test(a) !== two.test(a)
		)
	)
		return true;
	return [customer, batch].some((extract) => {
		const first = extract(a),
			second = extract(b);
		return first && second && first !== second;
	});
}

// When no semantic reviewer is available, lexical clues may indicate a
// potential collision but cannot establish which record should be revised.
const domains = [
	/(?:交付|验收|签收|交货|delivery|acceptance|sign.off)/iu,
	/(?:发布日期|上线时间|发布时间|截止日|deadline|release date|go.live)/iu,
	/(?:包管理器|\b(?:npm|pnpm|yarn|bun)\b)/iu,
	/(?:回复语言|回答语言|中文|英文|language|English|Chinese)/iu,
	/(?:配色|颜色|色彩|colou?r)/iu,
];
const dateValue =
	/(?:\d{1,2}[-月/]\d{1,2}|(?:周|星期)[一二三四五六日天]|月底|\b(?:mon|tues|wednes|thurs|fri|satur|sun)day\b)/iu;
function unresolved(note, item) {
	if (distinctScope(note.text, item.text)) return false;
	const a = note.key + ' ' + note.text;
	const b = item.key + ' ' + item.text;
	const shared = domains.some((re) => re.test(a) && re.test(b));
	if (
		dateValue.test(comparable(a)) &&
		dateValue.test(comparable(b)) &&
		(shared || (customer(a) && customer(a) === customer(b)))
	)
		return true;
	if (shared && domains.slice(2).some((re) => re.test(a) && re.test(b)) && note.type !== 'Character') return true;
	return note.type === item.type && /改期|改为|不再|变更为|调整到|调整至|instead|reschedul/iu.test(note.text);
}
function locallyRelated(a, b) {
	if (distinctScope(a.text, b.text)) return false;
	const one = canonical(a.text),
		two = canonical(b.text);
	if (one && one === two) return true;
	if (
		a.type === 'Character' &&
		b.type === 'Character' &&
		/喜欢/u.test(one) &&
		/喜欢/u.test(two) &&
		!/(?:改|最|不再|讨厌)/u.test(a.text + b.text)
	)
		return false;
	return a.key === b.key && !['legacy', 'project', 'Character', 'experience', 'feedback', 'reference'].includes(a.key);
}

function completeDuplicate(a, b) {
	return (
		a.type === b.type &&
		subject(normalized(a.text)) === subject(normalized(b.text)) &&
		(a.detail === undefined || normalized(a.detail) === normalized(b.detail)) &&
		a.op !== 'delete'
	);
}

function sharesRuleTopic(note, rule) {
	return (
		rule.toLowerCase().includes(note.key.toLowerCase()) || domains.some((re) => re.test(rule) && re.test(note.text))
	);
}

// A title match is a hint, never authority to overwrite a record. Only
// a uniquely addressed correction can change the formal projection.
function uniqueTarget(note, targets) {
	if (targets.length !== 1 || targets[0].protectedBlock) return { status: 'ambiguous' };
	return { status: note.op === 'delete' ? 'pending' : 'replace', target: targets[0] };
}

export function assess(note, items, source, verdict, failed = false) {
	if (excluded(note, source.user) || verdict?.skip) return { status: 'excluded' };
	if (source.workspace?.some((rule) => normalized(rule).includes(normalized(note.text))))
		return { status: 'excluded' };
	const explicit = note.target_id && items.find((i) => i.id === note.target_id);
	if (note.target_id && !explicit) invalid('target-missing');
	const exact = items.find(i => completeDuplicate(note, i));
	if (exact && (!explicit || (exact.id === explicit.id && exact.key === note.key))) return { status: 'duplicate' };
	const confirmed = items.filter(i => verdict?.conflicts?.has(i.id));
	const copies = items.filter(i => verdict?.duplicates?.has(i.id) ||
		(i.type === note.type && normalized(i.text) === normalized(note.text)));
	if (explicit || confirmed.length) {
		const targets = explicit ? [explicit] : confirmed;
		const target = targets[0];
		if (confirmed.some(i => i !== target) || (exact && exact !== target) || copies.some(i => i !== target))
			return { status: 'ambiguous' };
		if (note.op !== 'delete') {
			if (failed || !source.workspace) return { status: 'unchecked' };
			if (distinctScope(note.text, target.text)) return { status: 'ambiguous' };
			if (!verdict && source.workspace.some(rule =>
				note.type !== 'Character' || sharesRuleTopic(note, rule) || sharesRuleTopic(target, rule)))
				return { status: 'unchecked' };
		}
		return uniqueTarget(note, targets);
	}
	if (copies.length) {
		if (note.detail && copies.every(i => normalized(i.detail) !== normalized(note.detail)))
			return { status: 'ambiguous' };
		return { status: 'duplicate' };
	}
	const local = items.filter(i => locallyRelated(note, i));
	const matches = local.filter(i => canonical(note.text) === canonical(i.text));
	if (matches.length || (!source.verifiedTarget && !verdict && local.length)) return { status: 'ambiguous' };
	if (
		failed ||
		!source.workspace ||
		(!verdict &&
			!source.rulesVerified &&
			source.workspace.some(
				(rule) => sharesRuleTopic(note, rule) || (!source.verifiedTarget && note.type !== 'Character')
			))
	)
		return { status: 'unchecked' };
	// A paraphrased correction with no reliable local target needs a
	// semantic check. Pausing must not turn it into a second current date.
	if (!source.verifiedTarget && !verdict && items.some((item) => unresolved(note, item)))
		return { status: 'unchecked' };
	return { status: 'saved' };
}

// A matching rules hash by itself does not mean an offline draft
// actually passed a semantic comparison. Bind that result to the exact
// candidate as well, so a hand edit or a new rule invalidates it.
function ruleReview(item) {
	return digest([item.rules_hash, item.target_id, item.op, storedType(item), item.key, item.text, item.detail]);
}

// Only deletion requests enter TEMP_MEMORY now. Existing update proposals
// remain readable by decisionRows/decide until the owner resolves them.
function requestDeletion(edition, note, target, source, event) {
	const draft = {
		...record(note, source),
		target_id: target.id,
		target_hash: target.version,
		rules_hash: source.rulesHash,
		target_path: target.path,
		content_id: digest([note.type, normalized(note.text), normalized(note.detail), 'delete']),
		op: 'delete',
		explicit_target: 'true',
		event_id: event,
		source_time: source.time,
		source_seq: source.seq,
		scope: source.scope,
	};
	edition.pending.set(target.id, decodeRecord(draft.path, encodeRecord(draft), true));
	edition.queueChanged = true;
	edition.changes.add('review');
	edition.keys.add(target.key);
}

export async function applyProposals(root, book, proposals, source, signal, verify, registry, additions) {
	if (book.migration?.preview) invalid('migration-required');
	if (book.issues.some(i => i !== 'index-mismatch')) invalid('record-invalid');
	const edition = new Edition(root, book);
	const updates = [];
	// Only single-fact tool saves can continue a live turn's own insertion.
	// A matching topic, session or timestamp alone is never proof of ownership.
	const live = proposals.length === 1 && source.toolOrder ? additions : undefined;
	let refinement;
	// Classify against one immutable snapshot. Two suggestions cannot make
	// each other authoritative, even when one names multiple possible targets.
	const claims = new Map();
	const plan = proposals.map(({ note, verdict, failed }) => {
		const id = digest([source.event, note.target_id, note.type, note.text, note.detail, note.op]);
		if (edition.removedSince(note, source.time)) return { status: 'stale' };
		const replay = edition.state.processed.includes(id);
		if (replay && !live?.size) return { status: 'duplicate' };
		const result = assess(note, book.items, source, verdict, failed);
		// A later tool call can return to an earlier wording or fix just the
		// key. Compare against the current version and check call order below.
		if (replay && !(result.status === 'replace' && live.has(result.target.id))) return { status: 'duplicate' };
		if (result.status === 'unchecked') invalid('unchecked');
		if (result.status !== 'excluded') {
			for (const target of new Set([note.target_id, ...(verdict?.conflicts ?? [])])) {
				if (target) claims.set(target, (claims.get(target) ?? 0) + 1);
			}
		}
		return { ...result, note, id };
	});
	const statuses = plan.map(({ status, note, target, id }) => {
		if (target) {
			if (claims.get(target.id) > 1) return 'ambiguous';
			const prior = edition.pending.get(target.id);
			if (prior) return equivalent(prior, note, target.text) ? 'duplicate' : 'ambiguous';
			const event = digest([source.event, target.id, normalized(note.text), note.detail, note.type, note.op]);
			const closed = edition.state.closed[target.id];
			const at = Date.parse(source.time);
			const added = live?.get(target.id);
			const toolOrder = note.target_id || added ? source.toolOrder : undefined;
			const laterCall = toolOrder && closed?.toolOrder?.writer === toolOrder.writer &&
				toolOrder.order > closed.toolOrder.order;
			if (closed && (closed.event === event || at < closed.at)) return 'stale';
			if (closed && at === closed.at && !laterCall &&
				(['ambiguous', 'replaced', 'undone'].includes(closed.reason) ||
					(closed.reason === 'saved' && (closed.event !== source.event || closed.toolOrder)))) return 'stale';
			if (status === 'pending') {
				requestDeletion(edition, note, target, source, event);
			} else {
				if (book.issues.length) invalid('index-mismatch');
				if (added) {
					if (added.root !== root || added.path !== target.path || added.version !== target.version ||
						added.order >= toolOrder.order || closed?.reason !== 'saved' || closed.event !== source.event)
						return 'stale';
					refinement = added;
				}
				const next = record(note, source, target);
				edition.set(next, target);
				if (added) {
					// A delayed retry must still respect the last accepted save
					// after this turn's in-memory tracking has been released.
					closed.toolOrder = toolOrder;
					status = 'saved';
				} else {
					edition.state.closed[target.id] = { event, at, reason: 'replaced', toolOrder };
					updates.push({ old: target, next: edition.items.get(target.id) });
					status = 'replaced';
				}
			}
		} else if (status === 'saved') {
			if (book.issues.length) invalid('index-mismatch');
			if ([...edition.insert.values()].some(item => completeDuplicate(note, item))) return 'duplicate';
			const next = record(note, source);
			edition.set(next);
			// If an older model call is rechecked after a concurrent first save,
			// a newly discovered conflict cannot make the old evidence newer.
			edition.state.closed[next.id] = { at: Date.parse(source.time), event: source.event, reason: 'saved' };
		} else return status;
		edition.state.processed.push(id);
		return status;
	});
	edition.state.processed = edition.state.processed.slice(-512);
	if (source.noExport) for (const item of edition.insert.values()) protectVersion(edition.state, item);
	const replace = updates.length ? { updates, source, registry } : undefined;
	const result = await edition.save(signal, { verify, replace, refinement });
	if (live && statuses[0] === 'saved') {
		// Track only the exact committed version. Do not retain the note body
		// or an index snapshot for every addition in a long turn.
		const [item] = edition.insert.values();
		const addition = refinement ?? { root, base: hash(book.index) };
		Object.assign(addition, { path: item.path, version: item.version, order: source.toolOrder.order });
		live.set(item.id, addition);
		result.addition = addition;
		result.refined = !!refinement;
	}
	for (const [i, step] of plan.entries()) {
		if (statuses[i] === 'pending' && !edition.pending.has(step.target.id)) statuses[i] = 'discarded';
	}
	if (!statuses.includes('pending')) result.changes = result.changes.filter(kind => kind !== 'review');
	return { ...result, statuses };
}

export const decisionId = (root, item, current, rulesHash) =>
	digest([root, item.id, item.version, current?.version, rulesHash]);

export function decisionRows(root, book, workspace) {
	const rulesHash = digest(workspace ?? null);
	return book.pending.filter(isDailyProposal).map((item) => {
		const target = book.items.find((note) => note.id === item.target_id);
		const changed =
			target?.version !== item.target_hash ||
			(item.op !== 'delete' && (!workspace || item.rules_hash !== rulesHash));
		return {
			id: decisionId(root, item, target, rulesHash),
			key: target?.key ?? item.key,
			op: item.op,
			current: target && { key: target.key, text: target.text, detail: target.detail, type: target.type },
			proposed: { key: item.key, text: item.text, detail: item.detail, type: item.type },
			sessionId: item.session_id,
			at: item.extracted_at,
			state: !target ? 'missing' : target.protectedBlock ? 'protected' : changed ? 'changed' : 'ready',
		};
	});
}

export function checkLocal({ key, text, type, detail }, workspace, items, verifiedTarget, rulesVerified = false) {
	if (!workspace) invalid('unchecked');
	const outcome = assess({ key, text, type, detail }, items, { workspace, verifiedTarget, rulesVerified });
	if (outcome.status === 'excluded' || outcome.status === 'unchecked') invalid('rule-conflict');
	if (outcome.status !== 'saved') invalid('target-conflict');
}

/** Called inside the project lock. No candidate or alternative ever goes
 * back to a model, even when an owner requests a fresh check. */
export async function decide(root, book, workspace, { action, id, alternative }, signal, verifyWorkspace, scope = root, noExport = false) {
	if (alternative !== undefined) invalid();
	const rows = decisionRows(scope, book, workspace);
	const index = rows.findIndex((item) => item.id === id);
	if (index < 0) invalid();
	const draft = book.pending.filter(isDailyProposal)[index];
	const target = book.items.find((item) => item.id === draft.target_id);
	const edition = new Edition(root, book);
	if (action === 'reject') {
		edition.close(draft, 'rejected');
		return edition.save(signal, { verify: verifyWorkspace, undo: false });
	}
	if (target?.protectedBlock) invalid('protected');
	const others = book.items.filter((i) => i !== target);
	function verify(selected) {
		if (selected.op === 'delete') return;
		const reviewed =
			!!workspace && selected.rules_hash === digest(workspace) && selected.rule_review === ruleReview(selected);
		checkLocal(selected, workspace, others, !!target, reviewed);
	}
	async function alreadyCurrent() {
		edition.close(draft, 'duplicate');
		return { ...(await edition.save(signal, { verify: verifyWorkspace, undo: false })), statuses: ['duplicate'] };
	}
	const matches = (selected) => target && selected.key === target.key && equivalent(selected, target);
	if (action === 'recheck') {
		if (!target) invalid();
		verify(draft);
		if (matches(draft)) return alreadyCurrent();
		const baseline = { target_hash: target.version, rules_hash: digest(workspace ?? []) };
		const next = { ...draft, ...baseline, target_path: target.path };
		edition.pending.set(draft.target_id, decodeRecord(draft.path, encodeRecord(next), true));
		edition.queueChanged = true;
		return edition.save(signal, { verify: verifyWorkspace, undo: false });
	}
	if (action !== (target ? 'accept' : 'recreate') || (target && rows[index].state !== 'ready')) invalid();
	const selected = draft;
	verify(selected);
	if (matches(selected)) return alreadyCurrent();
	if (selected.op === 'delete') {
		if (!target) invalid();
		edition.remove(target);
	} else {
		if (!target) {
			if ((await readText(root, 'memory/' + draft.target_path, MEMORY_FILE_BYTES)) !== null) invalid('protected');
			edition.removed.add(draft.target_path);
		}
		if (book.issues.length && !(action === 'recreate' && book.issues.every((code) => code === 'record-invalid')))
			invalid('index-mismatch');
		const item = record(
			selected,
			{ sessionId: selected.session_id, extractedAt: selected.extracted_at },
			target,
			true
		);
		edition.set(item, target, noExport);
	}
	edition.close(draft, 'approved');
	return edition.save(signal, { verify: verifyWorkspace, undo: selected.op !== 'delete' });
}
