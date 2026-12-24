/** Local, deterministic conversion of 0.7 Markdown. No model, network
 * access or implicit fallback to a different workspace or source. */
import { join } from 'node:path';
import { readdir } from 'node:fs/promises';
import { HEADER } from './auto-memory.js';
import { checkDirectory, dataEntries, isInternalName, statIfPresent } from './filesystem.js';
import { inspectSource } from './memory-write.js';
import { indexNotes } from './memory-index.js';
import { matchesMemoryFile, STORED_TYPES } from './paths.js';
import {
	canonical,
	datedFact,
	classify,
	decodeRecord,
	encodeRecord,
	excluded,
	link,
	parseLinks,
	proposal,
	record,
	sensitive,
	subject,
} from './records.js';
import { checkMemorySize, digest, invalid, MEMORY_FILE_BYTES, readText } from './transactions.js';

const autoName = 'AUTO_MEMORY.md';
const canonicalName = 'MEMORY.md';
const MAX_TEXT = 16 * 1024 * 1024;
const MAX_ENTRIES = 10000;
const plain = (text) => text.replace(/^\uFEFF/u, '').replaceAll('\r\n', '\n');
const managedLine = /^- \*\*[^*\r\n]+\*\*: [^\r\n]+(?:\r?\n)?$/u;
const named = /^(?:[-*+]|\d+[.)])\s+\*\*/u;
const cleanKey = (key) =>
	Array.from(
		key
			.normalize('NFC')
			.replace(/[^\p{L}\p{N}_.-]+/gu, '-')
			.replace(/^[^\p{L}\p{N}]+|[-.]+$/gu, '')
	)
		.slice(0, 48)
		.join('') || 'legacy';

async function hasRecords(root) {
	for (const type of STORED_TYPES) {
		const dir = join(root, 'memory', type);
		if (!(await checkDirectory(dir))) continue;
		for (const entry of await readdir(dir, { withFileTypes: true })) {
			if (!entry.isFile() || !entry.name.endsWith('.md') || entry.name.startsWith('.')) continue;
			const path = type + '/' + entry.name;
			const raw = await readText(root, 'memory/' + path, MEMORY_FILE_BYTES);
			if (!raw?.startsWith('---') && !raw?.startsWith('\uFEFF---')) continue;
			try {
				decodeRecord(path, raw);
				return true;
			} catch {
				if (/^id:\s*.+$/mu.test(raw) && /^description:/mu.test(raw)) return true;
			}
		}
	}
	return false;
}

async function sources(root, config, signal) {
	const dir = join(root, 'memory');
	if (!(await checkDirectory(dir))) return;
	const configured = config.indexFile ?? canonicalName;
	const rows = await dataEntries(dir, { withFileTypes: true });
	const names = rows
		.filter(
			(e) =>
				!isInternalName(e.name) &&
				/\.md$/iu.test(e.name) &&
				(!e.name.startsWith('.') || e.name.toLowerCase() === configured.toLowerCase())
		)
		.map((e) => e.name)
		.sort();
	const actual = (name) => {
		const candidates = names.filter((n) => n.toLowerCase() === name.toLowerCase());
		if (candidates.length > 1) invalid('migration-unsafe');
		return candidates[0];
	};
	const auto = actual(autoName),
		index = actual(configured),
		main = actual(canonicalName);
	const topics = await checkDirectory(join(dir, 'topics'));
	if (!names.length && !topics) return;
	const files = new Map();
	let remaining = MAX_TEXT;
	async function addFile(file) {
		signal?.throwIfAborted();
		if (files.has(file)) return;
		const path = 'memory/' + file;
		const meta = await statIfPresent(join(root, path));
		if (!meta?.isFile() || meta.nlink !== 1) invalid('migration-unsafe');
		checkMemorySize(path, meta.size);
		if (meta.size > remaining || files.size >= 16384) invalid('migration-limit');
		const raw = await readText(root, path, Math.min(remaining, MEMORY_FILE_BYTES));
		if (raw === null) invalid('migration-changed');
		remaining -= Buffer.byteLength(raw);
		files.set(file, raw);
	}
	if (main) {
		await addFile(main);
		const raw = files.get(main);
		const links = parseLinks(raw);
		if (
			!links.length &&
			/^\s*[-*+]\s+\[.+?\]\((?:Character|experience|feedback|project|reference)\/[^()\r\n]+\.md\)\s*$/mu.test(raw)
		)
			invalid('migration-mixed');
		if (links.length) {
			const offsets = new Set(links.map((l) => l.start));
			const mixed = indexNotes(raw, main, undefined, true).some(
				(row) => !offsets.has(row.start) && /^(?:[-*+]|\d+[.)])\s+/u.test(raw.slice(row.start, row.end))
			);
			if (mixed || auto || topics || (index && index !== main)) invalid('migration-mixed');
			return; // Let v8 hydrate, report and repair each linked record normally.
		}
	}
	if (!index && !main && !auto) invalid('migration-index');
	if (index) await addFile(index);
	if (auto) await addFile(auto);
	const managed = !!auto && plain(files.get(auto)).startsWith(HEADER);
	const manuals = [...new Set([index, main].filter(Boolean))];
	const active = manuals.some((name) => files.get(name).trim());
	if (!active && !managed) {
		if (!auto && !topics && names.every((n) => manuals.includes(n))) return;
		invalid('migration-index');
	}
	if (
		(!index && configured.toLowerCase() !== canonicalName.toLowerCase() && main) ||
		(!active && names.some((name) => name !== auto && !manuals.includes(name)))
	)
		invalid('migration-index');
	if ((await hasRecords(root)) || (await readText(root, 'TEMP_MEMORY/TEMP_MEMORY.md', MEMORY_FILE_BYTES)) !== null)
		invalid('migration-mixed');
	for (const file of names) await addFile(file);
	const stack = topics ? ['topics'] : [];
	while (stack.length) {
		const sub = stack.pop();
		const path = join(dir, sub);
		if (!(await checkDirectory(path))) invalid('migration-changed');
		const entries = await dataEntries(path, { withFileTypes: true });
		for (const child of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
			const file = sub + '/' + child.name;
			if (isInternalName(child.name)) continue;
			if (child.isSymbolicLink()) invalid('migration-unsafe');
			if (child.isDirectory()) stack.push(file);
			else if (/\.md$/iu.test(child.name)) await addFile(file);
		}
	}
	return { files, manuals, main, auto, managed, dir };
}

async function legacyDetail(legacy, text) {
	// Resolve only to a verified path already enumerated in topics/.
	const match = /\[[^\]]+\]\((topics\/[^\r\n]+)\)\s*$/u.exec(text);
	if (!match) return /\[details\]\(|\]\(topics\//iu.test(text) ? undefined : { text };
	let ref = match[1];
	if (!legacy.files.has(ref)) {
		try {
			ref = decodeURIComponent(ref);
		} catch {
			return;
		}
	}
	if (ref.split('/').some((s) => !s || s === '.' || s === '..' || s.includes('\\'))) return;
	if (!legacy.files.has(ref)) {
		const alias = [...legacy.files.keys()].find((path) => path.toLowerCase() === ref.toLowerCase());
		if (!alias || !(await matchesMemoryFile(legacy.dir, alias, ref))) return;
		ref = alias;
	}
	const raw = legacy.files.get(ref);
	if (!raw) return;
	const detail = plain(raw)
		.replace(/^<!-- dsh-project-automemory:topic:v1 -->\n# [^\n]+\n\n/u, '')
		.trim();
	const summary = text.slice(0, match.index).trim();
	if (!summary || !detail) return;
	return { text: summary, detail, ref };
}

// A 0.7 key can be the only subject or environment in a sentence. v8 sends
// only the description to the model, so include that context *before*
// deduplication. Generic labels do not split two self-contained facts.
const genericLabel =
	/^(?:legacy|偏好|日期|验收|进度|配色|评审|签收|主题|反馈|经验|客户|项目|约定|人物|说明|时间|截止日|计划|规则|备注|新旧|冲突|旧接口|preferences?|project|decisions?|deadlines?|experience|feedback|reference|character|review|notes?)$/iu;
const subjectlessPreference = /^(?:喜欢|偏好|不喜欢|不再喜欢|讨厌|擅长|熟悉|(?:likes?|prefers?|dislikes?)\s)/iu;
const scopeLabel =
	/(?:客户[甲乙丙丁戊己庚辛壬癸一二三四五六七八九十A-Z0-9]|[甲乙丙丁戊己庚辛壬癸一二三四五六七八九十A-Z0-9]\s*客户|前端|后端|生产环境|测试环境|开发环境|阶段|批次|第.{1,5}批|妈妈|父亲|母亲|爸爸|妻子|丈夫|配偶|媳妇|同事|朋友|\b(?:staging|prod|production|dev|backend|frontend|customer|client|phase|batch)\b)/iu;
function contextual(key, heading, text) {
	const compact = (s) => subject(s).replace(/\s/gu, '').toLowerCase();
	const body = compact(text);
	const explicit = /^(?:(?:我|用户)的?|[a-z\d]+\s*客户|the user|my )/iu.test(text);
	const fragment =
		!classify('', text) ||
		subjectlessPreference.test(text) ||
		/^(?:https?:\/\/|(?:\d{4}[-年/])?\d{1,2}[月/-]\d{1,2})/iu.test(text);
	const labels = [];
	for (const label of new Set([heading, key])) {
		if (!label || label === 'legacy' || body.includes(compact(label))) continue;
		if (
			scopeLabel.test(label) ||
			(fragment && label === key && !subjectlessPreference.test(text)) ||
			(!explicit && !genericLabel.test(label))
		)
			labels.push(label);
	}
	if (!labels.length && subjectlessPreference.test(text)) return;
	return labels.length ? labels.join(' · ') + '：' + text : text;
}

function legacyNote(key, body, heading) {
	let { text } = body;
	const { detail } = body;
	// Keep an independently stated external rationale, not a restatement
	// of instructions that the host will load from the workspace itself.
	const rationale = /^AGENTS\.md\s*(?:规定|要求|中|:).*?(?:因为|原因是|由于|because\s+)(.+)$/iu.exec(text);
	if (rationale && /客户|外部|合同|认证|customer|contract|certification/iu.test(rationale[1]))
		text = text.replace(/^AGENTS\.md\s*(?:规定|要求|中|:)\s*[:：]?\s*/iu, '').trim();
	if (Buffer.byteLength(text) > 384 || (detail && Buffer.byteLength(detail) > 4096)) return { reason: 'oversize' };
	if (sensitive(key + '\n' + text + '\n' + (detail ?? ''))) return { reason: 'sensitive' };
	const type =
		classify(key, text) ??
		(/构建|限流|客户约束|里程碑|交付物|上线|端口|\b(?:build|milestone|rollout|rate limit|launch|project decisions?)\b/iu.test(
			key + ' ' + text
		)
			? 'project'
			: null);
	if (!type) return { reason: 'unclassified' };
	// A standalone generic placeholder can be rendered as plain text.
	// Keep the full original in the immutable archive.
	text = text.replace(/\b(Array|Promise|Map|Set|List|Result)<T>/gu, '$1〈T〉');
	if (excluded({ type, text, detail })) return { reason: 'excluded' };
	text = contextual(key, heading, text);
	if (!text) return { reason: 'unclassified' };
	if (Buffer.byteLength(text) > 384) return { reason: 'oversize' };
	const note = proposal({ key: cleanKey(key), type, text, detail });
	if (!note) return { reason: 'protected-block' };
	if (excluded(note)) return { reason: 'excluded' };
	return { note };
}

// Compare a leading customer label in the heading and in the sentence
// identically. Do not infer a customer for a generic deadline.
const customerPrefix =
	/^(?:([a-z0-9]+|[甲乙丙丁戊己庚辛壬癸])客户|客户([a-z0-9]+|[甲乙丙丁戊己庚辛壬癸])|(?:customer|client)\s+([a-z0-9]+)\b)\s*[:：]?\s*/iu;
function factOf(entry) {
	const note = entry.note;
	const full = datedFact(note.text);
	const match = customerPrefix.exec(full) ?? customerPrefix.exec(subject(entry.topic));
	const client = (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').toUpperCase();
	const summary = full.replace(customerPrefix, '');
	const fact = canonical(note.text)
		.replace(customerPrefix, '')
		.replace(/\b(?:npm|yarn|pnpm|bun)\b/giu, 'PACKAGE_MANAGER')
		.replace(/((?:端口|port|版本|version)\s*[:=为是]?\s*)v?\d+(?:\.\d+)*/giu, '$1VALUE');
	// The batch remains part of the fact. A missing year never picks up
	// the year of another candidate. datedFact already handles ISO dates.
	const dates = [...summary.matchAll(/(?:(\d{4})年)?\d{1,2}月\d{1,2}日/gu)];
	const dated = dates.length === 1 && /验收|发布|截止|交付|上线|deadline|acceptance|release|delivery/iu.test(fact);
	const definite =
		!/PACKAGE_MANAGER|VALUE/u.test(fact) &&
		(dated || (dates.length === 0 && fact.match(/喜欢/gu)?.length === 1 && note.type === 'Character'));
	return {
		key: digest([client, summary]),
		slot: digest([client, fact]),
		family: dated ? fact : undefined,
		client,
		year: dates[0]?.[1],
		definite,
	};
}

// Compare cosmetic differences in prose only. Keep the chosen original
// unchanged and do not fold a URL, literal, path or code identifier.
function detailKey(value) {
	const plain = value.normalize('NFC').trim();
	if (/[/\\`=]|https?:/iu.test(plain)) return plain;
	return plain
		.replace(/[\uFF01-\uFF5E]/gu, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
		.replace(/[ \t\u3000]+/gu, ' ')
		.replace(/。$/u, '');
}

function organize(entries, manuals, reverse) {
	const groups = new Map(),
		slots = new Map(),
		families = new Map();
	for (const entry of entries) {
		if (!entry.note) continue;
		const { key, slot, definite, family, client, year } = factOf(entry);
		if (!groups.has(key)) groups.set(key, { sources: [], definite, client, year });
		const group = groups.get(key);
		group.definite &&= definite;
		group.sources.push(entry);
		if (!slots.has(slot)) slots.set(slot, new Set());
		slots.get(slot).add(group);
		if (family) {
			if (!families.has(family)) families.set(family, new Set());
			families.get(family).add(group);
		}
	}
	for (const set of families.values()) {
		const members = [...set];
		if (members.some((g) => g.client) && members.some((g) => !g.client))
			for (const group of members) group.reason = 'conflict-ambiguous';
	}
	for (const group of groups.values()) {
		const { sources } = group;
		const details = new Set(
			sources
				.map((e) => e.note.detail)
				.filter(Boolean)
				.map(detailKey)
		);
		if (details.size > 1 || new Set(sources.map((e) => e.note.type)).size > 1) group.reason = 'conflict-ambiguous';
		group.manual = sources.filter((e) => e.kind === 'manual');
		group.anchor = group.manual[0] ?? sources[0];
		group.id = 'legacy-' + group.anchor.id.slice(0, 24);
		const preferred = group.anchor.note.detail
			? group.anchor
			: (sources.find((e) => e.note.detail) ?? group.anchor);
		const item = record(preferred.note, { legacy: true });
		item.id = group.id;
		item.path = item.type + '/' + item.id + '.md';
		const raw = encodeRecord(item);
		if (Buffer.byteLength(raw) > MEMORY_FILE_BYTES) group.reason = 'oversize';
		if (!group.reason) {
			try {
				const restored = decodeRecord(item.path, raw);
				const [row] = parseLinks(link(item) + '\n');
				if (restored.text !== item.text || row?.text !== item.text || row.path !== item.path)
					group.reason = 'protected-block';
				else group.item = item;
			} catch {
				group.reason = 'protected-block';
			}
		}
	}
	for (const slot of slots.values()) {
		if (slot.size < 2) continue;
		const all = [...slot];
		const manual = all.filter((group) => group.manual.length);
		const winner =
			manual.length === 1 &&
			manual[0].manual.length === 1 &&
			manual[0].anchor.managed &&
			all.every(
				(g) =>
					g.definite &&
					!g.reason &&
					g.year === manual[0].year &&
					g.sources.every((s) => s.managed && (!s.note.detail || (g === manual[0] && !!g.anchor.note.detail)))
			)
				? manual[0]
				: null;
		for (const group of all) {
			if (group === winner) continue;
			group.reason = winner ? 'conflict-auto' : 'conflict-ambiguous';
			group.relatedId = winner?.id;
		}
	}
	const chosen = new Map();
	for (const group of groups.values()) {
		const { anchor, sources, id } = group;
		if (!group.reason) chosen.set(anchor, group.item);
		for (const source of sources) {
			if (group.reason) Object.assign(source, { reason: group.reason, relatedId: group.relatedId });
			else Object.assign(source, { destination: id, reason: source === anchor ? 'imported' : 'merged' });
		}
	}
	const manual = manuals.flatMap((file) => {
		const rows = entries.filter((entry) => entry.file === file && chosen.has(entry));
		return reverse.has(file) ? rows.reverse() : rows;
	});
	const auto = entries.filter((e) => e.kind === 'auto' && chosen.has(e));
	const imported = [];
	for (let i = 0; i < Math.max(manual.length, auto.length); i++) {
		if (manual[i]) imported.push(chosen.get(manual[i]));
		if (auto[i]) imported.push(chosen.get(auto[i]));
	}
	// Preserve the source order of any future structured source that does
	// not belong to either of the two original indexes.
	if (imported.length !== chosen.size) {
		const ordered = new Set(imported);
		for (const item of chosen.values()) if (!ordered.has(item)) imported.push(item);
	}
	if (imported.length !== chosen.size) invalid('migration-changed');
	return imported;
}

export async function planMigration(root, config, signal) {
	const legacy = await inspectSource(() => sources(root, config, signal), signal);
	if (!legacy) return;
	const { files, manuals, main, auto, managed } = legacy;
	const entries = [],
		refs = new Set(),
		reverse = new Set(),
		lines = new Map();
	let budget = MAX_TEXT * 2;
	function add(file, start, original, info = { reason: 'handwritten' }) {
		budget -= Buffer.byteLength(original);
		if (budget < 0 || entries.length >= MAX_ENTRIES) invalid('migration-limit');
		const id = digest([file, start, original]);
		const cursor = lines.get(file) ?? { offset: 0, line: 1 };
		const raw = files.get(file);
		while (cursor.offset < start) if (raw[cursor.offset++] === '\n') cursor.line++;
		lines.set(file, cursor);
		entries.push({ id, file, start, line: cursor.line, ...info });
		if (info.ref) refs.add(info.ref);
	}
	for (const file of [...manuals, ...(auto ? [auto] : [])]) {
		const raw = files.get(file);
		if (file === auto && !managed) {
			add(file, 0, raw, { reason: 'unmarked-auto' });
			continue;
		}
		const kind = file === auto ? 'auto' : 'manual';
		if (
			kind === 'manual' &&
			plain(raw)
				.split('\n')
				.filter((l) => l.trim())
				.every((l) => managedLine.test(l))
		)
			reverse.add(file);
		const rows = indexNotes(raw, file, undefined, true).reverse();
		function gap(start, end) {
			const text = plain(raw.slice(start, end)).replace(HEADER.trim(), '').trim();
			if (
				text &&
				(!text.split('\n').every((line) => !line.trim() || /^#{1,6}\s/u.test(line.trim())) || sensitive(text))
			)
				add(file, start, text, { reason: sensitive(text) ? 'sensitive' : 'protected-block' });
		}
		let offset = 0;
		for (const row of rows) {
			signal?.throwIfAborted();
			gap(offset, row.start);
			offset = row.end;
			const source = raw.slice(row.start, row.end);
			const marked = managedLine.test(source);
			const heading = sensitive(row.heading) ? '' : row.heading;
			const key = named.test(source) ? row.key : heading || 'legacy';
			const body = await legacyDetail(legacy, row.text);
			let info;
			if (sensitive(source)) info = { reason: 'sensitive' };
			else if (row.protectedBlock || (kind === 'auto' && !marked)) info = { reason: 'protected-block' };
			else if (!body) info = { reason: 'broken-link' };
			else info = legacyNote(key, body, heading);
			add(file, row.start, source + (body?.detail ? '\n' + body.detail : ''), {
				...info,
				kind,
				topic: key,
				managed: marked,
				ref: body?.ref,
			});
		}
		gap(offset, raw.length);
	}
	for (const [file, raw] of files) if (!manuals.includes(file) && file !== auto && !refs.has(file)) add(file, 0, raw);
	const imported = organize(entries, manuals, reverse);
	const indexBytes = imported.reduce((n, item) => n + Buffer.byteLength(link(item)) + 1, 0);
	checkMemorySize('memory/MEMORY.md', indexBytes, { writing: true });
	const mapping = entries.map(({ id, file, start, line, ref, destination, kind, reason, relatedId }) => ({
		id,
		file,
		start,
		line,
		ref,
		kind: kind ?? 'other',
		destination: destination ?? 'backup',
		reason,
		relatedId,
	}));
	const configured = config.indexFile ?? canonicalName;
	return {
		id: digest([root, configured, MEMORY_FILE_BYTES, [...files]]),
		imported,
		mapping,
		files: [...files],
		index: main,
		auto: managed ? auto : undefined,
		configured,
		previousLimit: config.maxBytes,
	};
}
