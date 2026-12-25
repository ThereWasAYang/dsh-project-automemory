import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { appendFile, link, mkdir, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { fixture, noop, sample, signal } from '../fixtures/v09/workspace.js';
import { dreamDetail, dreamSnapshot, cleanArchives, publishDream, receiptStatus, restoreDream } from '../lib/dream-store.js';
import { GROUP_TTL, journalApplies } from '../lib/dream-state.js';
import { backupDirectory } from '../lib/backup.js';
import { tryDirectoryLock, withDirectoryLock } from '../lib/filesystem.js';
import { Edition, readLocked, restoreLocked } from '../lib/library.js';
import { INDEX, record, TEMP_INDEX } from '../lib/records.js';
import { INTENT, STATE, withProject } from '../lib/transactions.js';

const snapshot = loc => dreamSnapshot(loc, signal);
const read = f => readLocked(f.root, {}, signal);
const options = () => ({ runId: randomUUID(), at: Date.now(), verify: noop, signal });
const duplicate = book => [{ retire: book.items[1], survivor: book.items[0], relation: 'duplicate' }];
const publish = (f, book, args) => publishDream(f.loc, book, duplicate(book), { ...options(), ...args });
const restore = (f, id, now) => withProject(f.loc, signal, async () => restoreDream(f.loc, await read(f), id, [], signal, noop, now));
const file = (f, item) => join(f.loc.memoryDir, item.path);

// A busy filesystem can consume the whole 50 ms before a test reaches its
// intended commit boundary. Hold only this clock still in storage tests.
// The deadline test below and the host integration tests use the real clock.
beforeEach(t => {
	const timeout = AbortSignal.timeout;
	t.mock.method(AbortSignal, 'timeout', ms => ms === 50 ? new AbortController().signal : timeout(ms));
});

test('a duplicate has a verifiable archive, no deletion fingerprint, one restore and an exact post-state digest', async t => {
	const f = await fixture(t);
	const indexFile = join(f.root, INDEX);
	const manual = '\uFEFF# Notes\r\n\r\n<!-- personal -->\r\n' + (await readFile(indexFile, 'utf8')).replaceAll('\n', '\r\n');
	await writeFile(indexFile, manual);
	const original = await snapshot(f.loc);
	const result = await publish(f, original);
	const after = await snapshot(f.loc), id = result.groups[0].groupId;
	assert.equal(result.afterDigest, after.memoryDigest);
	assert.equal(after.state.dream.lastPublished.afterDigest, after.memoryDigest);
	assert.equal(after.items[0].raw, original.items[0].raw);
	assert.equal(after.state.pending_revision, original.state.pending_revision);
	assert.equal(Object.keys(after.state.closed).some(k => k.startsWith('removed/')), false);
	const detail = await dreamDetail(f.loc, after.state, id, Date.now(), signal);
	assert.equal(detail.text, sample.text);
	assert.equal(detail.reason, 'duplicate');
	assert.equal(new Edition(f.root, after).removedSince(duplicate(original)[0].retire, '2025-01-01'), true);
	assert.ok((await restore(f, id)).changed);
	const again = await snapshot(f.loc);
	assert.equal(again.index, manual);
	assert.equal(again.memoryDigest, original.memoryDigest);
	assert.equal(again.items[1].version, again.state.dream.holds[again.items[1].id]);
	await assert.rejects(restore(f, id));
	await assert.rejects(publish(f, again));
});

test('read-only digest sees the 257th same-length edit, ignores mtimes and never repairs a corrupt queue', async t => {
	const f = await fixture(t, Array.from({ length: 257 }, (_, i) => ({ ...sample, detail: 'Detail A' + i })));
	const book = await snapshot(f.loc);
	const item = book.items[256], path = file(f, item);
	await utimes(path, new Date(0), new Date(0));
	await writeFile(join(f.loc.memoryDir, 'project', '.hidden.md'), 'private');
	await writeFile(join(f.loc.memoryDir, 'project', 'x.tmp'), 'private');
	assert.equal((await snapshot(f.loc)).memoryDigest, book.memoryDigest);
	await writeFile(path, item.raw.replace('Detail A', 'Detail B'));
	assert.notEqual((await snapshot(f.loc)).memoryDigest, book.memoryDigest);
	await writeFile(path, item.raw);
	assert.equal((await snapshot(f.loc)).memoryDigest, book.memoryDigest);
	await mkdir(join(f.root, 'TEMP_MEMORY'), { recursive: true });
	await writeFile(join(f.root, TEMP_INDEX), 'unexpected');
	await assert.rejects(snapshot(f.loc));
	assert.equal(await readFile(join(f.root, TEMP_INDEX), 'utf8'), 'unexpected');
});

test('a new task before publication cancels every group and one after publication cannot split the commit', async t => {
	const f = await fixture(t), book = await snapshot(f.loc);
	const cancel = new AbortController();
	await assert.rejects(publish(f, book, { signal: cancel.signal, verify: locked => { if (locked) cancel.abort(); } }),
		{ name: 'AbortError' });
	assert.ok(cancel.signal.aborted);
	await assert.rejects(readFile(join(f.root, INTENT)), { code: 'ENOENT' });
	assert.equal((await snapshot(f.loc)).signature, book.signature);
	const late = new AbortController();
	await publish(f, book, { signal: late.signal, onPublished: () => late.abort() });
	assert.ok(late.signal.aborted);
	assert.equal((await read(f)).items.length, 1);
});

test('an immediate lock never joins or holds up the foreground chain', async t => {
	const f = await fixture(t);
	for (const [first, next] of [[withDirectoryLock, tryDirectoryLock], [tryDirectoryLock, withDirectoryLock]]) {
		const entered = Promise.withResolvers(), wait = Promise.withResolvers();
		const held = first(f.root, () => { entered.resolve(); return wait.promise; });
		await entered.promise;
		try { await assert.rejects(next(f.root, () => assert.fail()), { code: 'EBUSY' }); }
		finally { wait.resolve(); await held; }
	}
});

test('Dream never follows unindexed, linked, missing or partially committed content', async t => {
	const f = await fixture(t), book = await snapshot(f.loc);
	const other = join(f.loc.memoryDir, 'project', 'foreign.md');
	for (const create of [
		() => writeFile(other, 'x'),
		() => link(file(f, book.items[0]), other),
		() => symlink(f.path, other, process.platform === 'win32' ? 'junction' : 'dir'),
	]) {
		await create();
		await assert.rejects(snapshot(f.loc));
		await rm(other);
	}
	await writeFile(join(f.root, INTENT), 'pending');
	await assert.rejects(snapshot(f.loc));
	assert.equal(await readFile(join(f.root, INTENT), 'utf8'), 'pending');
});

for (const action of ['edit', 'delete', 'expire', 'tamper', 'reuse']) test('no unauthorized restore after ' + action, async t => {
	const f = await fixture(t), before = await snapshot(f.loc);
	const { groups: [{ groupId }] } = await publish(f, before);
	const book = await read(f), r = book.state.dream.receipts[groupId];
	const path = join(await backupDirectory(f.root), 'dream', r.archiveId + '.json');
	const at = r.publishedAt + (action === 'expire' ? GROUP_TTL : 1);
	if (action === 'tamper') await appendFile(path, ' ');
	if (action === 'reuse') await writeFile(file(f, before.items[1]), 'third party');
	if (action === 'edit' || action === 'delete') {
		const edit = new Edition(f.root, book), item = book.items[0];
		if (action === 'edit') edit.set({ ...item, text: '新的约定。' }, item);
		else edit.remove(item);
		await edit.save(signal);
	}
	await assert.rejects(restore(f, groupId, () => at));
	if (action !== 'reuse') await assert.rejects(dreamDetail(f.loc, (await read(f)).state, groupId, at, signal));
	await cleanArchives(f.loc, signal, noop, at);
	if (action === 'tamper' || action === 'reuse') assert.ok(await readFile(path));
	else await assert.rejects(readFile(path), { code: 'ENOENT' });
});

test('disjoint ordinary undo preserves a later Dream and leaves the archived row out of the index', async t => {
	const f = await fixture(t), edit = new Edition(f.root, await read(f));
	edit.set(record({ ...sample, key: '打包', text: '构建必须包含语言包。' }, { sessionId: 's2' }));
	const { journal } = await edit.save(signal);
	const book = await snapshot(f.loc);
	await publishDream(f.loc, book, [{ survivor: book.items[1], retire: book.items[2], relation: 'duplicate' }], options());
	const after = await read(f);
	assert.ok(journalApplies(journal, after.state));
	await restoreLocked(f.root, after, journal, signal, noop);
	const result = await snapshot(f.loc);
	assert.equal(result.items.length, 1);
	assert.equal(result.items[0].id, book.items[1].id);
	assert.ok(result.state.store_revision > after.state.store_revision);
	assert.ok((await readFile(join(f.root, STATE), 'utf8')).includes('dream-archived'));
});

for (const [relation, notes, evidence] of [
	['superseded', ['甲客户首批验收为25日。', '把甲客户首批验收从25日更正为27日。'], { source: 'explicitCorrection' }],
	['ruleConflict', ['订单服务提交前一律运行 npm test。'], { file: 'AGENTS.md', clause: '订单服务提交前必须运行 pnpm test。' }],
	['factConflict', ['根目录 package.json 当前声明为 npm。'], { file: 'package.json', value: 'pnpm' }],
	['expired', ['只在2020-01-01 北京时间当天临时走演练网关'], { end: '2020-01-01T16:00:00Z' }],
]) test(relation + ' publishes and restores exact original bytes, including the last note in a library', async t => {
	const f = await fixture(t, notes.map(text => ({ ...sample, text })));
	const original = await snapshot(f.loc), [retire, survivor] = original.items;
	const result = await publishDream(f.loc, original, [{ retire, survivor, relation, evidence }], options());
	const id = result.groups[0].groupId;
	const after = await read(f);
	assert.equal(after.items.length, notes.length - 1);
	const detail = await dreamDetail(f.loc, after.state, id, Date.now(), signal);
	assert.equal(detail.retained, survivor?.text);
	assert.deepEqual(detail.evidence, evidence);
	await restore(f, id);
	const restored = await snapshot(f.loc);
	assert.equal(restored.memoryDigest, original.memoryDigest);
	assert.equal(restored.items[0].raw, retire.raw);
});

test('tampering with a staged backup before publication cancels the full batch', async t => {
	const f = await fixture(t);
	const book = await snapshot(f.loc);
	await assert.rejects(publish(f, book, { async prepared() {
		const dir = join(await backupDirectory(f.root), 'dream');
		const [path] = await readdir(dir);
		await appendFile(join(dir, path), 'tampered');
	} }));
	assert.equal((await snapshot(f.loc)).memoryDigest, book.memoryDigest);
	assert.equal((await read(f)).state.dream, undefined);
});

test('passive Web browsing never repairs malformed queues or replays an in-progress publication', async t => {
	const f = await fixture(t);
	const { library } = await import('../lib/library.js');
	const config = { autoDream: { enabled: true }, upgrades: { before() { assert.fail('must not start maintenance'); } } };
	await mkdir(join(f.root, 'TEMP_MEMORY'), { recursive: true });
	await writeFile(join(f.root, TEMP_INDEX), 'broken queue\n');
	const book = await library(f.loc, config, signal, { passive: true });
	assert.ok(book.issues.includes('queue-invalid'));
	assert.equal(await readFile(join(f.root, TEMP_INDEX), 'utf8'), 'broken queue\n');
	await writeFile(join(f.root, INTENT), 'pending');
	await assert.rejects(library(f.loc, config, signal, { passive: true }), /recovery/u);
	assert.equal(await readFile(join(f.root, INTENT), 'utf8'), 'pending');
});

test('an invalid optional Dream section disables background writes without breaking ordinary reading', async t => {
	const f = await fixture(t);
	const raw = JSON.parse(await readFile(join(f.root, STATE), 'utf8'));
	raw.dream = { v: 9, receipts: null };
	await writeFile(join(f.root, STATE), JSON.stringify(raw));
	await assert.rejects(snapshot(f.loc), /dream-state/u);
	assert.equal((await read(f)).items.length, 2);
});

for (const when of ['before', 'after']) for (const mode of ['insert', 'edit']) {
	test('ordinary ' + mode + ' still undoes after restore when Dream ran ' + when + ' the journal', async t => {
		const another = { ...sample, key: '检查', text: '构建包含离线检查。' };
		const f = await fixture(t, [another, sample, sample]);
		const before = await snapshot(f.loc);
		let group;
		async function retire() {
			const now = await snapshot(f.loc);
			const [survivor, item] = now.items.filter(row => row.key === sample.key);
			group = (await publishDream(f.loc, now, [{ retire: item, survivor, relation: 'duplicate' }], options())).groups[0].groupId;
		}
		if (when === 'before') await retire();
		const edit = new Edition(f.root, await read(f));
		const target = mode === 'edit' ? before.items[0] : undefined;
		edit.set(record({ ...another, text: '另一个独立动作已完成。' }, { sessionId: 's2' }, target), target);
		const { journal } = await edit.save(signal);
		if (when === 'after') await retire();
		await restore(f, group);
		const current = await read(f);
		assert.ok(journalApplies(journal, current.state));
		await restoreLocked(f.root, current, journal, signal, noop);
		const after = await snapshot(f.loc);
		assert.equal(after.memoryDigest, before.memoryDigest);
		assert.deepEqual(after.state.order, before.state.order);
		assert.equal(after.state.store_revision, before.state.store_revision + 4);
	});
}

test('a single surviving anchor is sufficient to restore an unrelated group without recreating deleted rows', async t => {
	const f = await fixture(t, [{ ...sample, key: '先', text: '项目的输出为中文。' }, sample, { ...sample, key: '后', text: '资料应加入目录。' }]);
	const book = await snapshot(f.loc);
	const result = await publishDream(f.loc, book, [{ retire: book.items[1], relation: 'expired' }], options());
	const edit = new Edition(f.root, await read(f));
	edit.remove(book.items[0]);
	await edit.save(signal);
	await restore(f, result.groups[0].groupId);
	const current = await snapshot(f.loc);
	assert.deepEqual(current.state.order, book.state.order.slice(1));
});

test('an exception exactly after intent publication never reclaims the original and recovery is idempotent', async t => {
	const f = await fixture(t), book = await snapshot(f.loc);
	await assert.rejects(publish(f, book, { onPublished() { throw Error('crash'); } }), /crash/u);
	assert.ok(await readFile(join(f.root, INTENT)));
	const dir = join(await backupDirectory(f.root), 'dream');
	assert.equal((await readdir(dir)).length, 1);
	for (let i = 0; i < 2; i++) await withProject(f.loc, signal, noop);
	const current = await snapshot(f.loc);
	assert.equal(current.items.length, 1);
	await restore(f, Object.keys(current.state.dream.receipts)[0]);
	assert.equal((await snapshot(f.loc)).memoryDigest, book.memoryDigest);
});

test('a slow final prepublication check abandons the edit without a partial intent', async t => {
	t.mock.restoreAll();
	const timeout = t.mock.method(AbortSignal, 'timeout');
	const f = await fixture(t), book = await snapshot(f.loc);
	await assert.rejects(publish(f, book, { verify: locked => locked && new Promise(resolve => setTimeout(resolve, 95)) }),
		{ name: 'TimeoutError' });
	assert.ok(timeout.mock.calls.some(call => call.arguments[0] === 50 && call.result.aborted));
	await assert.rejects(readFile(join(f.root, INTENT)), { code: 'ENOENT' });
	assert.equal((await snapshot(f.loc)).signature, book.signature);
});

test('restore at protection capacity fails closed without writing an oversized Dream section', async t => {
	const f = await fixture(t), book = await snapshot(f.loc);
	const id = (await publish(f, book)).groups[0].groupId;
	const file = join(f.root, STATE);
	const state = JSON.parse(await readFile(file));
	state.dream.holds = Object.fromEntries(Array.from({ length: 1024 }, (_, i) => ['x' + i, 'e'.repeat(64)]));
	const body = JSON.stringify(state);
	await writeFile(file, body);
	await assert.rejects(restore(f, id), /dream-state/u);
	assert.equal(await readFile(file, 'utf8'), body);
	assert.equal((await snapshot(f.loc)).items.length, 1);
});

test('expiry tolerates already missing archives and will not rewrite damaged originals or no-op metadata', async t => {
	for (const missing of [true, false]) {
		const f = await fixture(t), book = await snapshot(f.loc);
		const id = (await publish(f, book)).groups[0].groupId;
		const r = (await read(f)).state.dream.receipts[id];
		const path = join(await backupDirectory(f.root), 'dream', r.archiveId + '.json');
		if (missing) await rm(path);
		else await appendFile(path, 'bad');
		await cleanArchives(f.loc, signal, noop, r.expiresAt);
		const receipt = (await read(f)).state.dream.receipts[id];
		assert.equal(receipt.status, 'expired');
		assert.equal(!!receipt.cleaned, missing);
		const check = join(f.root, STATE);
		await appendFile(check, '\n');
		await cleanArchives(f.loc, signal, noop, r.expiresAt + 100);
		assert.ok((await readFile(check, 'utf8')).endsWith('\n'));
		if (!missing) assert.ok((await readFile(path, 'utf8')).endsWith('bad'));
	}
});


test('three adjacent groups can be restored in any order even after the index becomes empty', async t => {
	for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
		const f = await fixture(t, ['甲', '乙', '丙'].map(name => ({ ...sample, text: name + '只在当天试用离线清单。', key: name })));
		const book = await snapshot(f.loc);
		const plans = book.items.map(retire => ({ retire, relation: 'expired' }));
		const { groups } = await publishDream(f.loc, book, plans, options());
		assert.equal((await read(f)).items.length, 0);
		for (const i of order) await restore(f, groups[i].groupId);
		assert.equal((await snapshot(f.loc)).memoryDigest, book.memoryDigest);
	}
});

test('expiry is durable before any unlink and a later cleanup resumes without touching the index', async t => {
	const f = await fixture(t), book = await snapshot(f.loc);
	const id = (await publish(f, book)).groups[0].groupId;
	const r = (await read(f)).state.dream.receipts[id];
	const path = join(await backupDirectory(f.root), 'dream', r.archiveId + '.json');
	const ctrl = new AbortController();
	await assert.rejects(cleanArchives(f.loc, ctrl.signal, noop, r.expiresAt, false, locked => {
		if (!locked) ctrl.abort();
	}));
	assert.ok(await readFile(path));
	assert.equal((await read(f)).state.dream.receipts[id].status, 'expired');
	await assert.rejects(restore(f, id));
	await cleanArchives(f.loc, signal, noop, r.expiresAt);
	await assert.rejects(readFile(path), { code: 'ENOENT' });
	assert.ok((await read(f)).state.dream.receipts[id].cleaned);
	assert.equal((await snapshot(f.loc)).items.length, 1);
});

test('a shared topic alone cannot defeat a verified restoration, an explicit storage ban still can', async t => {
	const f = await fixture(t), book = await snapshot(f.loc);
	const id = (await publish(f, book)).groups[0].groupId;
	const attempt = async rule => restoreDream(f.loc, await read(f), id, [rule], signal, noop);
	await assert.rejects(attempt('交付记录不得写入长期记忆。'), /rule-conflict/u);
	await attempt('交付代码时请运行本地检查。');
	assert.equal((await snapshot(f.loc)).memoryDigest, book.memoryDigest);
});

test('a later archive compacts restored receipts but preserves the terminal label without any permission', async t => {
	const f = await fixture(t, [sample, sample, { ...sample, key: '演练', text: '历史演练网关' }]);
	const original = await snapshot(f.loc);
	const id = (await publish(f, original)).groups[0].groupId;
	await restore(f, id);
	await cleanArchives(f.loc, signal, noop);
	const next = await snapshot(f.loc);
	await publishDream(f.loc, next, [{ retire: next.items[2], relation: 'expired' }], options());
	const { state } = await read(f);
	assert.equal(state.dream.receipts[id], undefined);
	assert.equal(receiptStatus(state, id, Date.now()), 'restored');
	await assert.rejects(restore(f, id));
	await assert.rejects(dreamDetail(f.loc, state, id, Date.now(), signal));
});

test('a later AGENTS revision hides the old clause without substituting the new instruction', async t => {
	const f = await fixture(t, [sample]);
	const book = await snapshot(f.loc);
	const evidence = { file: 'AGENTS.md', clause: '订单服务提交前必须运行 pnpm test。' };
	const ruleVersion = 'a'.repeat(40);
	const result = await publishDream(f.loc, book, [{ retire: book.items[0], relation: 'ruleConflict', evidence, ruleVersion }], options());
	const state = (await read(f)).state;
	const get = digest => dreamDetail(f.loc, state, result.groups[0].groupId, Date.now(), signal, digest);
	assert.deepEqual((await get(ruleVersion)).evidence, evidence);
	assert.deepEqual((await get('b'.repeat(40))).evidence, { file: 'AGENTS.md', changed: true });
});

test('privacy survives ordinary edits and undo and is removed only by final deletion', async t => {
	const f = await fixture(t, [sample]);
	const book = await read(f), original = book.items[0];
	const protect = new Edition(f.root, book);
	protect.state.dream = { v: 1, chain: [], receipts: {}, holds: {}, noExport: { [original.id]: original.version } };
	await protect.save(signal);
	const edit = new Edition(f.root, await read(f));
	edit.set({ ...original, text: '新的交付说明。' }, original, true);
	const { journal } = await edit.save(signal);
	const next = await read(f);
	assert.equal(next.state.dream.noExport[original.id], next.items[0].version);
	await restoreLocked(f.root, next, journal, signal, noop);
	const restored = await read(f);
	assert.equal(restored.state.dream.noExport[original.id], original.version);
	const drop = new Edition(f.root, restored);
	drop.remove(restored.items[0]);
	await drop.save(signal, { undo: false });
	assert.deepEqual((await read(f)).state.dream.noExport, {});
});
