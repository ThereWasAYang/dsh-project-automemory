/** Construct a persisted 0.8 update for compatibility and recovery tests.
 * New saves never create this kind of pending decision. */
import { Edition, readLocked } from '../../lib/library.js';
import { decodeRecord, encodeRecord, normalized, record } from '../../lib/records.js';
import { digest, withProject } from '../../lib/transactions.js';

export async function legacyDraft(location, note, source) {
	await withProject(location, null, async root => {
		const book = await readLocked(root, {});
		const target = book.items.find(i => note.target_id ? i.id === note.target_id : i.key === note.key);
		const draft = {
			...record(note, source),
			target_id: target.id, target_path: target.path, target_hash: target.version,
			rules_hash: source.rulesHash, scope: source.scope,
			content_id: digest([note.type, normalized(note.text), normalized(note.detail), 'update']),
			op: 'update', event_id: source.event, source_time: source.time, source_seq: source.seq,
		};
		if (source.workspace?.length)
			draft.rule_review = digest([draft.rules_hash, target.id, 'update', note.type, note.key, note.text, note.detail]);
		const edit = new Edition(root, book);
		edit.pending.set(target.id, decodeRecord(draft.path, encodeRecord(draft), true));
		edit.queueChanged = true;
		await edit.save();
	});
}
