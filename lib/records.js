/** Shared on-disk format. The client and model never supply filenames or provenance. */
import { randomUUID } from 'node:crypto';
import { containsCredential, normalizeNote, unsafeInstruction } from './auto-memory.js';
import { indexNotes } from './memory-index.js';
import { digest, hash, invalid } from './transactions.js';
import { MEMORY_TYPES as TYPES, STORED_TYPES } from './paths.js';

export { TYPES };
export const INDEX = 'memory/MEMORY.md';
export const TEMP_INDEX = 'TEMP_MEMORY/TEMP_MEMORY.md';
export const VISIBLE = 256;
export const SLOTS = 10;
const identifier = /^[A-Za-z0-9_-]{1,90}$/u;
const fileName = /^(Character|experience|project|reference|feedback)\/[\p{L}\p{M}\p{N}_][\p{L}\p{M}\p{N}_.-]{0,145}\.md$/u;
const dateFields = ['extracted_at', 'updated_at', 'confirmed_at'];
const fields = ['id', 'description', 'type', 'key', 'session_id', ...dateFields];
const pendingFields = [
	'op',
	'target_id',
	'target_hash',
	'target_path',
	'rules_hash',
	'rule_review',
	'event_id',
	'content_id',
	'source_time',
	'source_seq',
	'rank',
	'scope',
	'alternative',
	'explicit_target',
	'archive_id',
];
const personalLabel =
	/(?:\b(?:passport|ssn|credit card|bank account|medical record)\s*(?:number|no\.?|[#:])|身份证号?|银行卡号?|银行账号|护照号|病历号|确诊患有|患有.{0,12}(?:病|癌)|诊断为)/iu;
function cardDigits(digits) {
	let sum = 0,
		double = false;
	for (let i = digits.length - 1; i >= 0; i--) {
		const n = Number(digits[i]) * (double ? 2 : 1);
		sum += n > 9 ? n - 9 : n;
		double = !double;
	}
	return sum % 10 === 0;
}
function privateInfo(text) {
	if (personalLabel.test(text)) return true;
	// Explicit labels remain a veto everywhere. Do not mistake arbitrary
	// tracker IDs, timestamps and long URL components for payment details.
	for (const match of text.matchAll(/(?<!\d)(?:\d[ -]?){14,18}\d[Xx]?(?!\d)/gu)) {
		const digits = match[0].replace(/[ -]/gu, '');
		if (/^[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx]$/u.test(digits)) return true;
		if (/^[0-9]+$/u.test(digits) && cardDigits(digits)) return true;
	}
	return false;
}
export const sensitive = (text) => privateInfo(text) || containsCredential(text);

// Read legacy files in place. Their headers and reviewed drafts are bound
// to the original spelling. New and edited records use the canonical path.
export function storedType(item) {
	return item.type === 'experience' && item.path?.startsWith('feedback/') ? 'feedback' : item.type;
}

export function classify(key, text, fallback = null) {
	const input = key + ' ' + text;
	// A person's seniority stays with that person, including domain-specific
	// experience such as "五年排障经验". The solution itself is a separate fact.
	if (/经验水平|[一二三四五六七八九十两多半几\d]\s*年[^。！？\n]{0,12}经验|\b(?:skill level|years? of (?:[a-z-]+ ){0,3}experience)\b/iu.test(text))
		return 'Character';
	if (
		/反馈|纠正|评审时|有效做法|下次先|排障经验|排查经验|经验教训|有效解法|feedback|correction|approach confirmed|lessons? learned|以后(?:回答|回复)|每次(?:先|都要)/iu.test(
			input
		)
	)
		return 'experience';
	// DSH's user/message event is a technical identifier. Other mentions of
	// the user in the same note still count as evidence about a person.
	const prose = input.replace(/\buser\/message\b/giu, ' ');
	if (
		/媳妇|妻子|太太|老婆|配偶|丈夫|爸爸|妈妈|家人|同事|用户|朋友|擅长|喜欢|偏好|熟悉|经验水平|人物|角色|\b(?:user|wife|partner|husband|prefers?|likes?|expertise|colleague)\b/iu.test(
			prose
		)
	)
		return 'Character';
	if (/^(?:经验|experience)$/iu.test(key)) return 'experience';
	if (/https?:\/\/|看板|外部|工单|资料入口|文档入口|dashboard|tracker|reference/iu.test(input)) return 'reference';
	if (
		prose !== input ||
		/项目|进度|截止|交付|期限|验收|排期|决策|客户|约定|计划|发布|签收|\b(?:decisions?|project|deadlines?|release|migration|client|customers?)\b/iu.test(
			input
		)
	)
		return 'project';
	return fallback;
}

export function proposal(input, fallback) {
	const note = normalizeNote(input);
	if (!note) return;
	const type = input.type ?? classify(note.key, note.text, fallback);
	if (!TYPES.includes(type)) return;
	if (input.target_id !== undefined && (typeof input.target_id !== 'string' || !identifier.test(input.target_id)))
		return;
	if (input.op !== undefined && !['update', 'delete'].includes(input.op)) return;
	return { ...note, type, ...(input.target_id && { target_id: input.target_id }), ...(input.op && { op: input.op }) };
}

const unrelated =
	/(?:与|跟|和)(?:当前|这个|该|本)?项目(?:完全|确实|明确|毫)?(?:无关|没(?:有|啥)?关系|不相关)|(?:unrelated to|nothing to do with) (?:this |the )?project/iu;
const people = [
	/媳妇|妻子|老婆|太太|\bwife\b/iu,
	/丈夫|老公|\bhusband\b/iu,
	/同事|\b(?:colleague|co-?worker)\b/iu,
	/朋友|\bfriend\b/iu,
	/爸爸|父亲|\bfather\b/iu,
	/妈妈|母亲|\bmother\b/iu,
];
function excludedPerson(text, user) {
	if (unrelated.test(text)) return true;
	const subjects = (sentence) => people.filter((pattern) => pattern.test(sentence));
	const target = subjects(text);
	let previous = [];
	for (const clause of user.split(/[。！？!?\n；;]|\.\s+|[，,]\s*(?=另外|至于|但是|而|不过|同时|but |also )/iu)) {
		let who = subjects(clause);
		const pronoun = /(?:她|他|此人|这个人|\b(?:she|he|they)\b)/iu.test(clause);
		if (!who.length && pronoun) who = previous;
		if (who.length) previous = who;
		if (
			!unrelated.test(clause) &&
			!/(?:举例|例如|假设|如果我说|for example|suppose that|what if I say)/iu.test(clause)
		)
			continue;
		if (who.length && target.length && !who.some((pattern) => target.includes(pattern))) continue;
		// A named coworker's relevance says nothing about a second person.
		const named = /(?:同事|朋友)?((?:老(?!婆|公)|小|阿)[\p{Script=Han}])/u.exec(clause)?.[1];
		if (named && !text.includes(named) && (target.length || /(?:老|小|阿)[\p{Script=Han}]/u.test(text))) continue;
		if (who.length || pronoun || named || /人物|\bperson\b/iu.test(clause)) return true;
	}
	return false;
}
export function excluded(note, user = '') {
	const { type, text, detail = '' } = note;
	if (privateInfo(text + '\n' + detail)) return true;
	if (
		/^(?:AGENTS\.md\s*(?:规定|要求|中|:)|(?:项目|工程|本项目|仓库)?(?:整体)?(?:架构|目录结构|代码结构)(?:采用|是|为|包括|如下|[:：])|(?:源码|源代码|配置文件|入口|文件|代码)(?:存放|保存在|路径|位于|在)\s*[\w./\\~-]+|(?:git\s+)?commit\s+[a-f\d]{7,40}\b)/iu.test(
			text
		)
	)
		return true;
	if (/^(?:举例|例如|假设|比如|如果我说|for example|suppose that|what if)/iu.test(text)) return true;
	if (type === 'Character') {
		// Lack of evidence for project relevance is not a reason to discard a person.
		return excludedPerson(text, user);
	}
	// Reject direct restatements. The prompts handle semantic judgments, such
	// as the external rationale behind a technical constraint.
	return (
		/^(?:AGENTS\.md\s*(?:规定|要求|中|:)|(?:项目|仓库|本项目|本仓库|the project|this repo)\s*(?:使用|采用|基于|uses?)\s*[\w.+-]+[。.!！]?$|(?:源代码|入口文件|文件|目录|源码|前端代码|后端代码)(?:路径|位于|在)|(?:source|entry point|file) (?:is )?(?:located )?(?:at|in) \S+$)/iu.test(
			text
		) ||
		/^(?:刚刚|本次|此次|今天)?(?:通过修改|修改了|修复了|运行了|执行了).{0,80}(?:错误|成功|问题|通过|bug)[。.!]?$/iu.test(
			text
		)
	);
}

export function normalized(text) {
	return (text ?? '')
		.normalize('NFC')
		.trim()
		.replace(/[ \t]+/gu, ' ')
		.replace(/[。！!]$/u, '')
		.replace(
			/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/gu,
			(_, y, m, d) => y + '-' + m.padStart(2, '0') + '-' + d.padStart(2, '0')
		);
}

export function subject(text) {
	return text
		.replace(/老婆|太太|媳妇儿?/gu, '妻子')
		.replace(/^(?:我|用户)的?妻子/u, '用户的妻子')
		.replace(/我的/gu, '用户的')
		.replace(/\s+/gu, ' ')
		.replace(/(?<=\p{Script=Han}) | (?=\p{Script=Han})/gu, '')
		.replace(/[。.!！]$/u, '');
}
// Compare common date spellings without modifying stored text. Avoid
// treating a version, a fraction inside a path, or a missing year as a
// complete timestamp. No year is inferred here.
const months = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
const monthWord =
	'(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const dayWord = '(0?[1-9]|[12]\\d|3[01])(?:st|nd|rd|th)?';
const dateYear = '(?:,?\\s+(\\d{4}))?\\b';
const monthFirst = new RegExp('\\b' + monthWord + '\\.?\\s+' + dayWord + dateYear, 'giu');
const dayFirst = new RegExp('\\b' + dayWord + '\\s+' + monthWord + dateYear, 'giu');
const englishDate = (month, day, year) =>
	(year ? year + '年' : '') + (months.indexOf(month.slice(0, 3).toLowerCase()) + 1) + '月' + Number(day) + '日';
export function comparable(text) {
	return subject(normalized(text))
		.replace(monthFirst, (_, m, d, y) => englishDate(m, d, y))
		.replace(dayFirst, (_, d, m, y) => englishDate(m, d, y))
		.replace(
			/(?<![a-z\d_./-])(?:(\d{4})[-/年])?(0?[1-9]|1[0-2])[-/月](0?[1-9]|[12]\d|3[01])(?:[日号]|(?![a-z\d_/-]|\.\d))/giu,
			(_, year, m, d) => (year ? year + '年' : '') + Number(m) + '月' + Number(d) + '日'
		);
}

// Keep the actual value when comparing duplicate dates. The same
// wording normalizer is used to find a possible change of date.
export function datedFact(text) {
	return comparable(text)
		.replace(
			/(验收|签收|发布|交付|上线|截止)(?:日期|时间|日)?(?:是|为|在|改为|改至|改到|定于|定在|调整到|确定为)?(?=(?:\d{4}年)?\d{1,2}月\d{1,2}日)/gu,
			'$1'
		)
		.replace(
			/\b(deadline|acceptance|release|delivery)(?: date)?(?:\s+(?:is|on|due|by|moved to|set to))*\s+(?=(?:\d{4}年)?\d{1,2}月\d{1,2}日)/giu,
			(_, key) => key.toLowerCase() + ' '
		);
}

export function canonical(text) {
	return datedFact(text)
		.replace(/(?:不再|并不|不)?喜欢/gu, '喜欢')
		.replace(/(?:改为|改至|改到|定于|定在|调整到|确定为)/gu, '')
		.replace(/(?:验收|签收)(?:日期|时间|日)?(?:是|为|在)?/gu, '验收')
		.replace(/(?:\d{4}年)?\d{1,2}月\d{1,2}[日号]?/gu, 'DATE');
}

function alignDates(text, context) {
	const years = new Set([...context.matchAll(/\b(\d{4})[-年]/gu)].map((match) => match[1]));
	if (years.size !== 1) return text;
	return text.replace(
		/(?<![年\d])(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/gu,
		(_, m, d) => [...years][0] + '-' + m.padStart(2, '0') + '-' + d.padStart(2, '0')
	);
}
export function equivalent(a, b, context = '') {
	const key = (item) => [
		item.op ?? 'update',
		item.type,
		normalized(alignDates(normalized(item.text), context)),
		normalized(item.detail),
	];
	return digest(key(a)) === digest(key(b));
}

export function link(note) {
	return '- [' + note.text.replace(/[\\[\]]/gu, '\\$&') + '](' + note.path + ')';
}

export function parseLinks(content = '') {
	const paths = new Set();
	const result = [];
	for (const row of indexNotes(content ?? '', 'MEMORY.md', undefined, true).reverse()) {
		const match = /^\[((?:\\.|[^\]\\])+)\]\(([^()]+)\)$/u.exec(row.text);
		if (
			!match ||
			!fileName.test(match[2]) ||
			containsCredential(match[2]) ||
			!/^\s*[-*+]\s+/u.test(content.slice(row.start, row.end))
		)
			continue;
		const path = match[2];
		result.push({ ...row, text: match[1].replace(/\\([\\[\]])/gu, '$1'), path, duplicate: paths.has(path) });
		paths.add(path);
	}
	return result;
}

/** Retain comments, headings, hand-written sections and line endings. */
export function reviseIndex(content, remove, insert) {
	const before = content ?? '';
	const eol = before.includes('\r\n') ? '\r\n' : '\n';
	const bom = before.startsWith('\uFEFF') ? '\uFEFF' : '';
	let offset = bom.length;
	let kept = '';
	for (const row of parseLinks(before)) {
		if (!remove.has(row.path)) continue;
		if (row.protectedBlock) invalid('protected');
		kept += before.slice(offset, row.start);
		offset = row.end;
	}
	kept += before.slice(offset);
	const front = kept.match(/^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)(?:\r?\n|$)/u)?.[0] ?? '';
	const prefix =
		front +
		(kept.slice(front.length).match(/^(?:[ \t]*\r?\n)*#[ \t]+[^\r\n]*(?:\r?\n|$)(?:[ \t]*\r?\n)*/u)?.[0] ?? '');
	const lines = insert.map((item) => link(item) + eol).join('');
	return bom + prefix + (prefix && !prefix.endsWith('\n') && lines ? eol : '') + lines + kept.slice(prefix.length);
}

export function record(note, source, previous, confirmed = false) {
	const id = previous?.id ?? randomUUID();
	const now = new Date().toISOString();
	const path = previous?.path?.startsWith(note.type + '/') ? previous.path : note.type + '/' + id + '.md';
	return {
		id,
		path,
		type: note.type,
		key: note.key,
		text: note.text,
		detail: note.detail,
		session_id: source.sessionId ?? null,
		extracted_at: source.extractedAt ?? null,
		updated_at: source.legacy ? null : now,
		confirmed_at: confirmed ? now : null,
	};
}

export function encodeRecord(item) {
	const obj = { ...item, type: storedType(item), description: item.text };
	const lines = (item.target_id ? fields.concat(pendingFields) : fields)
		.filter((k) => obj[k] !== undefined)
		.map((k) => k + ': ' + JSON.stringify(obj[k]));
	return '---\n' + lines.join('\n') + '\n---\n\n' + (item.detail || item.text) + '\n';
}

// Accept scalar YAML and quoted JSON strings. Never evaluate tags or aliases.
export function decodeRecord(path, raw, pending = false) {
	if (!raw || !fileName.test(path)) invalid('record-invalid');
	const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/u.exec(raw);
	if (!match) invalid('record-invalid');
	const meta = Object.create(null);
	for (const line of match[1].split(/\r?\n/u)) {
		const part = /^([a-z_]+):\s*(.*)$/u.exec(line);
		if (!part || part[1] in meta || ![...fields, ...(pending ? pendingFields : [])].includes(part[1]))
			invalid('record-invalid');
		const value = part[2];
		try {
			meta[part[1]] = /^["{[]/u.test(value) || value === 'null' ? JSON.parse(value) : value;
		} catch {
			invalid('record-invalid');
		}
	}
	const { id, type: diskType, description, session_id, ...rest } = meta;
	if (
		typeof id !== 'string' ||
		!identifier.test(id) ||
		diskType !== path.split('/')[0] ||
		!STORED_TYPES.includes(diskType) ||
		!['session_id', ...dateFields].every((k) => k in meta) ||
		(session_id != null && (typeof session_id !== 'string' || /[\p{Cc}]/u.test(session_id))) ||
		dateFields.some(
			(k) => rest[k] != null && (typeof rest[k] !== 'string' || !Number.isFinite(Date.parse(rest[k])))
		)
	)
		invalid('record-invalid');
	const type = diskType === 'feedback' ? 'experience' : diskType;
	const body = match[2].trim().replaceAll('\r\n', '\n');
	const key = meta.key ?? type;
	const note = proposal({ type, key, text: description, detail: body && body !== description ? body : undefined });
	if (!note || privateInfo(body) || privateInfo(description) || unsafeInstruction(description))
		invalid('record-invalid');
	if (
		pending &&
		(typeof rest.target_id !== 'string' ||
			!identifier.test(rest.target_id) ||
			!['update', 'delete'].includes(rest.op) ||
			!fileName.test(rest.target_path ?? '') ||
			!Number.isFinite(Date.parse(rest.source_time)) ||
			(rest.rule_review !== undefined &&
				(typeof rest.rule_review !== 'string' || !/^[a-f0-9]{64}$/u.test(rest.rule_review))) ||
			(rest.explicit_target !== undefined && rest.explicit_target !== 'true') ||
			(rest.rank !== undefined &&
				(!Array.isArray(rest.rank) ||
					rest.rank.length !== 5 ||
					rest.rank.some((v) => typeof v !== 'string') ||
					!Number.isFinite(Date.parse(rest.rank[0])) ||
					rest.rank[3] !== rest.target_id)) ||
			!['target_hash', 'event_id', 'content_id', 'source_time', 'source_seq', 'scope', 'rules_hash'].every(
				(k) => typeof rest[k] === 'string'
			) ||
			(rest.alternative !== undefined &&
				(!rest.alternative ||
					!proposal(rest.alternative.type === 'feedback' ? { ...rest.alternative, type: 'experience' } : rest.alternative) ||
					!['update', 'delete'].includes(rest.alternative.op) ||
					!STORED_TYPES.includes(rest.alternative.type) ||
					excluded(rest.alternative) ||
					Object.keys(rest.alternative).some(
						(k) =>
							![
								'type',
								'text',
								'key',
								'detail',
								'session_id',
								'extracted_at',
								'op',
								'target_hash',
								'rules_hash',
								'archive_id',
							].includes(k)
					) ||
					['target_hash', 'rules_hash', 'archive_id'].some(
						(k) => rest.alternative[k] != null && typeof rest.alternative[k] !== 'string'
					) ||
					(rest.alternative.session_id != null && typeof rest.alternative.session_id !== 'string') ||
					(rest.alternative.extracted_at != null &&
						!Number.isFinite(Date.parse(rest.alternative.extracted_at))))))
	)
		invalid('record-invalid');
	return { ...rest, ...note, id, session_id: session_id ?? null, raw, path, version: hash(raw) };
}

// Read older schema-8 drafts for cleanup only. A legacy import is never
// an everyday proposal, even if it happened to have only one suggestion.
export function isDailyProposal(item) {
	return item.alternative === undefined && item.archive_id === undefined;
}

export function publicBody(item) {
	return (
		'id: ' + item.id + '\ntype: ' + item.type + '\ndescription: ' + item.text + '\n\n' + (item.detail || item.text)
	);
}
