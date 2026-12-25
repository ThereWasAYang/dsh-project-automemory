/** Synthetic, owner-bound 0.8 records. No real Host configuration or models. */
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ownerLocation } from '../../lib/workspace-store.js';
import { Edition, emptyBook } from '../../lib/library.js';
import { record } from '../../lib/records.js';
import { withProject } from '../../lib/transactions.js';

export const sample = { key: '交付', text: '晨光项目的交付材料统一使用 Markdown。', type: 'project' };
export const noop = () => {};
export const signal = new AbortController().signal;

export async function fixture(t, notes = [sample, sample]) {
	const home = await realpath(await mkdtemp(join(tmpdir(), 'dream-')));
	t.after(() => rm(home, { recursive: true, force: true }));
	const path = join(home, 'project');
	await mkdir(path);
	const ws = { id: 'w1', title: 'test', path, sessionIds: ['s1', 's2'] };
	const rows = [ws];
	const services = { workspaceRegistry: { list: () => rows }, profileContext: { name: 'web' } };
	const ctx = { get: k => services[k] };
	const loc = await ownerLocation(ctx, { dshHome: home, ownerKey: 'ws:w1', create: true, signal });
	const root = loc.projectDir;
	const edit = new Edition(root, emptyBook());
	for (const [i, fields] of [...notes].reverse().entries()) {
		const extractedAt = new Date(Date.UTC(2025, 0, 1, 0, i)).toISOString();
		edit.set(record(fields, { extractedAt, sessionId: 's1' }));
	}
	await withProject(loc, signal, () => edit.save(signal));
	return { home, path, ws, ctx, loc, root, rows, services };
}
