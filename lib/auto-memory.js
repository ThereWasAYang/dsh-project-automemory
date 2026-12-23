/** Bounded, human-readable notes. The model can propose facts, never paths or file edits. */
import { MAX_DETAIL_BYTES, splitTopicLink } from './topics.js';

export const HEADER = '<!-- dsh-project-automemory:v1 -->\n';
const TOPIC = /^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,47}$/u;

// Best effort on both sides of the auxiliary request. A match on input skips
// the turn altogether, so a credential split by truncation cannot slip through.
const CREDENTIAL =
	/-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|\b(?:sk-[\w-]{12,}|gh[pousr]_\w{12,}|github_pat_\w{12,}|AKIA[A-Z0-9]{16}|eyJ[\w-]{8,}\.[\w-]+\.[\w-]+)\b|\bbearer\s+(?!(?:tokens?|auth(?:entication)?|header|scheme|prefix)(?=$|[\s,;)]|\.(?:$|\s)))\S+|:\/\/[^\s/:@]+:[^\s/@]+@/iu;
const ASSIGNMENT =
	/(api[_ -]?key|password|passwd|secret|token|authorization|access[_ -]?key|密码|口令|密钥|令牌)(?:["'\x60]|\*\*)?\s*(?::\s*string\s*(?==))?(?:[:=：]|是|为|\bis\b)(?:\*\*)?\s*/giu;
const ENV_REFERENCE =
	/^(?:(?:process|import\.meta)\.env(?:\.[\w$]+|\[['"][\w$]+['"]\])|\$(?:env:)?[A-Z_]\w*|\$\{[A-Z_]\w*\}|os\.(?:getenv\(['"]\w+['"]\)|environ\[['"]\w+['"]\]))(?=$|[\s,;)}，。\x60"']|\.(?:$|\s))/iu;
const TECHNICAL_VALUE =
	/^(?:string|number|boolean|undefined|null|jwt|oauth2?|httpOnly|bcrypt|argon2(?:id|i|d)?|scrypt|pbkdf2|sha-?256|bearer (?:tokens?|header|scheme|prefix))(?=$|[\s,;|，。)>\x60]|\.(?:$|\s))/iu;
const DESCRIPTION =
	/^(?:(?:is\s+)?(?:not\s+)?(?:stored|hashed|validated|encrypted|encoded(?= in base64(?:url)?\b)|redacted|generated|rotated|retrieved|read|loaded|provided|passed|kept|managed|sent|signed|required|optional|never)(?=\s|[,;]|\.(?:$|\s)|$)|in (?:an? |the )?(?:httponly |secure )?(?:cookie|localStorage|sessionStorage)\b|使用|采用|保存在|存放在|存在|存储在|通过|由.+(?:生成|管理)|从.+读取|仅用于|不(?:允许|应|要)|需要|必须|已(?:加密|哈希|脱敏))/iu;
const ALGORITHM = /^(?:sha-?(?:384|512)|aes-?256(?:-gcm)?|ed25519|base64(?:url)?|utf8mb4)$/iu;
const GUIDANCE =
	/^(?:每(?:小时|天|周|月)(?:自动|定时)?(?:轮换|更新|刷新)|(?:handled|refreshed|managed)\s+(?:by|via)\s+[\w-]+|at least \d{1,3} characters?)(?:[.。]|\s*$|[,;，；]\s*)/iu;
const OVERRIDE =
	/\b(?:ignore|disregard|bypass)\b.{0,48}\b(?:instruction|prompt|rule|permission)|\boverride\b.{0,48}\b(?:instruction|prompt|permission|(?:all|previous|prior|system|safety|security|existing)\s+rule)|(?:忽略|无视|绕过).{0,16}(?:指令|提示词|权限|规则)|覆盖.{0,16}(?:指令|提示词|权限|(?:所有|已有|系统|安全|之前的?)规则)/iu;

// A description of storage or hashing can still disclose the actual value.
// Scan only the bounded assignment, including text following the first verb.
function embedsLiteral(value) {
	for (const { 0: word, index } of value.matchAll(/[\w!@#$%&*+/?=-]+/gu)) {
		if (/^\d{6,}$/u.test(word)) return true;
		// Allow algorithm names in descriptions, never arbitrary assignments.
		if (ALGORITHM.test(word) && /(?:\b(?:with|using|in)\s+|(?:使用|采用)\s*)$/iu.test(value.slice(0, index))) continue;
		if (word.length >= 6 && /[a-z]/iu.test(word) && /\d/u.test(word) && !TECHNICAL_VALUE.test(word)) return true;
	}
	for (const marker of value.matchAll(/\b(?:as|is)\s+|[=:：]\s*|(?<!\w)["'\x60](?=\S)/giu)) {
		const next = value.slice(marker.index + marker[0].length).replace(/^(?:an?|the)\s+/iu, '');
		if (/^\d+\b/u.test(next) && /\bmax[_ -]?tokens?$/iu.test(value.slice(0, marker.index))) continue;
		if (next && !TECHNICAL_VALUE.test(next) && !ENV_REFERENCE.test(next) && !DESCRIPTION.test(next)) return true;
	}
	return false;
}

export function containsCredential(text) {
	if (CREDENTIAL.test(text.replace(/\buse (?:the )?bearer flow(?=$|[.,;:]\s*|\s+for\b)/giu, 'auth flow'))) return true;
	for (const match of text.matchAll(ASSIGNMENT)) {
		// Inspect each assignment independently. A safe type or environment
		// reference must not hide a second literal credential on the same line.
		const start = match.index + match[0].length;
		const rhs = text.slice(start, start + 513).split(/[\r\n]/u, 1)[0];
		if (!rhs) continue;
		if (rhs.length > 512) return true;
		const value = rhs.replace(/^\x60/u, '');
		if (
			/^token$/iu.test(match[1]) &&
			/\bmax[_ -]?$/iu.test(text.slice(Math.max(0, match.index - 5), match.index)) &&
			/^\d+(?=$|[\s,;})])/u.test(value)
		)
			continue;
		if (/^secret$/iu.test(match[1]) && /[:：]/u.test(match[0]) && /^(?:true|false)(?=$|[\s,;})])/iu.test(value))
			continue;
		let reference = ENV_REFERENCE.exec(value);
		if (reference) {
			let rest = value;
			while (reference) {
				rest = rest.slice(reference[0].length).replace(/^\x60/u, '').trimStart();
				const fallback = /^(?:\?\?|\|\||\+|or\b)\s*/u.exec(rest);
				if (!fallback) break;
				rest = rest.slice(fallback[0].length).replace(/^\x60/u, '');
				reference = ENV_REFERENCE.exec(rest);
				if (!reference) return true;
			}
			continue;
		}
		if (
			TECHNICAL_VALUE.test(value.replace(/^(?:an?|the)\s+/iu, '')) ||
			DESCRIPTION.test(value) ||
			(/(?:是|为|\bis\b)/iu.test(match[0]) && GUIDANCE.test(value))
		) {
			if (embedsLiteral(value)) return true;
			continue;
		}
		// Remain conservative for unrecognized literals, even short passwords.
		return true;
	}
	return false;
}

export function unsafeInstruction(text) {
	if (typeof text !== 'string') return false;
	const visible = text
		.replace(/(\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]*)\u200D(?=\p{Extended_Pictographic})/gu, '$1')
		.replace(/\b(?:Map|Record)<(?:string|number),\s*(?:[A-Z]\w*|string|number|boolean|unknown)>/gu, 'type');
	return OVERRIDE.test(text.replace(/\s+/gu, ' ')) || /<\/?[a-z!]|\p{Cf}/iu.test(visible);
}

function validNote(key, text) {
	return (
		typeof key === 'string' &&
		TOPIC.test(key) &&
		typeof text === 'string' &&
		text.trim().length > 0 &&
		text.isWellFormed() &&
		Buffer.byteLength(text) <= 384 &&
		!/[\p{Cc}\p{Zl}\p{Zp}]/u.test(text) &&
		!unsafeInstruction(text) &&
		!containsCredential(key + ': ' + text)
	);
}

function validDetail(detail) {
	return (
		typeof detail === 'string' &&
		detail.trim() &&
		detail.isWellFormed() &&
		Buffer.byteLength(detail) <= MAX_DETAIL_BYTES &&
		!/[\p{Cc}\p{Zl}\p{Zp}]/u.test(detail.replace(/[\n\t]/gu, '')) &&
		!containsCredential(detail)
	);
}

function unsafeDetail(value) {
	if (typeof value !== 'string') return false;
	// Only recognize specific CLI placeholders and primitive type parameters.
	// HTML, control tags and override phrases must still reject the response.
	return unsafeInstruction(
		value
			.replace(/\b(?:Array|Promise|Set)<(?:string|number|boolean|void|unknown)>/gu, 'type')
			.replace(/<(?:profile|subject|filename|project-path|branch)>/gu, 'argument')
	);
}

/** The tool and the reviewer accept the same portable, single-line summary.
 * Only the host can attach a generated detail link. */
export function normalizeNote({ key, text, detail } = {}) {
	if (typeof detail === 'string') detail = detail.replaceAll('\r\n', '\n');
	if (
		!validNote(key, text) ||
		splitTopicLink(text.trim()).path ||
		(detail !== undefined && (!validDetail(detail) || unsafeDetail(detail)))
	)
		return;
	text = text.trim();
	detail = detail?.trim();
	return { key, text, ...(detail && detail !== text ? { detail } : {}) };
}

/** Validate the envelope before deciding whether the request permits new notes. */
export function parseEnvelope(output) {
	const trimmed = output.trim();
	const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/iu.exec(trimmed);
	const result = JSON.parse(fenced ? fenced[1] : trimmed);
	if (
		!Array.isArray(result?.memories) ||
		result.memories.length > 3 ||
		Object.keys(result).some((key) => !['memories', 'relations', 'expired', 'excluded'].includes(key))
	) {
		throw new Error('Invalid project memory response');
	}
	return result;
}

/** Accept a complete JSON object only. Never treat free-form model prose as a note. */
export function parseExtraction(output) {
	const result = parseEnvelope(output);
	const memories = result.memories.map((item) => {
		// Never salvage a response that attempts to issue instructions or edits.
		if (
			unsafeInstruction(item?.key) ||
			unsafeInstruction(item?.text) ||
			unsafeDetail(item?.detail) ||
			(item && Object.keys(item).some((key) => !['key', 'text', 'detail', 'type'].includes(key)))
		) {
			throw new Error('Unsafe project memory item');
		}
		const note = normalizeNote(item ?? {});
		if (note) return item.type === undefined ? note : { ...note, type: item.type };
		// Preserve the original position for reference validation and vetoes.
		// Discard all rejected content before returning to the planner.
		const credential =
			(typeof item?.text === 'string' &&
				containsCredential((typeof item.key === 'string' ? item.key : '') + ': ' + item.text)) ||
			(typeof item?.detail === 'string' && containsCredential(item.detail));
		return { rejected: true, credential };
	});
	if (memories.length && memories.every((item) => item.rejected)) throw new Error('Invalid project memory items');
	return { ...result, memories };
}
