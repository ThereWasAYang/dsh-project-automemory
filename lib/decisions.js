/** Candidate comparison is host-local. Only committed records go to the LLM. */
import { Edition } from './library.js';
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
import { digest, invalid, readText } from './transactions.js';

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
		(!a.detail || normalized(a.detail) === normalized(b.detail)) &&
		a.op !== 'delete'
	);
}

function sharesRuleTopic(note, rule) {
	return (
		rule.toLowerCase().includes(note.key.toLowerCase()) || domains.some((re) => re.test(rule) && re.test(note.text))
	);
}

// There must be exactly one unambiguous target for a binary choice.
// A model verdict never authorizes a batch replacement.
function reviewTarget(targets) {
	return targets.length === 1 && !targets[0].protectedBlock
		? { status: 'pending', target: targets[0] }
		: { status: 'ambiguous' };
}

/** A model can name existing rows, never authorize replacement. Absent a
 * semantic review, retain distinct scopes and route probable changes to UI. */
export function assess(note, items, source, verdict, failed = false) {
	if (excluded(note, source.user) || verdict?.skip) return { status: 'excluded' };
	if (source.workspace?.some((rule) => normalized(rule).includes(normalized(note.text))))
		return { status: 'excluded' };
	const explicit = note.target_id && items.find((i) => i.id === note.target_id);
	if (note.target_id && !explicit) invalid('target-missing');
	const exact = items.find((i) => completeDuplicate(note, i));
	if (exact && (!explicit || (exact.id === explicit.id && exact.key === note.key))) return { status: 'duplicate' };
	const confirmed = items.filter((i) => verdict?.conflicts?.has(i.id));
	if (explicit && confirmed.some((item) => item !== explicit)) return { status: 'ambiguous' };
	if (explicit) return reviewTarget([explicit]);
	if (confirmed.length) return reviewTarget(confirmed);
	const copies = items.filter(
		(i) => verdict?.duplicates?.has(i.id) || (i.type === note.type && normalized(i.text) === normalized(note.text))
	);
	if (copies.length) {
		if (note.detail && copies.every((i) => normalized(i.detail) !== normalized(note.detail)))
			return reviewTarget(copies);
		return { status: 'duplicate' };
	}
	const local = items.filter((i) => locallyRelated(note, i));
	const matches = local.filter((i) => canonical(note.text) === canonical(i.text));
	// Do not turn a matching title into an automatic overwrite. A successful
	// semantic check may distinguish two facts under a common title.
	if (matches.length) return reviewTarget(matches);
	if (!source.verifiedTarget && !verdict && local.length) return reviewTarget(local);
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

function stage(edition, note, target, source, reviewed) {
	const prior = edition.pending.get(target.id);
	const event = digest([source.event, target.id, normalized(note.text), note.detail, note.type, note.op]);
	const closed = edition.state.closed[target.id];
	if (closed?.reason === 'ambiguous' && Date.parse(source.time) <= closed.at) return 'ambiguous';
	if (closed && (closed.event === event || Date.parse(source.time) < closed.at)) return 'stale';
	const draft = {
		...record(note, source, prior),
		target_id: target.id,
		target_hash: target.version,
		rules_hash: source.rulesHash,
		target_path: target.path,
		content_id: digest([note.type, normalized(note.text), normalized(note.detail), note.op ?? 'update']),
		op: note.op ?? 'update',
		explicit_target: note.target_id ? 'true' : undefined,
		event_id: event,
		source_time: source.time,
		source_seq: source.seq,
		scope: source.scope,
	};
	if (reviewed && source.workspace?.length) draft.rule_review = ruleReview(draft);
	if (prior) {
		if (prior.event_id === event) return 'stale';
		if (equivalent(prior, draft, target.text)) return 'duplicate';
		const later = draft.source_time > prior.source_time ? draft : prior;
		const correction = /(?:改为|更正|改至|改到|调整到|不再|instead|correct|moved to)/iu.test(later.text);
		const revised =
			canonical(prior.text) === canonical(draft.text) &&
			later.explicit_target &&
			prior.type === draft.type &&
			normalized(prior.detail) === normalized(draft.detail);
		// Never push a choice of two suggestions plus "keep". With no
		// reliable ordering/meaning, retire both and fence late arrivals.
		if (prior.source_time === draft.source_time || prior.op !== draft.op || (!correction && !revised)) {
			edition.abstain(prior, later.source_time);
			return 'ambiguous';
		}
		if (later === prior) return 'stale';
	}
	edition.pending.set(target.id, decodeRecord(draft.path, encodeRecord(draft), true));
	edition.queueChanged = true;
	edition.changes.add('review');
	edition.keys.add(target.key);
	return 'pending';
}

export async function applyProposals(root, book, proposals, source, signal, verify) {
	if (book.migration?.preview) invalid('migration-required');
	if (book.issues.some((i) => i !== 'index-mismatch')) invalid('record-invalid');
	const edition = new Edition(root, book);
	const statuses = [];
	const staged = new Map();
	for (const { note, verdict, failed } of proposals) {
		if (edition.removedSince(note, source.time)) {
			statuses.push('stale');
			continue;
		}
		const id = digest([source.event, note.target_id, note.type, note.text, note.detail, note.op]);
		if (edition.state.processed.includes(id)) {
			statuses.push('duplicate');
			continue;
		}
		const verdictResult = assess(note, [...edition.items.values()], source, verdict, failed);
		let status = verdictResult.status;
		if (status === 'pending') {
			const target = verdictResult.target;
			// Do not show an offline prompt if the same rules would make
			// its positive action fail before anything could be saved.
			const reviewed = !!verdict && !failed;
			status =
				!reviewed && note.op !== 'delete' && source.workspace?.some((rule) => sharesRuleTopic(note, rule))
					? 'ambiguous'
					: stage(edition, note, target, source, reviewed);
			if (status === 'pending') staged.set(statuses.length, target.id);
		} else if (status === 'saved') {
			if (book.issues.length) invalid('index-mismatch');
			const item = record(note, source);
			edition.set(item);
		}
		statuses.push(status);
		if (status === 'saved' || status === 'pending') edition.state.processed.push(id);
	}
	if (statuses.includes('unchecked')) invalid('unchecked');
	edition.state.processed = edition.state.processed.slice(-512);
	const result = await edition.save(signal, { verify });
	for (const [index, id] of staged) {
		if (!edition.pending.has(id))
			statuses[index] = edition.state.closed[id]?.reason === 'ambiguous' ? 'ambiguous' : 'discarded';
	}
	if (!statuses.includes('pending')) result.changes = result.changes.filter((kind) => kind !== 'review');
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
export async function decide(root, book, workspace, { action, id, alternative }, signal, verifyWorkspace) {
	if (alternative !== undefined) invalid();
	const rows = decisionRows(root, book, workspace);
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
			if ((await readText(root, 'memory/' + draft.target_path)) !== null) invalid('protected');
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
		edition.set(item, target);
	}
	edition.close(draft, 'approved');
	return edition.save(signal, { verify: verifyWorkspace, undo: selected.op !== 'delete' });
}
