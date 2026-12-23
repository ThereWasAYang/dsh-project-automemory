import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs, { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, unlink, utimes, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { library } from '../lib/library.js';
import { MAX_UNDO_BYTES, createActivity } from '../lib/activity.js';
import { AUTO_FILE, HEADER, bullet } from '../fixtures/v07/auto-memory.js';
import { publishText, withDirectoryLock } from '../lib/filesystem.js';
import { change, commit, INTENT } from '../lib/transactions.js';
import { writeChanges } from '../fixtures/v07/memory-write.js';
import { encodeProjectSlug, matchesMemoryFile, resolveProjectLocation, sha1Hex } from '../lib/paths.js';
import { searchMemory } from '../fixtures/v07/search.js';
import * as store from '../fixtures/v07/store.js';
import { makeTopic, publishTopics } from '../fixtures/v07/topics.js';

async function temp(context) {
	const dir = await mkdtemp(join(tmpdir(), 'dsh-regression-'));
	context.after(() => rm(dir, { recursive: true, force: true }));
	return dir;
}

const dirLink = (source, path) => symlink(source, path, process.platform === 'win32' ? 'junction' : 'dir');

test('undo history belongs to the originating session and respects per-project and total cache limits', () => {
	const notices = new WeakMap();
	const activity = createActivity(notices, new Set());
	const projects = Array.from({ length: 40 }, (_, i) => ({ projectRoot: 'repo' + i, session: { id: 'session' + i } }));
	function write(task, bytes) {
		activity.begin(task.session, task);
		activity.record(task, { changes: ['added'], keys: ['build'], journal: { id: 'edit', bytes } });
	}
	const available = ({ session, projectRoot }) => Boolean(activity.latest(session, projectRoot));
	for (const task of projects) write(task, 100);
	assert.deepEqual(projects.filter(available), projects.slice(-32));
	for (const task of projects.slice(0, 5)) write(task, MAX_UNDO_BYTES);
	assert.deepEqual(projects.filter(available), projects.slice(1, 5));
	const last = projects[4];
	const other = { session: { id: 'other' }, projectRoot: last.projectRoot };
	activity.begin(other.session, other);
	assert.equal(available(other), false);
	write(other, MAX_UNDO_BYTES + 1);
	assert.equal(available(last), false, 'a non-undoable edit still invalidates its predecessor');
	assert.equal(available(other), false);
	assert.equal(notices.get(other.session).updates.length, 1, 'updates are independent of the cache cap');
	write(last, 10);
	activity.begin(last.session, { projectRoot: 'different' });
	activity.begin(last.session, last);
	assert.equal(available(last), false, 'changing projects starts a new scope');
});

async function withFilesystemMocks(context, replacements, run) {
	const mocks = Object.entries(replacements).map(([key, fn]) => context.mock.method(fs, key, fn));
	syncBuiltinESMExports();
	try {
		await run();
	} finally {
		for (const mock of mocks) mock.mock.restore();
		syncBuiltinESMExports();
	}
}

test('a bounded topic listing checks links outside the first 512 entries without opening any topic body', async context => {
	const memoryDir = await temp(context);
	const topic = makeTopic('release', 'verify logs');
	const file = join(memoryDir, AUTO_FILE);
	const summary = (HEADER + bullet('release', 'Keep staging.', topic.path)).replaceAll('\n', '\r\n');
	await mkdir(join(memoryDir, 'topics'));
	await writeFile(join(memoryDir, topic.path), topic.content);
	await writeFile(file, summary);
	const { open } = fs;
	let count = 0;
	const opened = [];
	const controller = new AbortController();
	await withFilesystemMocks(context, {
		async *opendir() {
			for (let i = 0; i < 10000; i++) {
				count++;
				yield { name: i + '.md', isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false };
			}
		},
		open(path, ...args) {
			opened.push(path);
			return open(path, ...args);
		},
	}, async () => {
		const before = await store.loadMemorySnapshot({ memoryDir });
		assert.equal(before.topics.truncated, true);
		assert.equal(before.topics.paths.length, 512);
		assert.equal(count, 513, 'at most one extra entry to detect truncation');
		assert.equal(before.files[0].content, summary);
		assert.equal(before.cacheable, false);
		await unlink(join(memoryDir, topic.path));
		const after = await store.loadMemorySnapshot({ memoryDir, previousFingerprint: before.fingerprint });
		assert.equal(after.files[0].content, summary.replace(' [details](' + topic.path + ')', ''));
		assert.equal(after.autoBytes, Buffer.byteLength(summary));
		assert.deepEqual(opened, [file, file]);
		controller.abort();
		await assert.rejects(store.loadMemorySnapshot({ memoryDir, signal: controller.signal }), { name: 'AbortError' });
	});
});

test('a failed two-file write restores the index unless another writer already replaced it', async context => {
	const dir = await temp(context);
	const index = join(dir, 'MEMORY.md');
	const auto = join(dir, AUTO_FILE);
	const { rename } = fs;
	await writeFile(auto, 'original');
	for (const external of [false, true]) {
		await writeFile(index, 'prior');
		await withFilesystemMocks(context, {
			async rename(from, to) {
				if (to !== auto) return rename(from, to);
				if (external) await writeFile(index, 'manual edit');
				throw Object.assign(new Error('write failed'), { code: 'EIO' });
			},
		}, async () => {
			const changes = [
				{ path: index, before: 'prior', after: 'with promoted fact' },
				{ path: auto, before: 'original', after: 'removed' },
			];
			await assert.rejects(writeChanges(changes, new AbortController().signal), /write failed/u);
		});
		assert.equal(await readFile(index, 'utf8'), external ? 'manual edit' : 'prior');
		assert.equal(await readFile(auto, 'utf8'), 'original');
	}
	assert.deepEqual((await readdir(dir)).sort(), [AUTO_FILE, 'MEMORY.md']);
});

test('a disappeared panel target reports a conflict and a failed rollback cannot skip earlier files', async context => {
	const dir = await temp(context);
	const signal = new AbortController().signal;
	const path = join(dir, AUTO_FILE);
	await assert.rejects(writeChanges([{ path, before: 'existing', after: 'new' }], signal), { status: 409, message: 'stale' });
	const first = join(dir, 'one.md'), second = join(dir, 'two.md');
	const { rename } = fs;
	await Promise.all([first, second, path].map(file => writeFile(file, 'initial')));
	const primary = Object.assign(new Error('storage full'), { code: 'ENOSPC' });
	await withFilesystemMocks(context, {
		async rename(from, to) {
			if (to !== path) return rename(from, to);
			await writeFile(second, 'external edit');
			throw primary;
		},
	}, async () => {
		const changes = [first, second, path].map(file => ({ path: file, before: 'initial', after: 'new' }));
		await assert.rejects(writeChanges(changes, signal), error => error === primary);
	});
	assert.equal(await readFile(first, 'utf8'), 'initial');
	assert.equal(await readFile(second, 'utf8'), 'external edit');
});

test('Windows undo retries transient unlink errors and rechecks content before each removal', { skip: process.platform !== 'win32' }, async context => {
	const dir = await temp(context);
	const path = join(dir, AUTO_FILE);
	const { unlink } = fs;
	for (const edited of [false, true]) {
		await writeFile(path, 'initial');
		let attempts = 0;
		await withFilesystemMocks(context, {
			async unlink(target) {
				if (target !== path || ++attempts > 1) return unlink(target);
				if (edited) await writeFile(path, 'changed while busy');
				throw Object.assign(new Error('busy'), { code: 'EBUSY' });
			},
		}, async () => {
			const operation = writeChanges([{ path, before: 'initial', after: undefined }], new AbortController().signal);
			if (edited) await assert.rejects(operation, { status: 409 });
			else await operation;
		});
		if (edited) assert.equal(await readFile(path, 'utf8'), 'changed while busy');
		else await assert.rejects(stat(path), { code: 'ENOENT' });
		assert.equal(attempts, edited ? 1 : 2);
	}
});

test('topic publication rolls back stale or failed updates and never overwrites a user file', async context => {
	const dir = await temp(context);
	const before = makeTopic('build', 'old details');
	const next = makeTopic('build', 'new details');
	const saved = new Map([['build', before.path]]);
	const planned = new Map([['build', next]]);
	const signal = new AbortController().signal;
	await mkdir(join(dir, 'topics'));
	await writeFile(join(dir, before.path), before.content);
	for (const fail of [false, true]) {
		const run = publishTopics(dir, saved, planned, '', signal, async () => {
			assert.equal(await readFile(join(dir, next.path), 'utf8'), next.content);
			if (fail) throw new Error('publish failed');
			return false;
		});
		if (fail) await assert.rejects(run, /publish failed/u);
		else assert.equal(await run, false);
		assert.equal(await readFile(join(dir, before.path), 'utf8'), before.content);
		await assert.rejects(readFile(join(dir, next.path)), { code: 'ENOENT' });
	}
	await writeFile(join(dir, next.path), 'unmanaged');
	await assert.rejects(publishTopics(dir, saved, planned, '', signal, () => assert.fail('cannot commit')), /in use/u);
	assert.equal(await readFile(join(dir, next.path), 'utf8'), 'unmanaged');
	assert.equal(await readFile(join(dir, before.path), 'utf8'), before.content);
});

test('exclusive publication falls back without overwriting files, including when hard links are forbidden', async context => {
	const dir = await temp(context);
	let failure;
	await withFilesystemMocks(context, { link: async () => { throw failure; } }, async () => {
		for (const code of ['EPERM', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EACCES']) {
			failure = Object.assign(new Error('no hard links'), { code });
			const file = join(dir, code + '.md');
			await publishText(file, '完整🙂', { exclusive: true });
			await assert.rejects(publishText(file, 'replacement', { exclusive: true }), { code: 'EEXIST' });
			assert.equal(await readFile(file, 'utf8'), '完整🙂');
		}
		for (const code of ['EIO', 'ENOSPC', 'EEXIST']) {
			failure = Object.assign(new Error('other failure'), { code });
			await assert.rejects(publishText(join(dir, 'missing.md'), 'x', { exclusive: true }), error => error === failure);
		}
	});
	assert.equal((await readdir(dir)).length, 5);
});

test('an interrupted fallback write removes its partial file and preserves the write error', async context => {
	const dir = await temp(context);
	const file = join(dir, 'notes.md');
	const originalOpen = fs.open;
	const full = Object.assign(new Error('disk full'), { code: 'ENOSPC' });
	await withFilesystemMocks(context, {
		link: async () => { throw Object.assign(new Error(), { code: 'ENOTSUP' }); },
		open: async (path, ...args) => {
			const handle = await originalOpen(path, ...args);
			if (path === file) {
				handle.writeFile = async () => { await handle.write('part'); throw full; };
			}
			return handle;
		},
	}, async () => {
		await assert.rejects(publishText(file, 'full contents', { exclusive: true }), error => error === full);
	});
	assert.deepEqual(await readdir(dir), []);
});

test('fallback write cleanup never unlinks an external replacement', async context => {
	const dir = await temp(context);
	const file = join(dir, 'notes.md');
	const originalOpen = fs.open;
	await withFilesystemMocks(context, {
		link: async () => { throw Object.assign(new Error(), { code: 'EPERM' }); },
		open: async (path, ...args) => {
			const handle = await originalOpen(path, ...args);
			if (path === file) handle.writeFile = async () => {
				await fs.rename(path, join(dir, 'previous.md'));
				await writeFile(file, 'other writer');
				throw new Error('interrupted');
			};
			return handle;
		},
	}, async () => {
		await assert.rejects(publishText(file, 'not saved', { exclusive: true }), /interrupted/u);
	});
	assert.equal(await readFile(file, 'utf8'), 'other writer');
});

test('a delayed close error still cleans up the failed exclusive destination', async context => {
	const dir = await temp(context);
	const file = join(dir, 'notes.md');
	const open = fs.open;
	const failure = Object.assign(new Error('flush failed'), { code: 'EIO' });
	await withFilesystemMocks(context, {
		link: async () => { throw Object.assign(new Error(), { code: 'ENOTSUP' }); },
		open: async (path, ...args) => {
			const handle = await open(path, ...args);
			if (path === file) {
				const close = handle.close.bind(handle);
				handle.close = async () => { await close(); throw failure; };
			}
			return handle;
		},
	}, async () => {
		await assert.rejects(publishText(file, 'partial', { exclusive: true }), error => error === failure);
	});
	assert.deepEqual(await readdir(dir), []);
});

test('Windows retries a busy link without relaxing exclusive creation', { skip: process.platform !== 'win32' }, async context => {
	const dir = await temp(context);
	let attempts = 0;
	await withFilesystemMocks(context, {
		link: async () => {
			throw Object.assign(new Error(), { code: ++attempts < 3 ? 'EBUSY' : 'EEXIST' });
		},
	}, async () => {
		await assert.rejects(publishText(join(dir, 'notes.md'), 'written', { exclusive: true }), { code: 'EEXIST' });
	});
	assert.equal(attempts, 3);
	assert.deepEqual(await readdir(dir), []);
});

test('Windows retries denied hard links before falling back to exclusive writes', async context => {
	const dir = await temp(context);
	const path = join(dir, 'published.md');
	const { link, open } = fs;
	let attempts = 0, directWrites = 0;
	await withFilesystemMocks(context, {
		link: async (...args) => {
			const code = ['EACCES', 'EPERM'][attempts++];
			if (code) throw Object.assign(new Error('transient'), { code });
			return link(...args);
		},
		open: async (file, ...args) => {
			if (file === path) directWrites++;
			return open(file, ...args);
		},
	}, async () => {
		await publishText(path, '完整', { exclusive: true, durable: true });
	});
	assert.equal(attempts, process.platform === 'win32' ? 3 : 1);
	assert.equal(directWrites, process.platform === 'win32' ? 0 : 1);
	assert.equal(await readFile(path, 'utf8'), '完整');
	assert.deepEqual(await readdir(dir), ['published.md']);
});

test('staging cleanup cannot reverse a publication or obscure the original failure', async context => {
	const dir = await temp(context);
	const file = join(dir, 'notes.md');
	const originalUnlink = fs.unlink;
	await withFilesystemMocks(context, {
		unlink: async path => {
			if (path.includes('.dsh-automemory-tmp-')) throw Object.assign(new Error('cleanup'), { code: 'EIO' });
			return originalUnlink(path);
		},
	}, async () => {
		await publishText(file, 'created', { exclusive: true });
		await assert.rejects(publishText(file, 'bad', { exclusive: true }), { code: 'EEXIST' });
		assert.equal(await readFile(file, 'utf8'), 'created');
		assert.deepEqual((await store.listMemoryEntries(dir)).map(entry => entry.name), ['notes.md']);
	});
});

test('only transient Windows replacement failures are retried and attempts are bounded', async context => {
	const dir = await temp(context);
	const file = join(dir, 'notes.md');
	await writeFile(file, 'original');
	const originalRename = fs.rename;
	const transient = ['EPERM', 'EACCES', 'EBUSY', 'EPERM', 'EPERM', 'EPERM', 'EPERM'];
	let attempts = 0;
	let permanent;
	await withFilesystemMocks(context, {
		rename: async (...args) => {
			const code = permanent ?? transient[attempts];
			attempts++;
			if (code) throw Object.assign(new Error('rename failure'), { code });
			return originalRename(...args);
		},
	}, async () => {
		let checks = 0;
		const replace = () => publishText(file, 'updated', { verify: () => checks++ });
		if (process.platform === 'win32') {
			await replace();
			assert.equal(attempts, transient.length + 1);
			assert.equal(checks, attempts);
			assert.equal(await readFile(file, 'utf8'), 'updated');
		} else {
			await assert.rejects(replace(), { code: 'EPERM' });
			assert.equal(attempts, 1);
		}
		for (const code of ['EBUSY', 'ENOSPC']) {
			attempts = 0;
			permanent = code;
			await assert.rejects(replace(), { code });
			assert.equal(attempts, process.platform === 'win32' && code === 'EBUSY' ? 17 : 1);
		}
	});
	assert.deepEqual(await readdir(dir), ['notes.md']);
});

test('Windows journal cleanup and transaction verification tolerate long sharing violations', { skip: process.platform !== 'win32' }, async t => {
	const root = await temp(t);
	const file = join(root, 'memory', 'MEMORY.md'), journal = join(root, INTENT);
	await mkdir(join(root, 'memory'));
	await writeFile(file, 'original');
	const { unlink, open } = fs;
	let reads = 0, deletes = 0, cleanups = 0;
	const busy = () => { throw Object.assign(new Error('occupied'), { code: 'EPERM' }); };
	await withFilesystemMocks(t, {
		async open(target, ...args) {
			if (target === file && ++reads <= 6) busy();
			return open(target, ...args);
		},
		async unlink(target) {
			if (target === file && ++deletes <= 6) busy();
			if (target === journal && ++cleanups <= 6) busy();
			return unlink(target);
		},
	}, () => commit(root, [change('memory/MEMORY.md', 'original', null)]));
	assert.equal(deletes, 7);
	assert.equal(cleanups, 7);
	assert.ok(reads >= deletes + 6);
	await assert.rejects(stat(file), { code: 'ENOENT' });
	await assert.rejects(stat(journal), { code: 'ENOENT' });
});

test('Windows replay stops before unlinking a file changed during a sharing violation', { skip: process.platform !== 'win32' }, async t => {
	const root = await temp(t);
	const file = join(root, 'memory', 'MEMORY.md');
	await mkdir(join(root, 'memory'));
	await writeFile(file, 'old');
	const { unlink } = fs;
	let attempts = 0;
	await withFilesystemMocks(t, {
		async unlink(target) {
			if (target !== file) return unlink(target);
			attempts++;
			if (attempts === 5) await writeFile(file, 'external');
			throw Object.assign(new Error('busy'), { code: 'EBUSY' });
		},
	}, () => assert.rejects(commit(root, [change('memory/MEMORY.md', 'old', null)]), /recovery/u));
	assert.equal(attempts, 5);
	assert.equal(await readFile(file, 'utf8'), 'external');
	assert.ok((await stat(join(root, INTENT))).isFile());
});

test('Windows abort stops a blocked journal publication before the next rename', { skip: process.platform !== 'win32' }, async t => {
	const root = await temp(t);
	const controller = new AbortController();
	const { rename } = fs;
	let attempts = 0;
	await withFilesystemMocks(t, {
		async rename(source, target) {
			if (target !== join(root, INTENT)) return rename(source, target);
			attempts++;
			controller.abort();
			throw Object.assign(new Error('busy'), { code: 'EBUSY' });
		},
	}, () => assert.rejects(commit(root, [change('memory/MEMORY.md', null, 'new')], controller.signal), { name: 'AbortError' }));
	assert.equal(attempts, 1);
	await assert.rejects(stat(join(root, INTENT)), { code: 'ENOENT' });
	await assert.rejects(stat(join(root, 'memory/MEMORY.md')), { code: 'ENOENT' });
});

test('only stale empty locks are recovered and a live marker never ages out', async context => {
	const dir = await temp(context);
	const lock = join(dir, '.dsh-automemory.lock');
	const marker = join(lock, process.pid + '-11111111-1111-1111-1111-111111111111');
	const old = new Date(Date.now() - 60000);
	await mkdir(lock);
	let entered = false;
	const writer = withDirectoryLock(dir, () => { entered = true; });
	await delay(350);
	assert.equal(entered, false);
	await writeFile(marker, '');
	await utimes(lock, old, old);
	await delay(350);
	assert.equal(entered, false);
	await unlink(marker);
	await utimes(lock, old, old);
	await writer;
	assert.equal(entered, true);
	assert.deepEqual(await readdir(dir), []);
});

test('lock cleanup does not mask an operation failure', async context => {
	const failure = new Error('original operation failed');
	for (const key of ['unlink', 'rmdir']) {
		const dir = await temp(context);
		await withFilesystemMocks(context, {
			[key]: async () => { throw new Error('cleanup failed'); },
		}, async () => {
			await assert.rejects(withDirectoryLock(dir, () => { throw failure; }), error => error === failure);
		});
	}
});

test('a writer that never established ownership may only clean up its own marker', async context => {
	for (const interrupted of ['before-marker', 'after-marker']) {
		const dir = await temp(context);
		const lock = join(dir, '.dsh-automemory.lock');
		const originalRead = fs.readdir;
		let removed = false;
		const mocks = interrupted === 'before-marker'
			? { open: async () => { throw Object.assign(new Error('lost'), { code: 'ENOENT' }); } }
			: { readdir: async path => [...await originalRead(path), 'other-marker'] };
		await withFilesystemMocks(context, {
			...mocks, rmdir: async () => { removed = true; },
		}, async () => {
			await assert.rejects(withDirectoryLock(dir, () => assert.fail('must not enter')), /lost|ownership changed/u);
		});
		assert.equal(removed, false);
		assert.deepEqual(await readdir(lock), []);
	}
});

test('replacing a lock directory before ownership or during release never removes the successor', async context => {
	for (const phase of ['acquire', 'release']) {
		const dir = await temp(context);
		const lock = join(dir, '.dsh-automemory.lock');
		const { open, unlink } = fs;
		async function replaceLock() {
			await fs.rename(lock, join(dir, 'previous'));
			await mkdir(lock);
		}
		await withFilesystemMocks(context, {
			open: async (...args) => {
				if (phase === 'acquire') await replaceLock();
				return open(...args);
			},
			unlink: async path => {
				await unlink(path);
				if (phase === 'release') await replaceLock();
			},
		}, async () => {
			if (phase === 'acquire') {
				await assert.rejects(withDirectoryLock(dir, () => assert.fail('must not enter')), /ownership changed/u);
			} else {
				assert.equal(await withDirectoryLock(dir, () => 'committed'), 'committed');
			}
		});
		assert.deepEqual(await readdir(lock), []);
	}
});

test('a marker close failure cannot leave an apparently live owner behind', async context => {
	const dir = await temp(context);
	const { open } = fs;
	await withFilesystemMocks(context, {
		open: async (...args) => {
			const marker = await open(...args);
			return { close: async () => { await marker.close(); throw new Error('late marker failure'); } };
		},
	}, () => assert.rejects(withDirectoryLock(dir, () => assert.fail('must not enter')), /late marker failure/u));
	assert.deepEqual(await readdir(join(dir, '.dsh-automemory.lock')), []);
});

test('lock verification works when birthtime falls back to the changing ctime', async context => {
	const dir = await temp(context);
	const { lstat } = fs;
	let revision = 0n;
	await withFilesystemMocks(context, {
		lstat: async (...args) => {
			const stats = await lstat(...args);
			stats.birthtimeNs = stats.ctimeNs = ++revision;
			return stats;
		},
	}, async () => assert.equal(await withDirectoryLock(dir, () => 'verified'), 'verified'));
	assert.deepEqual(await readdir(dir), []);
});

test('cleanup preserves successful commits, including a transiently busy directory or a second marker', async context => {
	const dir = await temp(context);
	const original = fs.rmdir;
	let attempts = 0;
	await withFilesystemMocks(context, {
		rmdir: async path => {
			const code = ['EBUSY', 'ENOTEMPTY'][attempts++];
			if (code) throw Object.assign(new Error(), { code });
			return original(path);
		},
	}, async () => assert.equal(await withDirectoryLock(dir, () => 'committed'), 'committed'));
	if (process.platform === 'win32') {
		assert.equal(attempts, 3);
		assert.deepEqual(await readdir(dir), []);
	}
	const other = await temp(context);
	const lock = join(other, '.dsh-automemory.lock');
	assert.equal(await withDirectoryLock(other, async () => {
		await writeFile(join(lock, 'other-marker'), '');
		return 'committed';
	}), 'committed');
	assert.deepEqual(await readdir(lock), ['other-marker']);
});

test('a failed marker release is retryable by the same process without replaying a committed operation', async context => {
	const dir = await temp(context);
	let calls = 0;
	await withFilesystemMocks(context, {
		unlink: async () => { throw Object.assign(new Error(), { code: 'EIO' }); },
	}, async () => assert.equal(await withDirectoryLock(dir, () => ++calls), 1));
	assert.equal(await withDirectoryLock(dir, () => ++calls), 2);
	assert.deepEqual(await readdir(dir), []);
});

test('multiple exited owners can be recovered together only after all live markers are gone', async context => {
	const dir = await temp(context);
	const lock = join(dir, '.dsh-automemory.lock');
	await mkdir(lock);
	const { stdout: pid } = await promisify(execFile)(process.execPath, ['-e', 'process.stdout.write(String(process.pid))']);
	const live = process.pid + '-11111111-1111-1111-1111-111111111111';
	const names = [live, pid + '-22222222-2222-2222-2222-222222222222', pid + '-33333333-3333-3333-3333-333333333333'];
	for (const name of names) await writeFile(join(lock, name), '');
	const writer = withDirectoryLock(dir, () => 'recovered');
	await delay(350);
	assert.deepEqual((await readdir(lock)).sort(), names.sort());
	await unlink(join(lock, live));
	assert.equal(await writer, 'recovered');
	assert.deepEqual(await readdir(dir), []);
});

test('case alias comparison preserves adjacent 64-bit inode values even above 2^53', async context => {
	const dir = await temp(context);
	const identity = 2n ** 53n;
	assert.equal(Number(identity), Number(identity + 1n));
	await withFilesystemMocks(context, {
		lstat: async (path, options) => {
			const ino = identity + (path.endsWith('memory.md') ? 1n : 0n);
			return { dev: 1n, ino: options?.bigint ? ino : Number(ino), isFile: () => true };
		},
	}, async () => assert.equal(await matchesMemoryFile(dir, 'memory.md', 'MEMORY.md'), false));
});

test('concurrent edits retain every successful insert and replacement', async (context) => {
	const dir = await temp(context);
	await store.createMemoryFile(dir, 'notes.md', 'alpha\nbeta');
	const entries = Array.from({ length: 20 }, (_, i) => 'entry-' + i);
	await Promise.all([
		...entries.map((line) => store.insertInMemoryFile(dir, 'notes.md', 0, line)),
		store.replaceInMemoryFile(dir, 'notes.md', 'alpha', 'A'),
		store.replaceInMemoryFile(dir, 'notes.md', 'beta', 'B'),
	]);
	const lines = (await readFile(join(dir, 'notes.md'), 'utf8')).split('\n');
	assert.deepEqual(lines.sort(), [...entries, 'A', 'B'].sort());
	assert.deepEqual(await readdir(dir), ['notes.md']);
});

test('Windows retries transient lock creation failures without replaying a mutation', async (context) => {
	const dir = await temp(context);
	const originalMkdir = fs.mkdir;
	let attempts = 0;
	const mock = context.mock.method(fs, 'mkdir', async (path, options) => {
		if (path === join(dir, '.dsh-automemory.lock') && ++attempts === 1) {
			throw Object.assign(new Error('lock pending removal'), { code: 'EPERM' });
		}
		return originalMkdir(path, options);
	});
	syncBuiltinESMExports();
	try {
		const calls = [];
		const first = withDirectoryLock(dir, () => {
			calls.push('first');
			throw Object.assign(new Error('mutation failed'), { code: 'EPERM' });
		});
		const next = withDirectoryLock(dir, () => calls.push('next'));
		const windows = process.platform === 'win32';
		await assert.rejects(first, windows ? /mutation failed/u : /lock pending removal/u);
		await next;
		assert.deepEqual(calls, windows ? ['first', 'next'] : ['next']);
		assert.equal(attempts, windows ? 3 : 2);
	} finally {
		mock.mock.restore();
		syncBuiltinESMExports();
	}
});

test('separate plugin processes share the same writer lock', async (context) => {
	const dir = await temp(context);
	await store.createMemoryFile(dir, 'notes.md', '');
	const url = new URL('../fixtures/v07/store.js', import.meta.url).href;
	const script = [
		'import { insertInMemoryFile } from ' + JSON.stringify(url) + ';',
		'for (let i=0; i<8; i++) await insertInMemoryFile(process.argv[1], "notes.md", 0, process.argv[2]+i);',
	].join('\n');
	const writers = ['A', 'B', 'C'];
	await Promise.all(writers.map((writer) => promisify(execFile)(process.execPath, [
		'--input-type=module', '-e', script, dir, writer,
	])));
	const expected = writers.flatMap((writer) => Array.from({ length: 8 }, (_, i) => writer + i));
	assert.deepEqual((await readFile(join(dir, 'notes.md'), 'utf8')).split('\n').sort(), expected);
});

test('separate processes merge independent proposals and deduplicate common facts under one project lock', async (context) => {
	const dir = await temp(context);
	const url = new URL('../lib/', import.meta.url).href;
	const script = [
		'const base = ' + JSON.stringify(url) + ';',
		'const { withProject } = await import(new URL("transactions.js",base));',
		'const { readLocked } = await import(new URL("library.js",base));',
		'const { sourceOf, applyProposals } = await import(new URL("decisions.js",base));',
		'const key = process.argv[2];',
		'const notes = [key, "common"].map(k => ({note:{key:k,type:"project",text:"fact "+k}}));',
		'await withProject({projectDir:process.argv[1]},null,async root =>',
		'  applyProposals(root,await readLocked(root,{maxSourceBytes:8192}),notes,sourceOf(key,1,[],root)));',
	].join('\n');
	const writers = ['alpha', 'beta', 'gamma'];
	await Promise.all(writers.map(writer => promisify(execFile)(process.execPath, [
		'--input-type=module', '-e', script, dir, writer,
	])));
	const { items } = await library({ projectDir:dir },{maxSourceBytes:8192});
	assert.equal(items.length,4);
	assert.deepEqual(items.map(item=>item.key).sort(),[...writers,'common'].sort());
});

test('a writer can recover after another process exits while holding a lock', async (context) => {
	const dir = await temp(context);
	const url = new URL('../lib/filesystem.js', import.meta.url).href;
	const script = [
		'import { withDirectoryLock } from ' + JSON.stringify(url) + ';',
		'await withDirectoryLock(process.argv[1], () => process.exit(0));',
	].join('\n');
	await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script, dir]);
	assert.equal((await readdir(dir)).length, 1);
	assert.deepEqual(await store.listMemoryEntries(dir), []);
	await store.createMemoryFile(dir, 'notes.md', 'recovered');
	assert.deepEqual(await readdir(dir), ['notes.md']);
});

test('concurrent moves do not overwrite the winning destination, failed edits release the lock', async (context) => {
	const dir = await temp(context);
	const files = ['a.md', 'b.md'];
	for (const file of files) await store.createMemoryFile(dir, file, file);
	const results = await Promise.allSettled(files.map((file) => store.renameMemoryFile(dir, file, 'notes.md')));
	assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
	const winner = await readFile(join(dir, 'notes.md'), 'utf8');
	const other = files.find((name) => name !== winner);
	assert.equal(await readFile(join(dir, other), 'utf8'), other);
	await assert.rejects(store.replaceInMemoryFile(dir, 'notes.md', 'missing', 'x'), /not found/u);
	await store.insertInMemoryFile(dir, 'notes.md', 0, 'before');
	assert.equal(await readFile(join(dir, 'notes.md'), 'utf8'), 'before\n' + winner);
	assert.deepEqual((await readdir(dir)).sort(), [other, 'notes.md'].sort());
});

test('colliding projects never adopt damaged or missing identities, even on concurrent first use', async (context) => {
	const dshHome = await temp(context);
	const locate = (suffix) => resolveProjectLocation({ dshHome, projectRoot: join(dshHome, 'example' + suffix) });
	const [a, b, again] = await Promise.all([locate('-x'), locate('.x'), locate('-x')]);
	assert.equal(a.memoryDir, again.memoryDir);
	assert.notEqual(a.memoryDir, b.memoryDir);
	const [primary, secondary, suffix] = a.slug.length < b.slug.length ? [a, b, '.x'] : [b, a, '-x'];
	await store.createMemoryFile(primary.memoryDir, 'MEMORY.md', 'primary');
	await store.createMemoryFile(secondary.memoryDir, 'MEMORY.md', 'secondary');
	for (const broken of ['{', '{}', '', null]) {
		if (broken === null) await unlink(primary.projectFile);
		else await writeFile(primary.projectFile, broken);
		assert.equal((await locate(suffix)).memoryDir, secondary.memoryDir);
		const third = await locate(' x');
		assert.notEqual(third.memoryDir, primary.memoryDir);
		assert.notEqual(third.memoryDir, secondary.memoryDir);
		assert.equal(await readFile(join(primary.memoryDir, 'MEMORY.md'), 'utf8'), 'primary');
	}
});

test('no unchecked fallback when every identity belongs to another project', async (context) => {
	const dshHome = await temp(context);
	const projectRoot = join(dshHome, 'test');
	const base = encodeProjectSlug(projectRoot);
	const digest = sha1Hex(projectRoot);
	for (const slug of [base, base + '-' + digest.slice(0, 8), base + '-' + digest]) {
		const dir = join(dshHome, 'projects', slug);
		await mkdir(dir, { recursive: true });
		await writeFile(join(dir, '.project.json'), JSON.stringify({ path: join(dshHome, 'other') }));
	}
	await assert.rejects(resolveProjectLocation({ dshHome, projectRoot }), /ownership/u);
});

test('reads preview a free slug without claiming it, and an owned suffix avoids the registry lock', async context => {
	const dshHome = await temp(context);
	const first = { dshHome, projectRoot: join(dshHome, 'a-b') };
	const second = { dshHome, projectRoot: join(dshHome, 'a.b') };
	const preview = opts => resolveProjectLocation({ ...opts, create: false, preview: true });
	assert.deepEqual(await preview(first), { slug: encodeProjectSlug(first.projectRoot) });
	assert.deepEqual(await readdir(dshHome), []);
	const primary = await resolveProjectLocation(first);
	const missing = await preview(second);
	assert.notEqual(missing.slug, primary.slug);
	assert.equal(missing.memoryDir, undefined);
	const owned = await resolveProjectLocation(second);
	assert.equal(owned.slug, missing.slug);
	await withFilesystemMocks(context, {
		mkdir: async () => assert.fail('known projects require no lock'),
	}, async () => {
		assert.deepEqual(await resolveProjectLocation(second), owned);
	});
});

test('shortened slugs are stable and older long identities remain reachable', async context => {
	const dshHome = await temp(context);
	const root = await realpath(dshHome);
	const legacyPath = join(root, 'z'.repeat(105));
	const legacy = legacyPath.replace(/[^A-Za-z0-9_-]/gu, '-');
	if (legacy.length <= 255) {
		const projectDir = join(dshHome, 'projects', legacy);
		await mkdir(projectDir, { recursive: true });
		await writeFile(join(projectDir, '.project.json'), JSON.stringify({ path: legacyPath }));
		for (const create of [false, true]) {
			assert.equal((await resolveProjectLocation({ dshHome, projectRoot: legacyPath, create })).projectDir, projectDir);
		}
	}
	const projectRoot = join(root, ...Array(8).fill('a-long-component'.repeat(4)));
	const project = await resolveProjectLocation({ dshHome, projectRoot });
	assert.match(project.slug, /^[a-z0-9_-]{80}-[a-f0-9]{12}$/iu);
	assert.equal(project.slug, encodeProjectSlug(projectRoot + '/'));
	assert.notEqual(project.slug, encodeProjectSlug(projectRoot + '-other'));
	await store.createMemoryFile(project.memoryDir, 'MEMORY.md', 'ok');
	assert.deepEqual(await resolveProjectLocation({ dshHome, projectRoot, create: false }), project);
});

test('path spelling follows the actual volume, including case-sensitive volumes', async (context) => {
	const dshHome = await temp(context);
	const upper = join(dshHome, 'SomeProject');
	const lower = join(dshHome, 'someproject');
	await mkdir(upper);
	const locate = (projectRoot) => resolveProjectLocation({ dshHome, projectRoot });
	const first = await locate(upper);
	const aliasStat = await stat(lower).catch(error => {
		if (error.code !== 'ENOENT') throw error;
	});
	if (aliasStat) {
		assert.equal(aliasStat.ino, (await stat(upper)).ino);
		assert.equal((await locate(lower)).memoryDir, first.memoryDir);
		await writeFile(first.projectFile, JSON.stringify({ path: lower }));
		assert.equal((await locate(upper)).memoryDir, first.memoryDir);
		// Reproduce a legacy spelling different from the long name even on
		// machines where the temp directory has no Windows short name.
		const alias = join(dshHome, 'legacy-path');
		await dirLink(upper, alias);
		await writeFile(first.projectFile, JSON.stringify({ path: alias }));
		assert.equal((await locate(upper)).memoryDir, first.memoryDir);
	} else {
		await mkdir(lower);
		assert.notEqual((await locate(lower)).memoryDir, first.memoryDir);
	}
});

test('macOS and Windows reuse pre-0.8 alias slugs without splitting a project',
	{ skip: !['darwin','win32'].includes(process.platform) }, async context => {
		const dshHome = await temp(context);
		const target = join(dshHome, 'Éxample');
		const alias = join(dshHome, 'old');
		await mkdir(target);
		await dirLink(target, alias);
		const old = join(dshHome, 'projects', encodeProjectSlug(alias));
		await mkdir(old, { recursive: true });
		await writeFile(join(old, '.project.json'), JSON.stringify({ path: alias }));
		const paths = [alias, target, await realpath(target)];
		if (process.platform === 'darwin') paths.push(target.normalize('NFD'));
		for (const projectRoot of paths) {
			for(const create of [false,true]) assert.equal((await resolveProjectLocation({ dshHome, projectRoot,create })).projectDir, old);
		}
	});

test('store checks every parent for reads, creates, edits, moves and deletes', async (context) => {
	const dir = await temp(context);
	const outside = await temp(context);
	await writeFile(join(outside, 'note.md'), 'original');
	await store.createMemoryFile(dir, 'local.md', 'local');
	await mkdir(join(dir, 'nested'));
	await dirLink(outside, join(dir, 'nested', 'linked'));
	const path = 'nested/linked/note.md';
	for (const action of [
		() => store.readMemoryEntry(dir, path),
		() => store.createMemoryFile(dir, 'nested/linked/new/topic.md', 'x'),
		() => store.replaceInMemoryFile(dir, path, 'original', 'new'),
		() => store.insertInMemoryFile(dir, path, 0, 'new'),
		() => store.renameMemoryFile(dir, path, 'moved.md'),
		() => store.renameMemoryFile(dir, 'local.md', 'nested/linked/moved.md'),
		() => store.deleteMemoryFile(dir, path),
	]) await assert.rejects(action, /symbolic link/u);
	assert.deepEqual(await readdir(outside), ['note.md']);
	assert.equal(await readFile(join(outside, 'note.md'), 'utf8'), 'original');
	assert.equal(await readFile(join(dir, 'local.md'), 'utf8'), 'local');
});

test('rejects linked project storage and linked memory roots even for snapshot loads', async (context) => {
	const dshHome = await temp(context);
	const outside = await temp(context);
	const projectRoot = join(dshHome, 'work');
	const memoryDir = join(dshHome, 'memory');
	await dirLink(outside, join(dshHome, 'projects'));
	await assert.rejects(resolveProjectLocation({ dshHome, projectRoot }), /symbolic link/u);
	await dirLink(outside, memoryDir);
	await assert.rejects(store.loadMemorySnapshot({ memoryDir }), /symbolic link/u);
	await assert.rejects(store.loadMemorySnapshot({ memoryDir, createDirectory: false }), /symbolic link/u);
	await assert.rejects(store.createMemoryFile(memoryDir, 'x.md', 'x'), /symbolic link/u);
	assert.deepEqual(await readdir(outside), []);
});

test('linked slug and identity entries never confer ownership', async (context) => {
	const dshHome = await temp(context);
	const outside = await temp(context);
	const projectRoot = join(dshHome, 'example');
	const projects = join(dshHome, 'projects');
	await mkdir(projects);
	const slug = join(projects, encodeProjectSlug(projectRoot));
	await dirLink(outside, slug);
	await assert.rejects(resolveProjectLocation({ dshHome, projectRoot }), /symbolic link/u);
	assert.deepEqual(await readdir(outside), []);
	const second = join(dshHome, 'second');
	const candidate = join(projects, encodeProjectSlug(second));
	await mkdir(candidate);
	await dirLink(outside, join(candidate, '.project.json'));
	const resolved = await resolveProjectLocation({ dshHome, projectRoot: second });
	assert.notEqual(resolved.projectDir, candidate);
	assert.deepEqual(await readdir(outside), []);
});

test('view enforces UTF-8 byte limits at code point boundaries', async (context) => {
	const dir = await temp(context);
	await store.createMemoryFile(dir, 'notes.md', '中文🙂a');
	for (const [maxBytes, prefix] of [[0, ''], [2, ''], [3, '中'], [5, '中'], [9, '中文'], [10, '中文🙂'], [11, '中文🙂a']]) {
		const entry = await store.readMemoryEntry(dir, 'notes.md', { maxBytes });
		assert.equal(entry.content, prefix);
		assert.equal(entry.truncated, maxBytes < 11);
	}
});

test('search skips only vanished descendants and always validates the explicit target', async context => {
	const dir = await temp(context);
	const note = join(dir, 'before.md');
	const subdir = join(dir, 'topics');
	await mkdir(subdir);
	await writeFile(note, 'find');
	await writeFile(join(dir, 'keep.md'), 'find');
	const query = { query: 'find' };
	const { opendir } = fs;
	await withFilesystemMocks(context, {
		async *opendir(path) {
			yield* await opendir(path);
			if (path !== dir) return;
			await unlink(note);
			await fs.rmdir(subdir);
		},
	}, async () => {
		assert.deepEqual(await searchMemory(dir, '/', query), { matches: ['keep.md:1: find'], truncated: false });
	});
	for (const root of [undefined, dir]) {
		for (const path of ['topics', 'before.md', 'file.txt', '../outside', '.dsh-automemory.lock', 5]) {
			await assert.rejects(searchMemory(root, path, query), /memory:/u);
		}
	}
	assert.deepEqual(await searchMemory(undefined, '/memories/', query), { matches: [], truncated: false });
	const { lstat } = fs;
	await withFilesystemMocks(context, {
		lstat: async (path, options) => {
			if (path === join(dir, 'keep.md')) throw Object.assign(new Error('denied'), { code: 'EACCES' });
			return lstat(path, options);
		},
	}, () => assert.rejects(searchMemory(dir, '/', query), { code: 'EACCES' }));
});

test('search refuses a directory changed to a link after enumeration', async context => {
	const dir = await temp(context);
	const other = await temp(context);
	const path = join(dir, 'topics');
	await mkdir(path);
	await writeFile(join(other, 'private.md'), 'private');
	const { opendir } = fs;
	await withFilesystemMocks(context, {
		async *opendir(root) {
			yield* await opendir(root);
			if (root !== dir) return;
			await fs.rmdir(path);
			await dirLink(other, path);
		},
	}, () => assert.rejects(searchMemory(dir, '/', { query: 'private' }), /symbolic link/u));
});

test('snapshot, view and search recover unknown directory types without following links', async context => {
	const dir = await temp(context);
	const other = await temp(context);
	await mkdir(join(dir, 'topics'));
	await writeFile(join(dir, 'note.md'), 'keep');
	await dirLink(other, join(dir, 'link.md'));
	const { opendir } = fs;
	await withFilesystemMocks(context, {
		async *opendir(path) {
			for await (const { name } of await opendir(path)) {
				yield { name, isDirectory: () => false, isFile: () => false, isSymbolicLink: () => false };
			}
		},
	}, async () => {
		const snapshot = await store.loadMemorySnapshot({ memoryDir: dir });
		assert.deepEqual(snapshot.files.map(file => file.name), ['note.md']);
		assert.deepEqual((await store.listMemoryEntries(dir)).map(item => item.name), ['note.md', 'topics']);
		assert.deepEqual((await searchMemory(dir, '/', { query: 'keep' })).matches, ['note.md:1: keep']);
	});
});

test('search bounds directory enumeration at 4096 entries counting the root and stops at 16 MiB', async context => {
	const dir = await temp(context);
	let count = 0;
	await withFilesystemMocks(context, {
		async *opendir() {
			for (let i = 0; i < 10000; i++) {
				count++;
				yield { name: i + '.txt', isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false };
			}
		},
	}, async () => {
		assert.deepEqual(await searchMemory(dir, '/', { query: 'x' }), { matches: [], truncated: true });
		assert.equal(count, 4096); // one extra dirent detects truncation
	});
	const file = join(dir, 'large.md');
	await writeFile(file, 'start\n' + 'a'.repeat(16 * 1024 * 1024 - 6));
	assert.deepEqual(await searchMemory(dir, '/', { query: 'start' }), { matches: ['large.md:1: start'], truncated: false });
	await fs.appendFile(file, 'outside');
	assert.deepEqual(await searchMemory(dir, '/', { query: 'outside' }), { matches: [], truncated: true });
});

test('a long literal scan yields to cancellation between batches of lines', async context => {
	const dir = await temp(context);
	await writeFile(join(dir, 'large.md'), 'a\n'.repeat(50000));
	const controller = new AbortController();
	const { open } = fs;
	await withFilesystemMocks(context, {
		open: async (...args) => {
			const file = await open(...args);
			const close = file.close.bind(file);
			file.close = async () => { await close(); setImmediate(() => controller.abort()); };
			return file;
		},
	}, () => assert.rejects(searchMemory(dir, 'large.md', { query: 'missing' }, controller.signal), { name: 'AbortError' }));
});

test('a pathological regular expression times out in its worker and later searches still succeed', { timeout: 10000 }, async context => {
	const dir = await temp(context);
	await writeFile(join(dir, 'notes.md'), 'a'.repeat(100) + '!\nsecond');
	await assert.rejects(searchMemory(dir, '/', { query: '^(a+)+$', regex: true }), /regular expression search timed out/u);
	assert.deepEqual((await searchMemory(dir, '/', { query: 'second' })).matches, ['notes.md:2: second']);
});

test('a cancelled regex search cannot monopolize the host or poison later searches', async context => {
	const dir = await temp(context);
	await writeFile(join(dir, 'notes.md'), 'a'.repeat(100) + '!\nsecond');
	const controller = new AbortController();
	const search = searchMemory(dir, '/', { query: '^(a+)+$', regex: true }, controller.signal);
	const timer = setTimeout(() => controller.abort(), 50);
	context.after(() => clearTimeout(timer));
	await assert.rejects(search, { name: 'AbortError' });
	await assert.rejects(searchMemory(dir, '/', { query: 'later' }, controller.signal), { name: 'AbortError' });
	const next = await searchMemory(dir, '/', { query: '^second$', regex: true });
	assert.deepEqual(next, { matches: ['notes.md:2: second'], truncated: false });
});

test('same-length rewrite with preserved mtime invalidates a settled snapshot', async (context) => {
	const memoryDir = await temp(context);
	const file = join(memoryDir, 'MEMORY.md');
	const stamp = new Date('2026-01-01T00:00:00Z');
	await writeFile(file, 'one');
	await utimes(file, stamp, stamp);
	await delay(1100);
	const before = await store.loadMemorySnapshot({ memoryDir });
	const previousFingerprint = before.cacheable ? before.fingerprint : undefined;
	if (before.cacheable) {
		assert.equal(await store.loadMemorySnapshot({ memoryDir, previousFingerprint }), undefined);
	}
	await writeFile(file, 'two');
	await utimes(file, stamp, stamp);
	assert.equal((await stat(file)).mtimeMs, stamp.getTime());
	const after = await store.loadMemorySnapshot({ memoryDir, previousFingerprint });
	assert.equal(after.files[0].content, 'two');
	if (before.cacheable) assert.notEqual(after.fingerprint, before.fingerprint);
	assert.notEqual(store.memoryDigest(before.files), store.memoryDigest(after.files));
});

test('v8 unlink rechecks a busy target before recovery or Windows retry', async context => {
	const { change, commit, withProject } = await import('../lib/transactions.js');
	for (const external of [false, true]) {
		const dir = await temp(context);
		const location = { projectDir: dir };
		const relative = 'memory/project/busy.md';
		const file = join(dir, relative);
		await mkdir(join(dir, 'memory', 'project'), { recursive: true });
		await writeFile(file, 'initial');
		const remove = fs.unlink;
		let attempts = 0;
		await withFilesystemMocks(context, {
			async unlink(target) {
				if (target === file && ++attempts === 1) {
					if (external) await writeFile(file, 'changed while busy');
					throw Object.assign(new Error('busy'), { code: 'EBUSY' });
				}
				return remove(target);
			},
		}, async () => {
			const edit = withProject(location, null, root => commit(root, [change(relative, 'initial', null)]));
			if (process.platform === 'win32' && !external) await edit;
			else await assert.rejects(edit, /recovery/u);
		});
		const next = withProject(location, null, () => true);
		if (external) {
			await assert.rejects(next, /recovery/u);
			assert.equal(await readFile(file, 'utf8'), 'changed while busy');
		} else {
			await next;
			await assert.rejects(stat(file), { code: 'ENOENT' });
		}
		assert.equal(attempts, !external && process.platform === 'win32' ? 2 : 1);
	}
});
