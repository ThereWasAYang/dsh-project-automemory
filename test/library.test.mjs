/** End-to-end storage and review boundary cases from the v0.8 design. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { projectReminder, contextUsage } from '../lib/context.js';
import { applyProposals, decide, decisionRows, sourceOf } from '../lib/decisions.js';
import { library, readLocked, rebuildLocked, Edition } from '../lib/library.js';
import { resolveProjectLocation } from '../lib/paths.js';
import { decodeRecord, encodeRecord, equivalent, link, parseLinks, record, TYPES } from '../lib/records.js';
import { reviewFacts } from '../lib/review.js';
import { estimatedTokens } from '../lib/render.js';
import { change, commit, digest, hash, withProject } from '../lib/transactions.js';
import { legacyDraft } from '../fixtures/v08/draft.js';
import { upgradeProject } from '../lib/upgrade.js';
import { visibleSearch, visibleView } from '../lib/visible.js';
const config = { maxBytes: 16384, indexFile: 'MEMORY.md', homeDisplay: '~/.dsh' };
const event = (n, session = 'sample', time = Date.UTC(2026, 11, 20) + n * 1000) =>
	sourceOf(session, n, [], 'test', time, 'source-' + session + '-' + n);
const note = (n, type = 'project') => ({
	key: '交付期' + n,
	type,
	text: '第 ' + n + ' 批订单的客户验收时间为 2026-12-25。',
});
const file = (root, part) => join(root, 'memory', part);
const absentFile = async (path) => assert.rejects(readFile(path), { code: 'ENOENT' });

async function setup(t) {
	const home = await mkdtemp(join(tmpdir(), 'dsh-v8-'));
	t.after(() => rm(home, { recursive: true, force: true }));
	const loc = await resolveProjectLocation({ dshHome: home, projectRoot: home });
	for (const kind of TYPES) await mkdir(join(loc.memoryDir, kind), { recursive: true });
	return loc;
}

async function fixture(loc, count, make = note) {
	const rows = Array.from({ length: count }, (_, idx) => {
		const item = record(make(idx + 1), { sessionId: 'owner-session-private', extractedAt: '2026-12-21T07:00:00.000Z' });
		item.id = 'item-' + (idx + 1);
		item.path = item.type + '/' + item.id + '.md';
		return item;
	});
	for (let i = 0; i < count; i += 20)
		await Promise.all(
			rows.slice(i, i + 20).map((item) => writeFile(join(loc.memoryDir, item.path), encodeRecord(item)))
		);
	await writeFile(join(loc.memoryDir, 'MEMORY.md'), rows.map((item) => link(item) + '\n').join(''));
	return rows;
}

function mutate(loc, fn, options = {}) {
	return withProject(loc, null, async (root) => fn(root, await readLocked(root, { ...config, ...options })));
}
const propose = (loc, notes, source, verdict) =>
	mutate(loc, (root, book) =>
		applyProposals(
			root,
			book,
			notes.map((note) => ({ note, verdict })),
			source
		)
	);
const resolveCard = (loc, action, id, alternative) =>
	mutate(loc, (root, book) => decide(root, book, [], { id, action, alternative }));

test('a pre-release feedback note stays in place on read and rebuild, then moves on a targeted replacement', async (t) => {
	const loc = await setup(t);
	const root = loc.projectDir;
	await mkdir(file(root, 'feedback'));
	const [prior] = await fixture(loc, 1, () => ({ type: 'feedback', key: '设备握手', text: '先握手再授时。' }));
	const original = await readFile(file(root, prior.path), 'utf8');
	const canonical = 'experience/' + prior.id + '.md';
	const snapshot = await library(loc, config);
	assert.deepEqual(snapshot.issues, []);
	assert.equal(snapshot.items[0].type, 'experience');
	assert.match(visibleView(snapshot, 'experience'), /feedback\/item-1\.md/u);
	assert.match(visibleView(snapshot, prior.path), /type: experience/u);
	assert.doesNotMatch(visibleView(snapshot, ''), /feedback/u);
	assert.match(await visibleSearch(snapshot, { path: 'experience', query: '握手' }), /feedback\/item-1.md/u);
	assert.throws(() => decodeRecord(canonical, original), /record-invalid/u);
	assert.throws(() => decodeRecord(prior.path, original.replace('"feedback"', '"experience"')), /record-invalid/u);
	// A real v8 store retains its state even if the owner drops an index line.
	await mkdir(join(root, '.memory-state'), { recursive: true });
	await writeFile(join(root, '.memory-state/state.json'), JSON.stringify({ ...snapshot.state, order: [prior.path] }));
	await writeFile(file(root, 'MEMORY.md'), '# Notes\n');
	await mutate(loc, (root, book) => rebuildLocked(root, book, config));
	assert.equal(await readFile(file(root, prior.path), 'utf8'), original);
	assert.equal((await library(loc, config)).items[0].type, 'experience');
	await absentFile(file(root, canonical));
	const corrected = { type: 'experience', key: prior.key, text: '设备需要先授时再握手。', target_id: prior.id };
	assert.deepEqual((await propose(loc, [corrected], event(2))).statuses, ['replaced']);
	const next = await library(loc, config);
	assert.equal(next.items[0].id, prior.id);
	assert.equal(next.items[0].path, canonical);
	assert.match(next.items[0].raw, /type: "experience"/u);
	assert.doesNotMatch(next.index, /feedback/u);
	await absentFile(file(root, prior.path));
});

test('a pre-release feedback draft retains its original rule check and cannot authorize a different proposal', async (t) => {
	const loc = await setup(t);
	const root = loc.projectDir;
	const [prior] = await fixture(loc, 1, () => ({ type: 'experience', key: '评审', text: '评审时先说明规模。' }));
	const rules = ['评审前先确认影响范围。'];
	const source = sourceOf('test', 1, rules, 'test');
	const update = { key: prior.key, type: 'experience', text: '评审时先列最高风险。', target_id: prior.id };
	await legacyDraft(loc, update, source);
	const page = await library(loc, config);
	const [draft] = page.pending;
	const temp = join(root, 'TEMP_MEMORY');
	const oldPath = 'feedback/' + draft.id + '.md';
	const old = { ...draft, type: 'feedback', path: oldPath };
	old.rule_review = digest([old.rules_hash, old.target_id, old.op, old.type, old.key, old.text, old.detail]);
	await mkdir(join(temp, 'feedback'));
	await writeFile(join(temp, oldPath), encodeRecord(old));
	await rm(join(temp, draft.path));
	await writeFile(join(temp, 'TEMP_MEMORY.md'), link(old) + '\n');
	await writeFile(join(root, '.memory-state/state.json'), JSON.stringify({ ...page.state, pending: [oldPath] }));
	async function accept() {
		await mutate(loc, (root, book) => {
			const [row] = decisionRows(root, book, rules);
			assert.deepEqual(book.issues, []);
			assert.equal(row.proposed.type, 'experience');
			assert.equal(row.state, 'ready');
			return decide(root, book, rules, { action: 'accept', id: row.id });
		});
	}
	await writeFile(join(temp, oldPath), encodeRecord({ ...old, text: '评审时先做其他工作。' }));
	await assert.rejects(accept(), /rule-conflict/u);
	await writeFile(join(temp, oldPath), encodeRecord(old));
	await accept();
	const next = await library(loc, config);
	assert.equal(next.items[0].text, update.text);
	assert.equal(next.items[0].type, 'experience');
	assert.equal(next.pending.length, 0);
	await absentFile(join(temp, oldPath));
});

const sessionWith = (reminder) => ({
	surface: { nodes: [0] },
	eventAt: () => ({
		type: 'user/message',
		data: {
			source: reminder.source,
			content: [{ type: 'text', text: reminder.text }],
		},
	}),
});

for (const count of [0, 1, 255, 256, 257])
	test('A1 preloads ' + count + ' eligible facts by record, regardless of the old byte budget', async (t) => {
		const loc = await setup(t);
		const rows = await fixture(loc, count, (n) => ({
			...note(n),
			text: '批次 ' + n + ' 的验收排期已与客户确认，保留外部认证所需的独立窗口。',
		}));
		const title = '# Project\n\n<!-- ' + '注'.repeat(3600) + ' -->\n\n';
		const index = join(loc.memoryDir, 'MEMORY.md');
		if (count) {
			const a = link(rows[0]);
			const split = a.replace(' 的验收', '\n  的验收');
			const mixed =
				title +
				split +
				'\n' +
				a +
				'\n\n~~~md\n' +
				link(rows.at(-1)) +
				'\n~~~\n\n' +
				'普通的手写段落不应进入模型。\n\n- [丢失](project/missing.md)\n' +
				rows.slice(1).map(link).join('\n') +
				'\n';
			await writeFile(index, mixed);
		}
		const book = await library(loc, config);
		const reminder = await projectReminder(config, undefined, loc);
		assert.equal(book.items.length, count);
		assert.equal(reminder.source.count, Math.min(count, 256));
		assert.equal((reminder.text.match(/^- \[/gmu) ?? []).length, Math.min(count, 256));
		assert.doesNotMatch(reminder.text, /普通的手写|注注注|missing\.md|owner-session-private|批次 257 /u);
		if (count) assert.deepEqual(book.issues, ['record-invalid']);
		if (count >= 256) {
			assert.match(reminder.text, /批次 256 /u);
			assert.ok(Buffer.byteLength(reminder.text) > 16384);
		}
		if (count === 257) {
			assert.match(await visibleSearch(book, { query: '批次 257' }), /item-257\.md/u);
			assert.match(visibleView(book, rows[256].path), /批次 257 /u);
		}
		const usage = contextUsage(config, sessionWith(reminder), loc, book);
		assert.equal(usage.preview, false);
		assert.equal(usage.bytes, Buffer.byteLength(reminder.text));
		assert.equal(usage.count, Math.min(count, 256));
		assert.equal(usage.total, count);
	});

test('A2 manual tail edits do not resend a reminder, but a real revision moves it to the top without losing annotations', async (t) => {
	const loc = await setup(t);
	const rows = await fixture(loc, 260);
	const path = join(loc.memoryDir, 'MEMORY.md');
	const original = await readFile(path, 'utf8');
	const layout = '\uFEFF---\r\nowner: editor\r\n---\r\n# 正式记录\r\n';
	await writeFile(path, layout + original.replaceAll('\n', '\r\n'));
	const session = sessionWith(await projectReminder(config, null, loc));
	const old = link(rows[256]);
	rows[256].text = '第 257 批订单调整交付。';
	await writeFile(path, (await readFile(path, 'utf8')).replace(old, '<!-- 说明 -->\r\n' + link(rows[256])));
	await writeFile(join(loc.memoryDir, rows[256].path), encodeRecord(rows[256]));
	assert.equal(await projectReminder(config, session, loc), undefined);
	await mutate(loc, async (root, book) => {
		const editor = new Edition(root, book);
		const prior = book.items[256];
		editor.set(record({ ...prior, text: '第 257 批下周完成。' }, event(1), prior, true), prior);
		await editor.save();
	});
	const bytes = await readFile(path, 'utf8');
	assert.ok(bytes.startsWith(layout + '- [第 257 批下周完成。]'));
	assert.ok(bytes.includes('<!-- 说明 -->\r\n'));
	assert.ok(bytes.endsWith(link(rows[259]) + '\r\n'));
	assert.equal(parseLinks(bytes).length, 260);
	const next = await projectReminder(config, session, loc);
	assert.match(next.text, /257 批下周完成/u);
	assert.doesNotMatch(next.text, /第 256 批订单/u);
});

test('A3 real 3,000-file corpus, batched comparison, semantic match at 300 and cursor-bound lookup', async (t) => {
	const loc = await setup(t);
	const rows = await fixture(loc, 3000, (n) =>
		n === 300
			? {
					type: 'project',
					key: '甲方验收',
					text: 'A 客户本次验收日期是 12 月 25 日。',
					detail: '仅适用于第一批，第二批按原计划。',
				}
			: { ...note(n), text: '第 ' + n + ' 批订单完成了验收准备，等待业务方排期。' }
	);
	// A 3,000-link legacy index no longer fits. Exercise the model and cursor
	// budgets on the complete projection and the on-disk path on a valid subset.
	const index = join(loc.memoryDir, 'MEMORY.md');
	const large = await readFile(index, 'utf8');
	await assert.rejects(library(loc, { ...config, maxSourceBytes: 900000 }), /index-limit/u);
	assert.equal(await readFile(index, 'utf8'), large);
	await writeFile(index, rows.slice(0, 500).map(link).join('\n') + '\n');
	const book = await library(loc, config);
	assert.equal(book.items.length, 500);
	assert.ok(Buffer.byteLength(book.index) <= 65536);
	const proposed = { key: '签收', type: 'project', text: '甲方首批交付的签收日期调整到 12 月 29 日。' };
	const task = { manual: true, note: proposed, workspace: [] };
	const call = { config: { maxTokens: 2048 }, context: { contextWindow: 32768 } };
	const checked = new Set();
	let total = 0;
	const decisions = await reviewFacts(task, [...book.items, ...rows.slice(500)], call, async ({ text }) => {
		total++;
		assert.ok(estimatedTokens(text) < 32768 - 2048 - 128);
		assert.ok(Buffer.byteLength(text) <= 384 * 1024);
		assert.doesNotMatch(text, /owner-session-private|item-300|session_id|updated_at/u);
		const payload = JSON.parse(text);
		for (const row of payload.saved) checked.add(row.text);
		const target = payload.saved.find((row) => row.key === '甲方验收');
		if (target) assert.match(target.detail, /第二批/u);
		return JSON.stringify({ memories: [], relations: target ? [['conflict', 'n0', target.id]] : [] });
	});
	assert.ok(total > 2);
	assert.equal(checked.size, 3000);
	assert.deepEqual([...decisions[0].verdict.conflicts], ['item-300']);
	const after = book;
	const query = { query: '订单', path: 'MEMORY.md' };
	const result = await visibleSearch(after, query);
	const cursor = /continue with cursor ([^\]]+)/u.exec(result)[1];
	assert.equal(result.split('\n').length, 101);
	assert.match(await visibleSearch(after, { ...query, cursor }), /第 101 批/u);
	await assert.rejects(visibleSearch(after, { ...query, query: '变更', cursor }), /stale/u);
	assert.match(await visibleSearch(after, { query: '^仅适用.*第二批', regex: true }), /project\/item-300\.md/u);
	const projection = { ...after, items: [...after.items, ...rows.slice(500)] };
	const first = visibleView(projection, 'MEMORY.md');
	const next = /continue with cursor ([^\]]+)/u.exec(first)[1];
	assert.doesNotMatch(visibleView(projection, 'MEMORY.md', next), /第 1 批订单/u);
	const row = rows[499];
	row.detail = '尾部更新';
	await writeFile(join(loc.memoryDir, row.path), encodeRecord(row));
	const modified = await library(loc, config);
	assert.throws(() => visibleView(modified, 'MEMORY.md', next), /stale/u);
	await assert.rejects(visibleSearch(modified, { ...query, cursor }), /stale/u);
	const resultOfEdit = await mutate(loc, (root, current) => applyProposals(root, current, decisions, event(1)));
	assert.deepEqual(resultOfEdit.statuses, ['replaced']);
	const updated = await library(loc, config);
	assert.equal(updated.items[0].id, 'item-300');
	assert.equal(updated.items[0].text, proposed.text);
	assert.equal(updated.pending.length, 0);
	t.diagnostic('3,000 records checked across ' + total + ' batches. Index ' + Buffer.byteLength(after.index) + ' bytes.');
});

test('A4 corrupted metadata, duplicate IDs, invalid links, fenced examples and symlinks do not cross the allowlist', async (t) => {
	const loc = await setup(t);
	const rows = await fixture(loc, 5);
	rows[1].id = rows[0].id;
	rows[2].type = 'experience';
	for (const item of rows.slice(1, 3)) await writeFile(join(loc.memoryDir, item.path), encodeRecord(item));
	const sensitive = join(loc.projectDir, 'private.md');
	await writeFile(sensitive, 'UNRELATED_IDENTIFIER');
	await writeFile(join(loc.memoryDir, rows[3].path), '---\nid: "wrong"\n---\nUNRELATED_IDENTIFIER');
	await rm(join(loc.memoryDir, rows[4].path));
	if (process.platform === 'win32') await mkdir(join(loc.memoryDir, rows[4].path));
	else await symlink(sensitive, join(loc.memoryDir, rows[4].path));
	const book = await library(loc, config);
	assert.equal(book.items.length, 1);
	assert.deepEqual(new Set(book.issues), new Set(['duplicate-id', 'record-invalid']));
	assert.doesNotMatch(
		await visibleSearch(book, { query: '.*', regex: true }),
		/UNRELATED_IDENTIFIER|item-[2345]|owner-session-private/u
	);
	await assert.rejects(propose(loc, [note(6)], event(5)), /record-invalid/u);
	await assert.rejects(
		mutate(loc, (root, book) => rebuildLocked(root, book, config)),
		/protected/u
	);
	assert.equal(await readFile(sensitive, 'utf8'), 'UNRELATED_IDENTIFIER');
});

test('repair reconstructs only formal links, keeping order and owner changes without touching dates', async (t) => {
	const loc = await setup(t);
	await propose(loc, [note(1), note(2), note(3)], event(1));
	const book = await library(loc, config);
	const path = join(loc.memoryDir, 'MEMORY.md');
	await rm(path);
	assert.ok((await library(loc, config)).issues.includes('index-missing'));
	await mutate(loc, (root, book) => rebuildLocked(root, book, config));
	assert.equal(await readFile(path, 'utf8'), book.index);
	const first = book.items[0];
	const edit = encodeRecord({ ...first, text: '修改后的描述。' });
	await writeFile(join(loc.memoryDir, first.path), edit);
	const issue = await library(loc, config);
	assert.ok(issue.issues.includes('index-mismatch'));
	await mutate(loc, (root, book) => rebuildLocked(root, book, config));
	assert.match(await readFile(path, 'utf8'), /修改后的描述/u);
	assert.equal(await readFile(join(loc.memoryDir, first.path), 'utf8'), edit);
	assert.equal((await library(loc, config)).items[0].updated_at, first.updated_at);
});

const replacement = (row, day) => ({
	...note(1),
	type: row.type,
	key: row.key,
	target_id: row.id,
	text: row.text.replace('2026-12-25', '2026-12-' + day),
});
const sortedIds = (book) => book.pending.map((i) => i.target_id);

const removal = row => ({ ...row, target_id: row.id, op: 'delete', text: 'Delete this memory' });

test('A7 ten deletion slots across four categories deduplicate, evict and ignore stale files', async t => {
	const loc = await setup(t);
	const rows = await fixture(loc, 12, n => note(n, TYPES[n % 4]));
	const before = (await library(loc, config)).index;
	for (let i = 0; i < 10; i++) await propose(loc, [removal(rows[i])], event(i + 1));
	const old = await library(loc, config);
	assert.deepEqual((await propose(loc, [removal(rows[0])], event(11))).statuses, ['duplicate']);
	assert.deepEqual((await propose(loc, [replacement(rows[0], 30)], event(11))).statuses, ['ambiguous']);
	const refreshed = await library(loc, config);
	assert.equal(refreshed.state.pending_revision, old.state.pending_revision);
	assert.deepEqual(sortedIds(old), sortedIds(refreshed));
	await propose(loc, [removal(rows[10])], event(12));
	const page = await library(loc, config);
	assert.equal(page.pending.length, 10);
	assert.equal(new Set(sortedIds(page)).size, 10);
	assert.equal(sortedIds(page).includes(rows[0].id), false);
	assert.equal(page.state.closed[rows[0].id].reason, 'evicted');
	assert.equal(page.index, before);
	assert.equal(page.tempIndex.trim().split('\n').length, 10);
	const pendingRoot = join(loc.projectDir, 'TEMP_MEMORY');
	const files = (await Promise.all(TYPES.map(type => readdir(join(pendingRoot, type))))).flat();
	assert.equal(files.length, 10);
	await propose(loc, [removal(rows[11])], event(-1, 'late'));
	const current = await library(loc, config);
	assert.deepEqual(sortedIds(current), sortedIds(page));
	const first = decisionRows(loc.projectDir, current, [])[0];
	const staleFile = current.pending[0];
	await resolveCard(loc, 'reject', first.id);
	await propose(loc, [removal(rows[11])], event(-1, 'late'));
	await propose(loc, [removal(rows[10])], event(12));
	assert.equal((await library(loc, config)).pending.length, 9);
	await writeFile(join(pendingRoot, staleFile.path), staleFile.raw);
	await rm(join(pendingRoot, 'TEMP_MEMORY.md'));
	const recovered = await library(loc, config);
	assert.equal(recovered.pending.length, 9);
	assert.ok(!recovered.tempIndex.includes(staleFile.path));
	assert.ok(!sortedIds(recovered).includes(rows[0].id));
});

test('A7 nine prior decisions plus three simultaneous sources retain the same ten in any arrival order', async (t) => {
	for (const permutation of [
		[9, 10, 11],
		[11, 10, 9],
		[10, 9, 11],
	]) {
		const loc = await setup(t);
		const rows = await fixture(loc, 12);
		await propose(
			loc,
			rows.slice(0, 9).map(removal),
			event(1)
		);
		for (const k of permutation) await propose(loc, [removal(rows[k])], event(2, 's-' + (k + 10)));
		const book = await library(loc, config);
		assert.deepEqual(
			sortedIds(book),
			[12, 11, 10, 9, 8, 7, 6, 5, 4, 3].map((n) => 'item-' + n)
		);
		assert.equal(book.state.store_revision, 0);
	}
});

test('A7 a committed correction fences equal-time and earlier evidence, including replays', async t => {
	for (const [first, second] of [[30, 29], [29, 30]]) {
		const loc = await setup(t);
		const [row] = await fixture(loc, 1);
		await propose(loc, [replacement(row, first)], event(3, 'first'));
		for (const n of [2, 3])
			assert.deepEqual((await propose(loc, [replacement(row, second)], event(n, 'other'))).statuses, ['stale']);
		const book = await library(loc, config);
		assert.equal(book.items[0].text, replacement(row, first).text);
		assert.equal(book.state.closed[row.id].reason, 'replaced');
		assert.equal(book.pending.length, 0);
		await absentFile(join(loc.projectDir, 'TEMP_MEMORY', 'TEMP_MEMORY.md'));
		await propose(loc, [replacement(row, 31)], event(4));
		assert.equal((await library(loc, config)).items[0].text, replacement(row, 31).text);
	}
});

test('A7 same-batch incompatible corrections and delete/update pairs stay silent in either order', async t => {
	for (const reverse of [false, true])
		for (const deletion of [false, true]) {
			const loc = await setup(t);
			const [row] = await fixture(loc, 1);
			const pair = [replacement(row, 28), deletion ? removal(row) : replacement(row, 30)];
			const result = await propose(loc, reverse ? pair.reverse() : pair, event(2));
			assert.deepEqual(result.statuses, ['ambiguous', 'ambiguous']);
			const book = await library(loc, config);
			assert.equal(book.items[0].text, row.text);
			assert.equal(book.pending.length, 0);
			assert.equal(book.state.store_revision, 0);
		}
});

test('A7 the whole batch stays silent for multiple targets and a split suggestion', async (t) => {
	const loc = await setup(t);
	const rows = await fixture(loc, 2);
	const verdict = { conflicts: new Set(rows.map((r) => r.id)) };
	const many = await propose(loc, [{ ...replacement(rows[0], 28), target_id: undefined }], event(1), verdict);
	assert.deepEqual(many.statuses, ['ambiguous']);
	assert.deepEqual(many.changes, []);
	const tie = await propose(loc, [replacement(rows[1], 29), replacement(rows[1], 30)], event(2));
	assert.deepEqual(tie.statuses, ['ambiguous', 'ambiguous']);
	assert.deepEqual(tie.changes, []);
	const book = await library(loc, config);
	assert.deepEqual(
		book.items.map((i) => i.text),
		rows.map((r) => r.text)
	);
	assert.deepEqual(book.pending, []);
});

test('A7 an ambiguous suggestion cannot overwrite an existing proposal or broaden its scope', async (t) => {
	const loc = await setup(t);
	const rows = await fixture(loc, 2);
	await legacyDraft(loc, replacement(rows[0], 29), event(1));
	await legacyDraft(loc, replacement(rows[1], 29), event(2));
	const prior = await library(loc, config);
	const result = await propose(loc, [{ ...replacement(rows[0], 29), text: '第一批或将于月底交付。' }], event(3));
	assert.deepEqual(result.statuses, ['ambiguous']);
	const book = await library(loc, config);
	assert.deepEqual(sortedIds(book), sortedIds(prior));
	assert.equal(book.tempIndex, prior.tempIndex);
	assert.equal(book.index, prior.index);
	const a = { type: 'project', text: 'A 客户交付日为 12月29日' };
	const b = { ...a, text: 'A 客户交付日为 2026-12-29' };
	assert.ok(equivalent(a, b, '交付在 2026 年。2026-12-25'));
	assert.ok(!equivalent(a, b, '未确定年份'));
	assert.ok(!equivalent(a, b, '2026-12-25 或 2027-12-25'));
	for (const [a, b] of [
		['v1.2', 'v12'],
		['不喜欢紫色', '喜欢紫色'],
		['2.50', '250'],
		['周四仅限国内', '周四'],
	])
		assert.equal(equivalent({ text: a }, { text: b }), false);
});

test('replacement receipts prevent old evidence from superseding a newer correction', async (t) => {
	const loc = await setup(t);
	const [row] = await fixture(loc, 1);
	const replacement1 = replacement(row, 29);
	const first = await propose(loc, [replacement1], event(1));
	assert.deepEqual(first.statuses, ['replaced']);
	await propose(loc, [replacement(row, 30)], event(2));
	const done = await library(loc, config);
	assert.equal(done.state.closed[row.id].reason, 'replaced');
	assert.deepEqual((await propose(loc, [replacement1], event(1))).statuses, ['duplicate']);
	const after = await library(loc, config);
	assert.equal(after.state.store_revision, done.state.store_revision);
	assert.equal(after.state.pending_revision, done.state.pending_revision);
	assert.equal(after.pending.length, 0);
	assert.equal(after.items.length, 1);
	assert.equal(after.items[0].text, replacement(row, 30).text);
});

test('unsafe record headers, type changes, credentials and invalid timestamps are rejected on read', () => {
	const original = record(note(1), event(1));
	const content = encodeRecord(original);
	for (const changed of [
		content.replace('type: "project"', 'type: "character"'),
		content.replace('type: "project"', 'type: "experience"'),
		content.replace('type: "project"', 'type: "project"\ntype: "experience"'),
		content.replace(/^updated_at: .+$/mu, 'updated_at: "yesterday"'),
		content.replace(/^session_id:.+\n/mu, ''),
		content.replace('---\n', '---\nunknown: !!js something\n'),
		content.replace(/^id:.+$/mu, 'id: "../outside"'),
		content + '\napi_key=private',
	])
		assert.throws(() => decodeRecord(original.path, changed));
	const parsed = decodeRecord(original.path, content.replaceAll('\n', '\r\n'));
	assert.equal(parsed.id, original.id);
	assert.equal(parsed.text, original.text);
});

test('all memory documents share a fixed 64 KiB UTF-8 budget, independent of legacy options', async (t) => {
	const loc = await setup(t);
	const root = loc.projectDir;
	const full = '\uFEFF' + '范'.repeat(21843) + 'ab\r\n';
	assert.equal(Buffer.byteLength(full), 65536);
	for (const path of ['memory/MEMORY.md', 'memory/Character/a.md', 'memory/notes/book.md',
		'TEMP_MEMORY/TEMP_MEMORY.md', 'TEMP_MEMORY/project/a.md']) {
		await withProject(loc, null, () => commit(root, [change(path, null, full)]));
		await assert.rejects(withProject(loc, null, () => commit(root, [change(path, full, full + 'x')])),
			path === 'memory/MEMORY.md' ? /index-full/u : /source-limit/u);
		assert.equal(await readFile(join(root, path), 'utf8'), full);
	}
	await absentFile(join(root, '.memory-state/transactions/committed.json'));
});

test('a full index cannot grow during a save or rebuild, and a topic may reach exactly 64 KiB', async (t) => {
	const loc = await setup(t);
	const [row, orphan] = await fixture(loc, 2);
	const path = join(loc.memoryDir, row.path);
	const index = join(loc.memoryDir, 'MEMORY.md');
	const header = '\uFEFF# 测试\r\n' + link(row) + '\r\n';
	const full = header + ' '.repeat(65536 - Buffer.byteLength(header));
	await writeFile(index, full);
	const raw = encodeRecord({ ...row, detail: '详情' });
	const padded = raw + ' '.repeat(65536 - Buffer.byteLength(raw));
	await writeFile(path, padded);
	const before = await library(loc, { ...config, maxSourceBytes: 1 });
	assert.equal(before.items[0].detail, '详情');
	assert.equal(before.index, full);
	await assert.rejects(propose(loc, [note(4)], event(1)), /index-full/u);
	await assert.rejects(mutate(loc, (root, book) => rebuildLocked(root, book, config)), /index-full/u);
	assert.equal(await readFile(index, 'utf8'), full);
	assert.equal(await readFile(join(loc.memoryDir, orphan.path), 'utf8'), encodeRecord(orphan));
	await writeFile(path, padded + 'x');
	const over = await library(loc, { ...config, maxSourceBytes: 1e9 });
	assert.deepEqual(over.issues, ['source-limit']);
	assert.equal(over.items.length, 0);
	assert.equal(await readFile(path, 'utf8'), padded + 'x');
});

// Use an isolated Node process to die at the real publication boundaries.
// There are no failpoints, back doors or fake lock implementations in production.
const execute = promisify(execFile);
const actor = String.raw`
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { basename } from 'node:path';
const [phase,dir,base,handle] = process.argv.slice(1);
const replace=fs.rename, unlink=fs.unlink, link=fs.link, open=fs.open;
fs.open=async (path,...args)=>{
	const handle=await open(path,...args);
	if(phase==='fallback' && basename(path)==='item-1.md' && args[0]==='wx'){
		const close=handle.close.bind(handle);
		handle.close=async()=>{await close();process.exit(86);};
	}
	return handle;
};
fs.rename=async (from,to)=>{
	if(phase==='before' && basename(to)==='committed.json') process.exit(86);
	await replace(from,to);
	if(phase==='formal' && basename(to)==='item-1.md') process.exit(86);
};
fs.link=async (from,to)=>{
	if(phase==='fallback') throw Object.assign(new Error('hard link unavailable'),{code:'ENOTSUP'});
	await link(from,to);
	if(phase==='linked' && basename(to)==='item-1.md') process.exit(86);
};
fs.unlink=async path=>{
	if(phase==='retire' && basename(path)==='TEMP_MEMORY.md') process.exit(86);
	if(phase==='cleanup' && basename(path)==='committed.json') process.exit(86);
	return unlink(path);
};
syncBuiltinESMExports();
const {withProject}=await import(new URL('transactions.js',base));
const {readLocked}=await import(new URL('library.js',base));
const {decide}=await import(new URL('decisions.js',base));
await withProject({projectDir:dir},null,async root=>{
	const book=await readLocked(root,{maxSourceBytes:8192});
	await decide(root,book,[],{action:'accept',id:handle});
});
`;
async function interrupt(phase, loc) {
	const book = await library(loc, config);
	const [card] = decisionRows(loc.projectDir, book, []);
	await assert.rejects(
		execute(process.execPath, [
			'--input-type=module',
			'-e',
			actor,
			phase,
			loc.projectDir,
			new URL('../lib/', import.meta.url).href,
			card.id,
		]),
		(err) => {
			assert.equal(err.code, 86, err.stderr);
			return true;
		}
	);
}

for (const phase of ['before', 'formal', 'linked', 'fallback', 'retire', 'cleanup'])
	test('A9 recover from abrupt process exit at ' + phase + ' twice', async (t) => {
		const loc = await setup(t);
		const [row] = await fixture(loc, 1);
		const draft = replacement(row, 29);
		if (phase === 'linked' || phase === 'fallback') draft.type = 'reference';
		await legacyDraft(loc, draft, event(1));
		const prior = await library(loc, config);
		await interrupt(phase, loc);
		const first = await library(loc, config);
		const second = await library(loc, config);
		assert.deepEqual(first.issues, []);
		assert.equal(first.index, second.index);
		assert.equal(first.stateRaw, second.stateRaw);
		assert.equal(first.pendingRevision, second.pendingRevision);
		assert.equal(first.items.length, 1);
		assert.equal(first.pending.length, phase === 'before' ? 1 : 0);
		assert.equal(first.state.store_revision, phase === 'before' ? 0 : 1);
		assert.equal(first.state.pending_revision, phase === 'before' ? 1 : 2);
		assert.equal(first.items[0].text, phase === 'before' ? row.text : draft.text);
		assert.deepEqual(await readdir(join(loc.projectDir, '.memory-state', 'transactions')), []);
		if (phase !== 'before') {
			await absentFile(join(loc.projectDir, 'TEMP_MEMORY', prior.pending[0].path));
			await absentFile(join(loc.projectDir, 'TEMP_MEMORY', 'TEMP_MEMORY.md'));
			const [card] = decisionRows(loc.projectDir, prior, []);
			await assert.rejects(resolveCard(loc, 'accept', card.id), /stale/u);
		}
	});

test('A9 a third version blocks all recovery reads and keeps the owner’s files and intent intact', async (t) => {
	const loc = await setup(t);
	const [row] = await fixture(loc, 1);
	await legacyDraft(loc, replacement(row, 29), event(1));
	await interrupt('formal', loc);
	const target = file(loc.projectDir, row.path);
	await writeFile(target, 'external version');
	await assert.rejects(library(loc, config), /recovery/u);
	await assert.rejects(projectReminder(config, null, loc), /recovery/u);
	assert.equal(await readFile(target, 'utf8'), 'external version');
	assert.ok(await readFile(join(loc.projectDir, '.memory-state', 'transactions', 'committed.json'), 'utf8'));
});

test('the scan cap reports a cursor even when the only match occurs on a subsequent page', async () => {
	const rows = Array.from({ length: 66 }, (_, i) => ({
		path: 'project/' + i + '.md',
		type: 'project',
		text: 'batch ' + i,
		raw: '---\n---\n\n' + 'x\n'.repeat(1000) + 'line ' + i + '\n',
		detail: 'x\n'.repeat(1000) + 'line ' + i,
	}));
	const book = { items: rows, revision: 'stable' };
	const request = { query: 'line 65', path: 'project' };
	const first = await visibleSearch(book, request);
	assert.doesNotMatch(first, /line 65/u);
	const cursor = /continue with cursor ([^\]]+)/u.exec(first)[1];
	const end = await visibleSearch(book, { ...request, cursor });
	assert.match(end, /project\/65\.md:1004: line 65/u);
	assert.doesNotMatch(end, /continue/u);
});

test('reject forged journal destinations and stale writes before publication', async (t) => {
	const loc = await setup(t);
	const root = loc.projectDir;
	const marker = join(root, '.memory-state', 'transactions', 'committed.json');
	await assert.rejects(commit(root, [change('../outside.md', null, 'target')]), /invalid-path/u);
	await assert.rejects(commit(root, [change('memory/MEMORY.md', 'wrong', 'target')]), /stale/u);
	const ac = new AbortController();
	ac.abort();
	await assert.rejects(commit(root, [change('memory/MEMORY.md', null, 'target')], ac.signal), { name: 'AbortError' });
	await absentFile(marker);
	const changes = [{ path: 'memory/../../outside.md', beforeHash: hash(null), after: 'forged' }];
	await mkdir(join(root, '.memory-state', 'transactions'), { recursive: true });
	await writeFile(marker, JSON.stringify({ schema: 1, id: 'a'.repeat(36), changes, checksum: digest(changes) }));
	await assert.rejects(library(loc, config), /recovery/u);
	await absentFile(join(root, '..', 'outside.md'));
});

test('the candidate tree and private state reject directory aliases without writing through them', async (t) => {
	for (const path of ['TEMP_MEMORY', '.memory-state', 'memory/project']) {
		const loc = await setup(t);
		const [row] = await fixture(loc, 1);
		const external = join(loc.projectDir, 'outside');
		await mkdir(external);
		if (path === 'memory/project') await rm(join(loc.projectDir, path), { recursive: true });
		await symlink(external, join(loc.projectDir, path), process.platform === 'win32' ? 'junction' : 'dir');
		await assert.rejects(propose(loc, [replacement(row, 29)], event(1)));
		assert.deepEqual(await readdir(external), []);
	}
});

test('a damaged TEMP_MEMORY index is isolated from formal reminders and search', async (t) => {
	const loc = await setup(t);
	const [row] = await fixture(loc, 1);
	await legacyDraft(loc, replacement(row, 29), event(1));
	const index = join(loc.projectDir, 'TEMP_MEMORY', 'TEMP_MEMORY.md');
	const original = await readFile(index);
	const damaged = Buffer.from([0xc0, 0x80]);
	await writeFile(index, damaged);
	const book = await library(loc, config);
	assert.deepEqual(book.issues, ['queue-invalid']);
	assert.equal(book.pending.length, 1);
	assert.match((await projectReminder(config, null, loc)).text, /12-25/u);
	assert.doesNotMatch(await visibleSearch(book, { query: '12-29' }), /12-29/u);
	assert.match(await visibleSearch(book, { query: '12-25' }), /12-25/u);
	await assert.rejects(propose(loc, [replacement(row, 30)], event(2)), /record-invalid|queue-invalid/u);
	assert.deepEqual(await readFile(index), damaged);
	await writeFile(index, original);
	assert.deepEqual((await library(loc, config)).issues, []);
});

test('owner repair skips broken and oversized siblings without hiding healthy links or erasing the originals', async (t) => {
	const loc = await setup(t);
	const rows = await fixture(loc, 4);
	const broken = join(loc.memoryDir, rows[1].path);
	const unreadable = '---\nid: "oops\n---\nowner text';
	const large = join(loc.memoryDir, rows[2].path);
	const oversized = encodeRecord({ ...rows[2], detail: 'x'.repeat(65536) });
	await writeFile(broken, unreadable);
	await writeFile(large, oversized);
	const low = { ...config, maxSourceBytes: 1024 };
	const index = join(loc.memoryDir, 'MEMORY.md');
	await writeFile(index, '# Memory\n\n## auth token: test-literal\n' + rows.slice(0, 3).map(link).join('\n') + '\n');
	const before = await library(loc, low);
	assert.equal(before.items.length, 1);
	assert.deepEqual(new Set(before.issues), new Set(['record-invalid', 'source-limit']));
	assert.doesNotMatch((await projectReminder(low, null, loc)).text, /test-literal|oops/u);
	await mutate(loc, (root, book) => rebuildLocked(root, book, low), low);
	const repaired = await library(loc, low);
	assert.equal(repaired.state.skipped, 2);
	assert.deepEqual(
		repaired.items.map((i) => i.id),
		[rows[0].id, rows[3].id]
	);
	assert.equal(await readFile(broken, 'utf8'), unreadable);
	assert.equal(await readFile(large, 'utf8'), oversized);
	await propose(loc, [note(6)], event(1));
	assert.match(await readFile(index, 'utf8'), /^# Memory\n\n- \[第 6/u);
	await writeFile(broken, encodeRecord(rows[1]));
	await writeFile(large, encodeRecord(rows[2]));
	await mutate(loc, (root, book) => rebuildLocked(root, book, config));
	const restored = await library(loc, config);
	assert.equal(restored.state.skipped, 0);
	assert.equal(restored.items.length, 5);
	assert.throws(() => decodeRecord(rows[1].path, unreadable), /record-invalid/u);
});

test('a recheck of an edited baseline invalidates the old binary choice', async (t) => {
	const loc = await setup(t);
	const [row] = await fixture(loc, 1);
	await legacyDraft(loc, replacement(row, 29), event(1));
	await writeFile(join(loc.memoryDir, row.path), encodeRecord({ ...row, detail: 'changed baseline' }));
	const [old] = decisionRows(loc.projectDir, await library(loc, config), []);
	assert.equal(old.state, 'changed');
	await assert.rejects(resolveCard(loc, 'accept', old.id), /stale/u);
	await resolveCard(loc, 'recheck', old.id);
	const [fresh] = decisionRows(loc.projectDir, await library(loc, config), []);
	assert.equal(fresh.state, 'ready');
	await assert.rejects(resolveCard(loc, 'accept', old.id), /stale/u);
	await resolveCard(loc, 'accept', fresh.id);
	assert.match((await library(loc, config)).items[0].text, /12-29/u);
});

test('rechecking identical hand edits settles a single draft without rewriting its source or timestamp', async (t) => {
	const loc = await setup(t);
	const [row] = await fixture(loc, 1);
	const change = replacement(row, 29);
	await legacyDraft(loc, change, event(1));
	const updated = { ...row, text: change.text };
	const body = encodeRecord(updated);
	await writeFile(join(loc.memoryDir, row.path), body);
	await writeFile(join(loc.memoryDir, 'MEMORY.md'), link(updated) + '\n');
	const book = await library(loc, config);
	const [card] = decisionRows(loc.projectDir, book, []);
	assert.equal(card.state, 'changed');
	const answer = await resolveCard(loc, 'recheck', card.id);
	assert.deepEqual(answer.statuses, ['duplicate']);
	const next = await library(loc, config);
	assert.equal(next.items[0].raw, body);
	assert.equal(next.pending.length, 0);
	assert.equal(next.state.store_revision, book.state.store_revision);
});

test('protected annotations and missing originals cannot be bypassed by a stale recheck or recreate', async (t) => {
	const loc = await setup(t);
	const rows = await fixture(loc, 2);
	const draft = replacement(rows[0], 29);
	await legacyDraft(loc, draft, event(1));
	const [special] = decisionRows(loc.projectDir, await library(loc, config), []);
	const index = join(loc.memoryDir, 'MEMORY.md');
	await writeFile(index, link(rows[0]) + ' <!-- owner -->\n' + link(rows[1]) + '\n');
	assert.deepEqual((await library(loc, config)).pending, []);
	await assert.rejects(resolveCard(loc, 'recheck', special.id), /stale/u);
	assert.match(await readFile(index, 'utf8'), /owner/u);
	await writeFile(index, link(rows[0]) + '\n' + link(rows[1]) + '\n');
	await legacyDraft(loc, draft, event(2));
	await rm(join(loc.memoryDir, rows[0].path));
	const duplicate = { ...rows[1], text: draft.text };
	await writeFile(join(loc.memoryDir, duplicate.path), encodeRecord(duplicate));
	await writeFile(index, link(duplicate) + '\n');
	const [missing] = decisionRows(loc.projectDir, await library(loc, config), []);
	assert.equal(missing.state, 'missing');
	await assert.rejects(resolveCard(loc, 'recreate', missing.id), /target-conflict/u);
	assert.equal((await library(loc, config)).items.length, 1);
	await resolveCard(loc, 'reject', missing.id);
});

test('abort signals stop same-process and filesystem lock waiters without entering their operation', async (t) => {
	const loc = await setup(t);
	const entered = Promise.withResolvers(),
		finish = Promise.withResolvers();
	const first = withProject(loc, null, async () => {
		entered.resolve();
		await finish.promise;
	});
	await entered.promise;
	const same = withProject(loc, AbortSignal.timeout(20), () => assert.fail('cancelled waiter ran'));
	const fallback = setTimeout(() => finish.resolve(), 1200);
	try {
		await assert.rejects(same, { name: 'TimeoutError' });
	} finally {
		clearTimeout(fallback);
		finish.resolve();
		await first;
	}
	const lock = join(loc.projectDir, '.dsh-automemory.lock');
	await mkdir(lock);
	const start = Date.now();
	await assert.rejects(
		withProject(loc, AbortSignal.timeout(25), () => assert.fail('cancelled disk waiter ran')),
		(e) => ['TimeoutError', 'AbortError'].includes(e.name)
	);
	assert.ok(Date.now() - start < 1500);
});

test('invalid regular expressions and aborted worker calls report a controlled failure', async (t) => {
	const loc = await setup(t);
	await fixture(loc, 1);
	const book = await library(loc, config);
	await assert.rejects(visibleSearch(book, { query: '[bad', regex: true }), /invalid-query/u);
	const { searchRegex } = await import('../lib/search.js');
	const signal = AbortSignal.abort();
	await assert.rejects(visibleSearch(book, { query: 'abc', regex: true }, signal), { name: 'AbortError' });
	await assert.rejects(
		searchRegex(
			{
				get rows() {
					return assert.fail('worker cannot read rows after abort');
				},
			},
			signal
		),
		{ name: 'AbortError' }
	);
});

test('legacy helpers generate a real shared-topic pair that migrates into one readable note', async (t) => {
	const loc = await setup(t);
	const { createMemoryFile } = await import('../fixtures/v07/store.js');
	const { makeTopic } = await import('../fixtures/v07/topics.js');
	const { HEADER, bullet, AUTO_FILE } = await import('../fixtures/v07/auto-memory.js');
	const detail = '客户要求只允许第一批试点';
	const topic = makeTopic('验收', detail);
	await createMemoryFile(loc.memoryDir, topic.path, topic.content);
	const text = bullet('验收', '客户验收日期仍为 12 月 25 日。', topic.path);
	await createMemoryFile(loc.memoryDir, AUTO_FILE, HEADER + text);
	await createMemoryFile(loc.memoryDir, 'MEMORY.md', text);
	const preview = await library(loc, config);
	assert.equal(preview.migration.imported, 1);
	assert.equal(preview.migration.merged, 1);
	await upgradeProject(loc, {...config,dshHome:join(loc.projectDir,'..','..')});
	const migrated = await library(loc,config);
	assert.equal(migrated.migration.preview,false);
	assert.equal(migrated.migration.zip.fileCount,3);
	assert.equal(migrated.items[0].detail, detail);
	assert.equal(migrated.items[0].session_id, null);
	assert.equal(migrated.items[0].extracted_at, null);
	assert.equal(await readFile(file(loc.projectDir, topic.path), 'utf8'), topic.content);
	await absentFile(file(loc.projectDir, AUTO_FILE));
});

test('large internal snapshot and journal writes preserve a Unicode pair straddling the output chunk boundary', async (t) => {
	const loc = await setup(t);
	const large = 'x'.repeat(32767) + '📋' + '记'.repeat(50000) + '\n';
	await withProject(loc, null, (root) => commit(root, [change('.memory-state/migration/large.json', null, large)]));
	assert.equal(await readFile(join(loc.projectDir, '.memory-state/migration/large.json'), 'utf8'), large);
	const second = '📋'.repeat(200000) + '\n';
	await withProject(loc, null, (root) => commit(root, [change('.memory-state/migration/large.json', large, second)]));
	assert.equal(await readFile(join(loc.projectDir, '.memory-state/migration/large.json'), 'utf8'), second);
});
