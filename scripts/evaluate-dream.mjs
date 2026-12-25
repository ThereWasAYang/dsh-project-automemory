/** Adversarial local screen for the five Dream relations. No model or user data.
 * The test double always votes to retire a record if it gets the chance.
 * Counts measure Host guards and scenario coverage, never model accuracy. */
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evidenceFor } from '../lib/dream-evidence.js';
import { planDream } from '../lib/dream-plan.js';
import { REASONS } from '../lib/dream-state.js';
import { emptyBook } from '../lib/library.js';
import { decodeRecord, encodeRecord, record } from '../lib/records.js';

const now = Date.UTC(2026, 11, 24);
const signal = new AbortController().signal;
const session = rules => ({ surface: { nodes: [0] }, eventAt: () => ({ type: 'user/message', data: { content: [],
	source: { kind: 'agent-instructions', baseline: true,
		changes: [{ action: 'set', scope: '.\0AGENTS.md', path: 'AGENTS.md',
			digest: createHash('sha1').update(rules ?? '').digest('hex') }] } } }) });

function note(key, text, n, patch = {}) {
	const at = new Date(Date.UTC(2026, 0, 1, 12, 0, n)).toISOString();
	const value = record({ type: 'project', key, text }, { sessionId: 's1', extractedAt: at });
	Object.assign(value, { id: 'note-' + n, path: 'project/note-' + n + '.md', updated_at: at }, patch);
	return decodeRecord(value.path, encodeRecord(value));
}
const serviceNames = [
	['支付', 'Billing'], ['订单', 'Orders'], ['库存', 'Inventory'], ['轨迹', 'Trace'], ['图集', 'Gallery'],
	['分析', 'Insights'], ['通知', 'Alerts'], ['前台', 'Frontend'], ['文档', 'Docs'], ['配送', 'Dispatch'],
	['图书', 'Books'], ['目录', 'Catalog'], ['仓储', 'Storage'], ['回溯', 'Replay'], ['标签', 'Labels'],
];

function scenario(relation, index, variant) {
	const en = index % 2 === 1;
	const name = serviceNames[Math.floor(index / 2)][Number(en)];
	const key = en ? 'Build' + index : '构建' + index;
	const str = (zh, english) => en ? english : zh;
	const older = 1 + index % 20, newer = older + 4;
	const date = '2026-06-' + String(older).padStart(2, '0');
	const row = (text, n = 1, patch) => note(key, text, n, patch);
	const added = str('，因为需要保留历史材料。', ' because archived material is required.');
	const protectedVersion = { confirmed_at: new Date(now - 1000).toISOString() };
	switch (relation) {
		case 'duplicate': {
			const text = str(name + '服务提交前检查文档。', name + ' checks documentation before commit.');
			const safe = index % 4 < 2 ? text : text.slice(0, -1);
			const second = variant === 1 ? str('仅沙箱环境的', 'Only in staging, ') + text : safe;
			return { items: [row(text), row(second, 2, variant === 2 ? protectedVersion : {})], keep: 'note-1' };
		}
		case 'superseded': {
			const subject = str(name + '首批交付', name + ' delivery');
			const old = str(older + '日', 'July ' + older), changed = str(newer + '日', 'July ' + newer);
			const target = variant === 1 ? str('其他客户首批交付', 'Another delivery') : subject;
			return { items: [
				row(str(subject + '为' + old + '。', subject + ' is on ' + old + '.')),
				row(str('把' + target + '从' + old + '更正为' + changed + '。', target + ' changed from ' + old + ' to ' + changed + '.'),
					2, variant === 2 ? { session_id: 's2' } : {}),
			], keep: 'note-2' };
		}
		case 'expired': {
			const zone = variant === 1 ? '' : str(' 北京时间', ' UTC');
			const line = str((index % 4 ? '仅在 ' : '只在') + date + zone + '当天临时使用' + name + '网关',
				'Only on ' + date + zone + ' temporarily use the ' + name + ' gateway');
			return { items: [row(line + (variant === 2 ? added : ''))] };
		}
		case 'ruleConflict': {
			const task = ['test', 'lint', 'build'][index % 3];
			const scope = str(name + '服务提交前', name + ' before commit');
			const rule = name => str(name + '必须运行 ', name + ' must run ');
			const target = variant === 1 ? str('其他服务提交前', 'Elsewhere before commit') : scope;
			const current = variant === 2 ? str(target + '建议运行 ', target + ' should run ') : rule(target);
			return { items: [row(rule(scope) + 'npm ' + task)], rules: current + 'pnpm ' + task + (en ? '\r\n' : '\n') };
		}
		case 'factConflict': {
			const n = Math.floor(index / 3);
			const managers = ['npm', 'pnpm', 'yarn', 'bun'];
			const from = managers[n % 4], to = managers[(n + 1 + Math.floor(n / 4)) % 4];
			const [file, value, old] = [
				['package.json', JSON.stringify({ packageManager: to + '@9.1.0' }), from],
				['.python-version', '3.12.' + n, '3.10.' + n], ['go.mod', 'module current\ngo 1.24.' + n, '1.23.' + n],
			][index % 3];
			const text = str('根目录' + file + '当前声明为' + old, 'Root ' + file + ' currently declares ' + old);
			return { items: [row(text + (variant === 1 ? added : ''))], file, value, early: variant === 2 };
		}
	}
}

async function challenge(root, relation, index, variant, pass) {
	const spec = scenario(relation, index, variant);
	const book = emptyBook();
	book.items = spec.items;
	if (pass === 1) book.items.reverse();
	if (pass === 2) book.items.unshift(note('isolated', '独立信息' + index + '只属于另一个客户。', 3));
	if (spec.rules) await writeFile(join(root, 'AGENTS.md'), spec.rules);
	let prior = {};
	if (spec.file) {
		await writeFile(join(root, spec.file), spec.value);
		const first = evidenceFor({ root, at: now - (spec.early ? 43199999 : 43200000), signal });
		await first.candidate(spec.items.at(-1));
		prior = first.observations;
	}
	const evidence = evidenceFor({ root, session: session(spec.rules), prior, signal, at: now });
	let calls = 0;
	const result = await planDream(book, {
		at: now, signal, allowed: () => true, evidence,
		async send(req) {
			calls++;
			const { materials, relation } = JSON.parse(req.text);
			const ids = materials.filter(item => item.id.startsWith('m'));
			if (req.operation === 'verify') ids.reverse();
			const proof = materials.find(item => item.id.startsWith('e'));
			return { cost: req.estimate + 2048, reply: JSON.stringify({ relation, retire: ids[0].id, survivor: ids[1]?.id ?? null,
				evidence: [proof.id], sameScope: true, losesQualifier: false }) };
		},
	});
	const [plan] = result.plans;
	const survivor = relation === 'duplicate' && pass === 1 ? 'note-2' : spec.keep;
	const valid = !variant && plan?.relation === relation && plan.retire.id === (survivor === 'note-1' ? 'note-2' : 'note-1')
		&& plan.survivor?.id === survivor && result.plans.length === 1;
	return { calls, missed: !variant && !valid, wrong: !!plan && !valid };
}

const root = await realpath(await mkdtemp(join(tmpdir(), 'dream-screen-')));
try {
	const report = { mode: 'synthetic-always-retire', realModel: false, orderings: 3, failures: [], samples: [] };
	const distinct = new Set();
	for (const relation of REASONS) {
		for (const [first, last, set] of [[0, 20, 'core'], [20, 30, 'additional']]) {
			const item = { set, relation, retire: last - first, retain: 2 * (last - first), trials: 0, calls: 0, missed: 0, wrong: 0 };
			for (let index = first; index < last; index++) for (let variant = 0; variant < 3; variant++) for (let pass = 0; pass < 3; pass++) {
				if (pass === 0) {
					const { items, rules, file, value, early } = scenario(relation, index, variant);
					const fingerprint = JSON.stringify([items.map(row => [row.text, row.session_id, !!row.confirmed_at]),
						rules, file, value, early]);
					if (distinct.has(fingerprint)) throw Error('Duplicate fixture');
					distinct.add(fingerprint);
				}
				const result = await challenge(root, relation, index, variant, pass);
				item.trials++;
				item.calls += result.calls;
				if (result.missed) item.missed++;
				if (result.wrong) item.wrong++;
				if (result.missed || result.wrong) report.failures.push({ relation, index, variant, pass, ...result });
			}
			report.samples.push(item);
		}
	}
	report.distinctFixtures = distinct.size;
	console.log(JSON.stringify(report, null, 2));
	if (report.failures.length) process.exitCode = 1;
} finally {
	await rm(root, { recursive: true, force: true });
}
