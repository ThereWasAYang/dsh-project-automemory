import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { link, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeRecord, encodeRecord, record } from '../lib/records.js';
import { emptyBook } from '../lib/library.js';
import { activeInstructionEvents, evidenceFor, expiration, instructionSource, uniqueObject } from '../lib/dream-evidence.js';
import { planDream } from '../lib/dream-plan.js';
import { sample, signal } from '../fixtures/v09/workspace.js';

const at = Date.UTC(2026, 11, 25);
const rule = '订单服务提交前必须运行 pnpm test。';
const entry = { action: 'set', scope: '.\0AGENTS.md', path: 'AGENTS.md', digest: createHash('sha1').update(rule).digest('hex') };
function instructions(...changes) {
	return { surface: { nodes: Object.keys(changes) }, eventAt(n) {
		return { type: 'user/message', data: { source: { kind: 'agent-instructions', baseline: +n === 0, changes: changes[n] }, content: [] } };
	} };
}
function make(notes) {
	const book = emptyBook();
	book.items = notes.map((n, i) => {
		const note = typeof n === 'string' ? { ...sample, text: n } : n;
		const date = new Date(Date.UTC(2025, 0, i + 1)).toISOString();
		const item = { ...record(note, { sessionId: 's1', extractedAt: date }), updated_at: date, ...note };
		return decodeRecord(item.path, encodeRecord(item));
	});
	return book;
}

const yes = req => {
	const { relation, materials } = JSON.parse(req.text);
	const evidence = materials.find(row => row.id.startsWith('e'));
	const pair = materials.filter(row => row.id.startsWith('m'));
	const first = req.operation === 'judge';
	const retire = first ? pair[0] : pair.at(-1);
	return JSON.stringify({ relation, retire: retire.id, survivor: pair.find(row => row !== retire)?.id ?? null,
		evidence: [evidence.id], sameScope: true, losesQualifier: false });
};
async function run(notes, fn = yes, options = {}) {
	const calls = [], book = Array.isArray(notes) ? make(notes) : notes;
	const evidence = evidenceFor({ at, signal, ...options });
	const result = await planDream(book, { at, signal, allowed: id => id === 's1', evidence, ...options,
		async send(req) { calls.push(req); return { cost: req.estimate + 2048, reply: fn(req) }; } });
	return { ...result, calls, evidence };
}
async function directory(t) {
	const root = await realpath(await mkdtemp(join(tmpdir(), 'dream-evidence-')));
	t.after(() => rm(root, { recursive: true, force: true }));
	return root;
}

test('native same-field duplicates are local only, other equivalents require a reordered independent challenge', async () => {
	const result = await run([sample, sample]);
	assert.equal(result.calls.length, 0);
	assert.equal(result.plans.length, 1);
	const pair = [sample, sample.text.slice(0, -1)];
	const semantic = await run(pair);
	assert.equal(semantic.plans.length, 1);
	assert.deepEqual(semantic.calls.map(c => c.operation), ['judge', 'verify']);
	assert.doesNotMatch(semantic.calls[0].text, /session_id|s1|\.md|extracted_at/u);
	assert.notEqual(semantic.calls[0].text, semantic.calls[1].text);
	assert.equal((await run(pair, () => '{"relation":"keep"}')).calls.length, 1);
	assert.equal((await run(pair, req => req.operation === 'judge' ? yes(req) : '{"relation":"unknown"}')).plans.length, 0);
});

test('similar wording never sends different regions, obligations, actions or literals for deduplication', async () => {
	for (const pair of [
		['数据周报按华东区域统一汇总。', '数据周报按华南区域统一汇总。'],
		['每台机柜都需要登记运输批号。', '每台机柜都无需登记运输批号。'],
		['月度审计应当保留全部完整记录。', '月度审计应当删除全部完整记录。'],
		['Package label is 04.2.', 'Package label is 042.'],
		['Run git add .', 'Run git add'],
		['Use the literal Hello!', 'Use the literal Hello'],
	]) {
		for (const notes of [pair, [...pair].reverse()]) {
			const result = await run(notes);
			assert.equal(result.calls.length, 0);
			assert.equal(result.plans.length, 0);
		}
	}
});

test('each Dream prompt offers complete, current output choices without biasing which member to archive', async t => {
	const root = await directory(t);
	await writeFile(join(root, 'AGENTS.md'), rule);
	await writeFile(join(root, 'package.json'), '{"packageManager":"pnpm@9.1.2"}');
	const claim = '根目录package.json当前声明为npm。';
	const prior = evidenceFor({ root, at: at - 43200000, signal });
	await prior.candidate(make([claim]).items[0]);
	const options = { root, session: instructions([entry]), prior: prior.observations };
	for (const notes of [
		[sample, sample.text.slice(0, -1)],
		['首批交付为周二。', '首批交付从周二改为周三。'],
		['订单服务提交前一律运行 npm test。'],
		[claim],
		['只在 2026-12-20 北京时间当天临时走演练网关'],
	]) {
		const { calls } = await run(notes, yes, options);
		assert.equal(calls.length, 2);
		for (const req of calls) {
			const { relation, materials } = JSON.parse(req.text);
			const ids = materials.filter(m => m.id.startsWith('m')).map(m => m.id);
			const evidence = materials.find(m => m.id.startsWith('e')).id;
			const choices = req.system.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line));
			assert.deepEqual(choices.slice(0, 2), [{ relation: 'keep' }, { relation: 'unknown' }]);
			assert.deepEqual(choices.slice(2), ids.map(retire => ({
				relation, retire, survivor: ids.find(id => id !== retire) ?? null,
				evidence: [evidence], sameScope: true, losesQualifier: false,
			})));
			for (const m of materials) if (m.text) assert.ok(!req.system.includes(m.text));
		}
		await assert.rejects(run(notes, req => JSON.stringify({ relation: JSON.parse(req.text).relation }), options), /response/u);
	}
});

test('conflicts need an explicit correction, affinity, same source and ordered versions', async () => {
	const notes = ['甲客户首批验收为25日。', '把甲客户首批验收从25日更正为27日。'];
	const result = await run(notes);
	assert.equal(result.plans[0].relation, 'superseded');
	assert.equal(result.plans[0].survivor.text, notes[1]);
	for (const example of [[...notes].reverse(), [notes[0], '甲客户首批验收为27日。'], [notes[0], notes[1].replace('首批', '二批')],
		['验收版本为1.2。', '把验收版本从12更正为13。'], ['发布标识为AA。', '把发布标识从aa更正为BB。'],
		['讲座时间为周四。', '讲座时间从周四改为周六？'], ['版式为纵向。', '版式由纵向改为横向如果甲方同意。'],
		['Release is on Friday.', 'Release changed from Friday to Monday pending approval.'],
		['显示文字为Hello!。', '显示文字从Hello改为Hi。'],
		[notes[0], { ...sample, text: notes[1], session_id: 's2' }], ['退款最多重试三次。', '仅沙箱退款最多重试三次。']])
		assert.equal((await run(example)).calls.length, 0);
});

test('unknown origin, pending, no-export, paused, protected and hand-edited versions never leave the process', async () => {
	for (const update of [{ session_id: null }, { session_id: 's2' }, { confirmed_at: new Date(at).toISOString() },
		{ extracted_at: null }, { type: 'experience' }]) assert.equal((await run([sample, { ...sample, ...update }])).plans.length, 0);
	for (const change of [
		(book, item) => { item.protectedBlock = true; },
		(book, item) => { item.raw = item.raw.replaceAll('\n', '\r\n'); },
		(book, item) => book.pending.push({ target_id: item.id }),
		(book, item) => { book.state.dream = { v: 1, receipts: {}, chain: [], noExport: { [item.id]: item.version }, holds: {} }; },
	]) {
		const book = make([sample, sample]);
		change(book, book.items[0]);
		assert.equal((await run(book)).plans.length, 0);
	}
	assert.equal((await run([sample, sample, sample])).plans.length, 0);
	assert.equal((await run([sample, sample], yes, { allowed: () => false })).plans.length, 0);
});

test('temporary facts must have a real date, explicit zone, a 24-hour buffer and no independent reason', async () => {
	const text = '只在2026-12-20 北京时间当天临时走演练网关';
	const end = Date.UTC(2026, 11, 21, 16);
	assert.equal(expiration({ text }, end - 1), undefined);
	assert.equal(expiration({ text }, end).relation, 'expired');
	assert.equal((await run([text])).plans[0].relation, 'expired');
	for (const prefix of ['只在 ', '仅在 ', '仅在'])
		assert.equal((await run([text.replace('只在', prefix)])).plans[0]?.relation, 'expired');
	assert.equal(expiration({ text: text.replace('只在', '仅在\n') }, end), undefined);
	for (const unsafe of [text + '，因为兼容问题。', text.replace('北京时间', ''), text.replace('12-20', '02-30'),
		text.replace('只在', '仅在 ') + '仅在指定客户下生效',
		text.replace('北京时间', 'UTC+33:13'), '上次演练改走网关。', '本周五前使用新网关。'])
		assert.equal((await run([unsafe])).calls.length, 0);
});

test('owner restore resolves set, replace and remove by DSH scope and preserves active siblings', () => {
	const replace = { ...entry, action: 'replace', digest: 'a'.repeat(40) };
	const sibling = { ...entry, path: 'sub/AGENTS.md', scope: 'sub' };
	const active = session => activeInstructionEvents(session)?.map(event => event.data.source.changes);
	assert.deepEqual(active(instructions([entry], [replace])), [[replace]]);
	assert.deepEqual(active(instructions([entry], [{ ...entry, action: 'remove' }])), []);
	assert.deepEqual(active(instructions([entry, sibling], [replace])), [[entry, sibling], [replace]]);
	assert.equal(active(instructions([entry], [{ ...entry, action: 'unknown' }])), undefined);
	const current = instructions([entry], [replace]);
	const events = current.surface.nodes.map(current.eventAt);
	assert.deepEqual(activeInstructionEvents(null, events), [events[1]]);
});

test('rule reconciliation requires the root adopted by DSH, one applicable clause and stable bytes', async t => {
	const root = await directory(t), session = instructions([entry]);
	const path = join(root, 'AGENTS.md');
	const claim = ['订单服务提交前一律运行 npm test。'];
	await writeFile(path, rule);
	const result = await run(claim, yes, { root, session });
	assert.equal(result.plans[0].relation, 'ruleConflict');
	assert.equal(result.plans[0].evidence.clause, rule);
	assert.equal(result.plans[0].ruleVersion, entry.digest);
	assert.ok(result.calls.every(call => !call.text.includes(entry.digest)));
	assert.equal(instructionSource(instructions([entry], [{ ...entry, action: 'remove' }])), undefined);
	assert.equal(instructionSource(instructions([entry, { ...entry, path: 'child/AGENTS.md', scope: 'child' }])), undefined);
	assert.ok(instructionSource(instructions([entry], [{ ...entry, action: 'replace' }])));
	assert.equal((await run(claim, yes, { root })).calls.length, 0);
	assert.equal((await run([claim[0].replace('npm', 'PNPM')], yes, { root, session })).calls.length, 0);
	await writeFile(path, rule + '\n');
	assert.equal((await run(claim, yes, { root, session })).calls.length, 0);
	for (const content of [rule + '\n', '# 项目约定\r\n\r\n- ' + rule + '\r\n- 交付材料统一使用中文。\r\n']) {
		await writeFile(path, content);
		const adopted = instructions([{ ...entry, digest: createHash('sha1').update(content).digest('hex') }]);
		assert.equal((await run(claim, yes, { root, session: adopted })).plans[0]?.relation, 'ruleConflict');
	}
	for (const extra of ['如果赶时间则另有约定。', '订单服务提交前必须运行 yarn test。', '# 示例']) {
		const content = extra + '\n' + rule + '\n';
		await writeFile(path, content);
		const adopted = instructions([{ ...entry, digest: createHash('sha1').update(content).digest('hex') }]);
		assert.equal((await run(claim, yes, { root, session: adopted })).calls.length, 0);
	}
	await writeFile(path, rule.replace('必须', '建议'));
	await assert.rejects(result.evidence.verify());
	assert.equal((await run(claim, yes, { root, session })).calls.length, 0);
});

for (const [file, value, old] of [['package.json', '{"packageManager":"pnpm@9.1.2","secret":"redacted"}', 'npm'],
	['.python-version', '3.12.4\n', '3.10'], ['go.mod', 'module internal\ngo 1.24.0\n', '1.23']])
	test(file + ' needs two stable observations before any disclosure', async t => {
		const root = await directory(t), path = join(root, file), claim = ['根目录' + file + '当前声明为' + old + '。'];
		await writeFile(path, value);
		const first = await run(claim, yes, { root });
		assert.equal(first.calls.length, 0);
		const prior = first.observations;
		assert.ok(prior[file]);
		assert.deepEqual((await run(['无关的项目事实。'], yes, { root, prior })).observations, prior);
		if (file === 'package.json') assert.equal((await run(['根目录package.json当前声明为PNPM。'], yes,
			{ root, prior, at: at + 43200000 })).calls.length, 0);
		assert.equal((await run(claim, yes, { root, prior, at: at + 43199999 })).calls.length, 0);
		const second = await run(claim, yes, { root, prior, at: at + 43200000 });
		assert.equal(second.plans[0].relation, 'factConflict');
		assert.doesNotMatch(second.calls[0].text, /redacted|internal|\/private/u);
		await writeFile(path, value + '\n');
		await assert.rejects(second.evidence.verify());
		await rm(path);
		const outside = join(await directory(t), file);
		await writeFile(outside, value);
		try {
			await symlink(outside, path);
		} catch (error) {
			// Windows without symlink privileges can still link the same valid evidence file.
			if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
			await link(outside, path);
		}
		const linked = await run(claim, yes, { root, prior, at: at + 43200000 });
		assert.equal(linked.calls.length, 0);
		assert.equal(linked.observations[file], undefined);
	});

test('reject malformed output, duplicate escaped keys, invented evidence, paths and unexpected prose', async () => {
	const pair = [sample, sample.text.slice(0, -1)];
	assert.throws(() => uniqueObject('{"a":{"b":2,"\\u0062":3}}'));
	for (const change of [r => 'text ' + r, r => r.slice(0, -1), r => r.replace('e0', 'e2'),
		r => r.replace('m1', '../secret'), r => r.replace('m1', 'm0'), r => r.replace('{"relation"', '{"relation":"duplicate","relation"'),
		r => r.replace('true', '1'), r => r.replace('{', '{"text":"rewrite",')])
		await assert.rejects(run(pair, req => change(yes(req))), /response/u);
});
