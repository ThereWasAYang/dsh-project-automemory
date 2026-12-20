/** DSH browser entry. Use the shell's shared React and the Session panel's row layout. */
window.__ModuleLoader__.load({
	id: 'dsh-project-automemory',
	factory(require) {
		const { createElement: h, Fragment, useEffect, useRef, useState, useSyncExternalStore } = require('react');
		const {
			IconChevronDownOutlineRegular, IconChevronUpOutlineRegular,
			IconFolderOpenOutlineRegular, IconListPenOutlineRegular, IconSparkleRegular, useClipboardCopy,
		} = require('@deepseek-ai/dsh-client-ui-primitives/client');

		const slot = 'conversation.session.panel.section';
		const namespace = 'projectMemory';
		const preference = 'dsh.projectMemory.recentCount.v1';
		const counts = Array.from({ length: 20 }, (_, i) => i + 1);
		const dictionaries = {
			zh: {
				updated: '项目记忆已更新', automaticUpdate: '已替换冲突的自动记忆。', promoted: '已按主动记忆清除冲突的自动记忆。',
				savedUpdate: '已用最新的主动记忆替换旧约定。', expired: '已清理失效的自动记忆。',
				summary: '项目记忆已更新，冲突的主动记忆已按最新约定替换。',
				title: '项目记忆', empty: '暂无项目记忆', pending: '正在提取记忆…',
				count: '最多显示 {count} 条', choose: '设置项目记忆显示上限',
				saved: '项目索引', automatic: '自动提取', partial: '部分记忆无法读取',
				open: '打开记忆目录', opening: '正在打开…', path: '项目记忆目录',
				unavailable: '无法直接打开，可复制目录路径', copy: '复制路径', copied: '已复制',
				failed: '无法读取项目记忆', retry: '重试', openFailed: '无法打开项目记忆目录',
			},
			en: {
				updated: 'Project memory updated', automaticUpdate: 'Replaced conflicting automatic notes.', promoted: 'Removed automatic notes that conflicted with explicit notes.',
				savedUpdate: 'The latest explicit note replaced an earlier one.', expired: 'Removed obsolete automatic notes.',
				summary: 'Project memory updated. The latest explicit note replaced the conflicting earlier note.',
				title: 'Project memory', empty: 'No project memories yet', pending: 'Extracting memories…',
				count: 'Up to {count}', choose: 'Maximum number of project memories to show',
				saved: 'Project index', automatic: 'Automatic', partial: 'Some notes could not be read',
				open: 'Open memory folder', opening: 'Opening…', path: 'Project memory folder',
				unavailable: 'Could not open the folder. Copy its path below.', copy: 'Copy path', copied: 'Copied',
				failed: 'Could not read project memories', retry: 'Retry', openFailed: 'Could not open the project memory folder',
			},
		};

		function savedCount() {
			try {
				const count = Number(localStorage.getItem(preference));
				if (counts.includes(count)) return count;
			} catch { /* Storage is optional. */ }
		}

		function useRecentMemories(url, running) {
			const [result, setResult] = useState(null);
			const [revision, setRevision] = useState(0);
			useEffect(() => {
				const controller = new AbortController();
				const { signal } = controller;
				let timer, loading = false;
				async function refresh() {
					if (document.hidden || loading) return;
					clearTimeout(timer);
					loading = true;
					try {
						const response = await fetch(url, { signal, cache: 'no-store' });
						if (response.status === 401 || response.status === 403) {
							if (!signal.aborted) setResult({ hidden: true });
							return;
						}
						if (!response.ok) throw new Error();
						const data = await response.json();
						if (!Array.isArray(data.items)) throw new Error();
						if (signal.aborted) return;
						setResult(data);
						// Extraction finishes after the Session stops running. Only poll while queued.
						if (data.pending) timer = setTimeout(refresh, 1000);
					} catch {
						if (!signal.aborted) setResult({ failed: true });
					} finally {
						loading = false;
					}
				}
				refresh();
				window.addEventListener('focus', refresh);
				document.addEventListener('visibilitychange', refresh);
				return () => {
					controller.abort();
					clearTimeout(timer);
					window.removeEventListener('focus', refresh);
					document.removeEventListener('visibilitychange', refresh);
				};
			}, [url, running, revision]);
			return [result, () => setRevision(current => current + 1)];
		}

		const muted = { color: 'var(--dsw-alias-label-secondary)', fontSize: 12 };
		const detail = { ...muted, padding: '0 6px 6px 30px', overflowWrap: 'anywhere', userSelect: 'text' };

		function icon(Component) {
			return h('span', { 'data-row-part': 'icon', 'aria-hidden': true }, h(Component, { size: 16 }));
		}

		function MemoryRow({ item, t }) {
			const [expanded, setExpanded] = useState(false);
			const Chevron = expanded ? IconChevronUpOutlineRegular : IconChevronDownOutlineRegular;
			const source = item.file ? t('saved') + ' · ' + item.file : t('automatic') + ' · AUTO_MEMORY.md';
			const label = item.key + ' · ' + item.text;
			const summary = h('span', {
				'data-row-part': 'content',
				style: expanded ? { whiteSpace: 'normal', overflowWrap: 'anywhere' } : undefined,
			}, item.key, !expanded && h('span', { style: muted }, ' · ', item.text));
			return h(Fragment, null,
				h('div', { 'data-session-panel-row': '' },
					h('button', {
						type: 'button', 'data-row-part': 'body', 'aria-expanded': expanded,
						title: label + '\n' + source, 'aria-label': label, onClick: () => setExpanded(value => !value),
						style: expanded ? { height: 'auto', minHeight: 28 } : undefined,
					}, icon(item.file ? IconListPenOutlineRegular : IconSparkleRegular), summary),
					h('span', { 'data-row-part': 'trailing', 'aria-hidden': true, style: { pointerEvents: 'none' } },
						h(Chevron, { size: 14 }))),
				expanded && h('div', { style: detail }, item.text,
					h('div', { style: { color: 'var(--dsw-alias-label-tertiary)', marginTop: 3 } }, source)));
		}

		function FolderPath({ directory, t }) {
			const { copied, onCopy } = useClipboardCopy(directory);
			return h('div', { role: 'status', style: detail }, t('unavailable'),
				h('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
					h('input', {
						readOnly: true, value: directory, title: directory, 'aria-label': t('path'),
						onFocus: event => event.target.select(),
						style: { flex: 1, minWidth: 0, font: 'inherit', color: 'inherit', background: 'transparent', border: 0 },
					}),
					h('button', {
						type: 'button', onClick: onCopy,
						style: { cursor: 'pointer', font: 'inherit', color: 'inherit', background: 'transparent', border: 0, padding: '4px 0' },
					}, t(copied ? 'copied' : 'copy'))));
		}

		function CountSelect({ count, onChange, t }) {
			return h('span', { 'data-row-part': 'trailing' },
				h('select', {
					value: count, onChange, 'aria-label': t('choose'),
					style: { ...muted, cursor: 'pointer', background: 'transparent', border: 0, fontFamily: 'inherit', minHeight: 24 },
				}, counts.map(n => h('option', { key: n, value: n }, t('count', { count: n })))));
		}

		function Memories({ sessionId, running, t }) {
			const [count, setCount] = useState(savedCount);
			const [folder, setFolder] = useState({});
			const opening = useRef(null);
			useEffect(() => () => opening.current?.abort(), [sessionId]);
			const url = 'api/project-memory/recent?sessionId=' + encodeURIComponent(sessionId);
			const [data, retry] = useRecentMemories(count ? url + '&count=' + count : url, running);
			if (!data || data.hidden) return null;

			function chooseCount(event) {
				const selected = Number(event.target.value);
				const override = selected === data.defaultCount ? undefined : selected;
				setCount(override);
				try {
					if (override) localStorage.setItem(preference, String(override));
					else localStorage.removeItem(preference);
				} catch { /* Keep the selection for this mount when persistence is unavailable. */ }
			}

			async function openFolder() {
				opening.current?.abort();
				const controller = new AbortController();
				opening.current = controller;
				const { signal } = controller;
				setFolder({ busy: true });
				try {
					const response = await fetch(url, {
						method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal,
					});
					if (!response.ok) throw new Error();
					const result = await response.json();
					if (!signal.aborted) setFolder(result);
				} catch {
					if (!signal.aborted) setFolder({ failed: true });
				} finally {
					if (opening.current === controller) opening.current = null;
				}
			}

			return h(Fragment, null,
				data.items?.map(item => h(MemoryRow, {
					// A Markdown heading can label several distinct bullets.
					key: item.file ? JSON.stringify([item.key, item.text]) : item.key, item, t,
				})),
				(data.failed || data.partial) && h('div', { 'data-session-panel-row': '' },
					h('button', { type: 'button', 'data-row-part': 'body', onClick: retry, style: muted },
						t(data.failed ? 'failed' : 'partial'), ' · ', t('retry'))),
				!data.failed && !data.items.length && h('div', { 'data-session-panel-row': '', style: muted, role: 'status' },
					t(data.pending ? 'pending' : 'empty')),
				h('div', { 'data-session-panel-row': '' },
					h('button', { type: 'button', 'data-row-part': 'body', onClick: openFolder, disabled: folder.busy, style: muted },
						icon(IconFolderOpenOutlineRegular),
						h('span', { 'data-row-part': 'content' }, t(folder.busy ? 'opening' : 'open'))),
					!data.failed && h(CountSelect, { count: count ?? data.defaultCount, onChange: chooseCount, t })),
				folder.failed && h('div', { role: 'alert', style: detail }, t('openFailed')),
				folder.directory && h(FolderPath, { directory: folder.directory, t }));
		}

		// One status reader per mounted conversation. Turn footers subscribe to a
		// boolean so even a long history needs no per-turn network requests.
		const summaries = new Map();
		const listeners = new Set();
		function subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		}
		function publishSummaries(id, turns) {
			if (turns.size) summaries.set(id, turns);
			else summaries.delete(id);
			for (const listener of listeners) listener();
		}
		function Summary(props) {
			const updated = useSyncExternalStore(subscribe, () => summaries.get(props.sessionId)?.has(props.turn.turn) ?? false);
			if (!updated || props.turn.end?.data?.reason?.kind !== 'completed') return null;
			return h('div', { style: { ...muted, paddingBlock: 6 } }, props.t('summary'));
		}

		const labels = { automatic: 'automaticUpdate', promoted: 'promoted', saved: 'savedUpdate', expired: 'expired' };
		function UpdateStatus({ sessionId, cwd, running, t }) {
			const [latest, setLatest] = useState(null);
			const seen = useRef({});
			useEffect(() => () => publishSummaries(sessionId, new Set()), [sessionId]);
			useEffect(() => {
				if (!latest) return;
				const timer = setTimeout(() => setLatest(null), 10000);
				return () => clearTimeout(timer);
			}, [latest]);
			useEffect(() => {
				const controller = new AbortController();
				const { signal } = controller;
				let timer, loading = false, failures = 0;
				async function refresh() {
					if (document.hidden || loading) return;
					loading = true;
					clearTimeout(timer);
					try {
						const url = 'api/project-memory/recent?updates=1&sessionId=' + encodeURIComponent(sessionId);
						const response = await fetch(url, { signal, cache: 'no-store' });
						if ([400, 401, 403, 404].includes(response.status)) return;
						if (!response.ok) throw new Error();
						const { updates, scope, pending, enabled, now = Date.now() } = await response.json();
						if (signal.aborted) return;
						const last = updates.at(-1);
						// A cwd change refreshes the status, but only the Host can
						// determine whether that change crossed a project boundary.
						if (scope !== seen.current.scope || last?.at !== seen.current.at) {
							const since = scope === seen.current.scope ? seen.current.at ?? 0 : 0;
							const fresh = updates.filter(item => item.at > since && now - item.at < 60000);
							setLatest(fresh.length ? [...new Set(fresh.flatMap(item => item.changes))] : null);
							seen.current = { scope, at: last?.at };
							publishSummaries(sessionId, new Set(updates.filter(item => item.changes.includes('saved')).map(item => item.turn)));
						}
						failures = 0;
						if (enabled && (running || pending)) timer = setTimeout(refresh, pending ? 750 : 2000);
					} catch {
						// The first poll after a completed turn may fail before we learn
						// that extraction is pending. Retry that request too.
						if (!signal.aborted && failures < 5) timer = setTimeout(refresh, Math.min(750 * 2 ** failures++, 6000));
					} finally {
						loading = false;
					}
				}
				refresh();
				document.addEventListener('visibilitychange', refresh);
				return () => {
					controller.abort();
					clearTimeout(timer);
					document.removeEventListener('visibilitychange', refresh);
				};
			}, [sessionId, cwd, running]);
			const details = latest?.filter(kind => Object.hasOwn(labels, kind)).map(kind => t(labels[kind])).join(' ');
			return latest && h('div', {
				role: 'status', 'aria-live': 'polite', style: { ...muted, padding: '6px 12px' },
			}, h('strong', null, t('updated')), details && ' · ', details);
		}

		function Dock(props) {
			const cwd = props.useProjection('workingDirectory');
			const running = props.useSession(state => state.running);
			return h(UpdateStatus, { key: props.sessionId, sessionId: props.sessionId, cwd, running, t: props.t });
		}

		function Section({ sessionId, useProjection, useSession, t }) {
			const cwd = useProjection('workingDirectory');
			const running = useSession(state => state.running);
			// Reset the old project's contents and cancel its reads before displaying another one.
			return h(Memories, { key: JSON.stringify([sessionId, cwd]), sessionId, running, t });
		}

		return {
			inject: ['slots', 'locale'],
			apply(ctx) {
				ctx.effect(() => ctx.locale.register(namespace, dictionaries), 'project-memory.locale');
				const t = ctx.locale.bind(namespace);
				ctx.slots.inject(slot, () => ctx.slots.register({
					name: slot, id: 'project-memory', order: 350, label: () => t('title'), locale: namespace,
				}, Section));
				for (const [name, component] of [['conversation.input.dock', Dock], ['conversation.chat.turnTail', Summary]]) {
					ctx.slots.inject(name, () => ctx.slots.register({
						name, id: 'project-memory-update', order: 1000, locale: namespace,
					}, component));
				}
			},
		};
	},
});
