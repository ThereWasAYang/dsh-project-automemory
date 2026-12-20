/** DSH loads this browser entry as one factory. Use the shell's React,
 * localized slots, icon sprite, form contract and light/dark theme tokens. */
window.__ModuleLoader__.load({
	id: 'dsh-project-automemory',
	factory(require) {
		const { createElement: h, Fragment, useEffect, useId, useRef, useState, useSyncExternalStore } = require('react');
		const {
			IconChevronDownOutlineRegular: Down, IconChevronRightOutlineRegular: Right,
			IconChevronLeftOutlineRegular: Left, IconChevronUpOutlineRegular: Up,
			IconFolderOpenOutlineRegular: Folder, IconListPenOutlineRegular: Index, IconSparkleRegular: Auto,
			IconCopyOutlineRegular: Copy, IconTrashOutlineRegular: Trash, IconRefreshOutlineRegular: Refresh,
			IconCheckOutlineRegular: Check, IconCloseOutlineRegular: Close, IconWarningTriangleOutlineRegular: Warning,
			SettingsForm, useClipboardCopy,
		} = require('@deepseek-ai/dsh-client-ui-primitives/client');

		const slot = 'conversation.session.panel.section';
		const namespace = 'projectMemory';
		const preference = 'dsh.projectMemory.recentCount.v1';
		const counts = Array.from({ length: 20 }, (_, i) => i + 1);
		const messages = {
			title: ['项目记忆', 'Project memory'],
			saved: ['主动记忆', 'Explicit'],
			automatic: ['自动提取', 'Automatic'],
			empty: ['暂无项目记忆', 'No project memories yet'],
			pending: ['正在提取记忆…', 'Extracting memories…'],
			refresh: ['刷新项目记忆', 'Refresh project memory'],
			refreshing: ['正在刷新…', 'Refreshing…'],
			refreshed: ['已刷新', 'Refreshed'],
			reconnecting: ['刷新失败，暂时显示上次读取的内容。', 'Refresh failed. Showing the last successful read.'],
			count: ['每页 {count} 条', '{count} per page'],
			choose: ['设置每页显示条数', 'Notes per page'],
			showing: ['显示 {shown} / {total} 条', 'Showing {shown} of {total}'],
			explicitCount: ['主动 {count}', 'Explicit {count}'],
			autoCount: ['自动 {count}', 'Auto {count}'],
			previous: ['上一页', 'Previous page'],
			next: ['下一页', 'Next page'],
			current: ['当前上下文', 'Current context'],
			preview: ['下轮预计用量', 'Next context estimate'],
			storage: ['自动记忆容量', 'Automatic storage'],
			memoryFiles: ['上下文文件', 'Context files'],
			extractionStats: ['记忆提取统计', 'Extraction usage'],
			requestCount: ['{count} 次调用', '{count} calls'],
			oneRequest: ['1 次调用', '1 call'],
			thisSession: ['本会话', 'This session'],
			modelCalls: ['辅助模型调用次数', 'Model calls'],
			inputTokens: ['输入 Token', 'Input tokens'],
			hitTokens: ['缓存命中 Token', 'Cached input tokens'],
			hitRate: ['缓存命中率', 'Cache hit rate'],
			outputTokens: ['输出 Token', 'Output tokens'],
			noData: ['暂无数据', 'No data yet'],
			statsHint: ['含提取、语义检查和重试。命中率按输入量加权。重载插件后清零。', 'Includes reviews and retries. Hit rate is weighted by input tokens. Resets on plugin reload.'],
			usagePending: ['请求进行中，结束后更新 Token 用量。', 'Request in progress. Token counts update when it ends.'],
			missingUsage: ['统计不完整。命中率仅计入同时报告输入和缓存命中的请求。', 'Partial data. The rate only includes calls with both input and cache data.'],
			rateHint: ['累计命中 Token ÷ 对应请求的累计输入 Token', 'Total cache reads divided by input tokens for the same calls'],
			files: ['{count} 个文件', '{count} files'],
			noFiles: ['仅有提示或主题目录，未载入文件正文。', 'Only guidance or topic paths. No file contents loaded.'],
			truncated: ['部分载入', 'Partial'],
			omitted: ['预算不足，未载入', 'Omitted from budget'],
			refreshHint: ['文件已更改或尚未载入。下一轮会刷新上下文。', 'The next turn will load the latest files.'],
			autoSession: ['本会话自动提取', 'Auto-extract in this session'],
			paused: ['本会话已暂停提取', 'Paused in this session'],
			pauseHint: ['暂停本会话后，已有记忆仍可读取。', 'Pausing leaves saved notes available.'],
			resumeHint: ['仍可读取已有记忆。重新开启后从下一轮恢复提取。', 'Saved notes remain available. Turn this on to resume extraction from the next turn.'],
			off: ['自动提取已关闭', 'Automatic extraction is off'],
			'loading-off': ['上下文预算为 0，加载和自动提取已关闭。', 'A zero context budget disables loading and extraction.'],
			'loading-will-stop': ['上下文预算为 0，保存后将关闭记忆加载和自动提取。', 'Saving a zero context budget will disable memory loading and extraction.'],
			'capacity-too-small': ['文件上限放不下一条记忆，保存后将停用自动提取。', 'The file limit cannot fit a note. Saving will disable extraction.'],
			capacity: ['文件上限放不下一条记忆，自动提取已停用。', 'The storage limit cannot fit a note. Extraction is off.'],
			configHint: ['可在插件详情的「配置」中调整。', 'Change this in the plugin configuration.'],
			promote: ['转存到索引', 'Move to index'],
			promoteHint: ['转存到 {file}，保留关联详情', 'Move to {file} and keep its details'],
			moved: ['已转存到 {file}', 'Moved to {file}'],
			remove: ['删除', 'Delete'],
			confirm: ['确认删除', 'Confirm delete'],
			ask: ['从 {file} 删除这条记忆？', 'Delete this note from {file}?'],
			removeTopic: ['未被引用且未经修改的关联详情也会一并清理。', 'An unchanged, unreferenced generated detail will also be removed.'],
			cancel: ['取消', 'Cancel'],
			deleted: ['已删除该条记忆', 'Note deleted'],
			protected: ['包含注释或复杂排版，请打开目录后编辑原文件。', 'This note has annotations or complex formatting. Edit it in the original file.'],
			more: ['查看详情', 'View details'],
			less: ['收起详情', 'Hide details'],
			copyItem: ['复制', 'Copy'],
			open: ['打开记忆目录', 'Open memory folder'],
			opening: ['正在打开…', 'Opening…'],
			path: ['项目记忆目录', 'Project memory folder'],
			unavailable: ['无法直接打开，可复制目录路径', 'Copy the folder path to open it locally.'],
			copy: ['复制路径', 'Copy path'],
			copied: ['已复制', 'Copied'],
			failed: ['无法读取项目记忆', 'Could not read project memories'],
			retry: ['重试', 'Retry'],
			openFailed: ['无法打开记忆目录', 'Could not open the memory folder'],
			actionFailed: ['操作未完成，请刷新后重试。', 'Could not complete the action. Refresh and try again.'],
			stale: ['记忆已变化，请刷新核对后再操作。', 'Memory has changed. Refresh and check the latest notes.'],
			'auto-invalid': ['无法解析 AUTO_MEMORY.md。请先备份，检查首行标记和条目格式。', 'Cannot parse AUTO_MEMORY.md. Back it up, then check the header and note format.'],
			'auto-large': ['自动记忆超过上限，请备份后精简文件或提高容量。', 'Automatic storage exceeded. Back up and shorten the file or raise its limit.'],
			'index-large': ['索引超过单文件上限。请精简索引，或在配置中提高上限。', 'Index too large. Shorten it or increase the source file limit.'],
			'index-invalid': ['索引不可读，请检查文件权限、链接和 UTF-8 编码。', 'Cannot read the index. Check permissions, links and UTF-8 encoding.'],
			'index-format': ['未转存。请检查索引末尾是否有未闭合的代码块、注释或含敏感信息的标题。', 'Could not move the note. Check the end of the index for an open code fence, comment or a sensitive heading.'],
			'index-full': ['转存会超过索引读取上限，原记忆已保留。', 'The index would exceed its size limit. The note was kept.'],
			'topic-missing': ['关联详情已移动或删除，请核对原文件。', 'The linked topic has moved or been removed. Check the original file.'],
			'topic-large': ['详情已超出预览上限，请在记忆目录查看。', 'This detail is too large to preview. Open the memory folder.'],
			'context-limit': ['上次检查超出输入预算，未提取新记忆。可精简索引或选用更大上下文的模型。', 'Review input was too large. No new notes were extracted. Shorten the index or choose a larger context window.'],
			timeout: ['上次提取超时，请检查模型连接或增加提取超时。', 'Extraction timed out. Check the model connection or increase the timeout.'],
			model: ['提取模型调用失败，请核对提供商、模型和连接。', 'Review request failed. Check your provider, model and connection.'],
			'route-incomplete': ['独立模型配置不完整。请补全提供商和模型 ID，或关闭独立模型。', 'Incomplete dedicated model. Choose both a provider and a model ID or turn off the dedicated model.'],
			'route-missing': ['所选模型已不可用。请在「设置 → 模型」核对配置，或在插件中重新选择、关闭独立模型。', 'The selected model is unavailable. Check Settings → Models, choose another model or turn off the dedicated model.'],
			'catalog-failed': ['无法读取模型目录。已保留原配置，请重试。', 'Could not load the model catalog. Your settings are unchanged. Try again.'],
			catalogSkipped: ['无法读取模型目录，已跳过本次提取。请在「设置 → 模型」检查提供商。', 'Extraction skipped because the model catalog was unavailable. Check the provider in Settings → Models.'],
			response: ['上次提取结果未通过校验，已跳过写入。', 'The last extraction did not pass validation. Nothing was written.'],
			read: ['上次读取失败，请检查记忆文件后刷新。', 'Last read failed. Check the files and refresh.'],
			write: ['上次写入失败，请检查目录权限和文件状态。', 'Last write failed. Check folder permissions and file status.'],
			updated: ['项目记忆已更新', 'Project memory updated'],
			added: ['已新增自动记忆。', 'Added automatic notes.'],
			automaticUpdate: ['已替换冲突的自动记忆。', 'Replaced conflicting automatic notes.'],
			promoted: ['已按主动记忆清除冲突的自动记忆。', 'Removed automatic notes that conflicted with explicit notes.'],
			savedUpdate: ['最新的主动记忆已替换旧条目。', 'The latest explicit note replaced an earlier one.'],
			expired: ['已清理失效的自动记忆。', 'Removed obsolete automatic notes.'],
			summary: ['项目记忆已更新。最新的主动记忆已替换冲突的旧条目。', 'Project memory updated. The latest explicit note replaced the conflicting earlier note.'],
			undo: ['撤销', 'Undo'],
			undoLast: ['撤销最近一次自动更新', 'Undo last automatic update'],
			undone: ['已撤销最近一次自动更新', 'Last automatic update undone'],
			dismiss: ['关闭更新提示', 'Dismiss update'],
			keys: ['涉及主题', 'Affected topics'],
			moreKeys: ['等 {count} 个主题', '{count} topics in total'],
			configSummary: ['管理自动提取、模型、容量和项目索引。', 'Manage extraction, models, budgets and the project index.'],
			loading: ['正在读取配置…', 'Loading configuration…'],
			configUnavailable: ['当前宿主未提供此配置。请检查插件是否已启用。', 'Configuration is unavailable. Check that the plugin is enabled.'],
			readOnly: ['当前配置为只读。', 'This configuration is read-only.'],
			save: ['保存更改', 'Save changes'],
			saving: ['正在保存…', 'Saving…'],
			applied: ['配置已生效', 'Changes applied'],
			saveFailed: ['保存失败，请检查输入并重试。', 'Could not save. Check the fields and try again.'],
			discard: ['放弃修改', 'Discard changes'],
			reset: ['恢复默认值', 'Reset to inherited values'],
			configStale: ['其他窗口已更改配置，请放弃当前修改后重新核对。', 'Another window updated this configuration. Discard your draft and check the new values.'],
			privacy: ['自动提取与隐私', 'Extraction and privacy'],
			separateModel: ['记忆提取使用独立模型', 'Use a dedicated model for extraction'],
			followSession: ['自动提取和语义检查跟随各会话的提供商和模型。', 'Extraction and review use each session’s provider and model.'],
			separateHelp: ['所有会话共用，不更改默认模型或会话模型。', 'All sessions share this choice. DSH defaults and chat models stay unchanged.'],
			routeHint: ['提取时会将问答片段、记忆等发送给「{provider}」，可能与会话提供商不同。', 'Extraction sends conversation excerpts and notes to {provider}. This may differ from the chat provider.'],
			catalogLoading: ['正在读取可用模型…', 'Loading available models…'],
			catalogEmpty: ['没有可选模型。请前往「设置 → 模型」配置后重试，或关闭独立模型。', 'No models available. Configure a model in Settings → Models and retry, or turn off the dedicated model.'],
			catalogPartial: ['部分提供商加载失败。可以重试，或选择已加载的模型。', 'Some providers could not load. Retry or choose an available model.'],
			routeRemoved: ['原选择已不可用。请前往「设置 → 模型」检查、重新选择或关闭独立模型。', 'Your previous selection is unavailable. Check Settings → Models, choose again or turn off the dedicated model.'],
			incompleteRemoved: ['原提供商已不可用，且缺少模型 ID。请在「设置 → 模型」检查后补全两项，或关闭独立模型。', 'The previous provider is unavailable and the model ID is missing. Check Settings → Models, choose both or turn off the dedicated model.'],
			chooseProvider: ['选择提供商', 'Choose a provider'],
			chooseModel: ['选择模型 ID', 'Choose a model ID'],
			chooseProviderFirst: ['请先选择提供商', 'Choose a provider first'],
			unlisted: ['{id}（不可用）', '{id} (unavailable)'],
			autoExtract: ['自动提取与检查', 'Automatic extraction and review'],
			autoHelp: ['任务完成或索引更新后，可能额外调用模型并产生费用。关闭后保留已有记忆。', 'Review after turns or index edits may incur model charges. Existing notes remain available when disabled.'],
			extractToolTrace: ['工具验证轨迹摘要', 'Verification summaries'],
			traceHelp: ['最多附带 2 KiB 的测试、构建和静态检查摘要。可能包含命令和相对路径。', 'Include up to 2 KiB of filtered test, build and lint results. May contain commands and relative paths.'],
			extractProvider: ['提供商', 'Provider'],
			extractModel: ['模型 ID', 'Model ID'],
			autoExtractTimeoutMs: ['提取超时', 'Review timeout'],
			timeoutHelp: ['普通模型最多等待 {seconds} 秒，推理模型最多等待 {reasoning} 秒。', 'Wait up to {seconds} s for standard models and {reasoning} s for reasoning models.'],
			budgets: ['容量与显示', 'Storage and display'],
			maxBytes: ['上下文预算', 'Context budget'],
			maxSourceBytes: ['单文件读取上限', 'Per-file read limit'],
			maxAutoMemoryBytes: ['自动记忆上限', 'Automatic file limit'],
			recentMemoryCount: ['面板默认显示', 'Default page size'],
			bytes: ['字节', 'bytes'],
			ms: ['毫秒', 'ms'],
			notes: ['条', 'notes'],
			pageHint: ['1–20 条，可在会话面板单独调整。', '1–20. The Session panel can override this.'],
			budgetHelp: ['自动记忆受单文件上限约束，实际可用 {size}。上下文设为 0 会停用加载和提取。', 'The per-file limit caps automatic storage at {size}. A zero context budget disables loading and extraction.'],
			location: ['项目与文件', 'Project and files'],
			projectRootMarkers: ['项目根标记', 'Project root markers'],
			markersHelp: ['每行一个文件或目录名。修改后可能切换到另一份项目记忆。', 'One filename or folder name per line. Changes may select a different project memory.'],
			indexFile: ['主动记忆索引', 'Index filename'],
			indexHelp: ['只填顶层 .md 文件名。修改后不会搬迁已有内容。', 'A top-level .md filename. Existing files are not moved.'],
			invalidName: ['请输入有效名称，不能包含路径或保留名称。', 'Use a valid name without paths or reserved filenames.'],
			positiveBytes: ['请填写大于 0 的整数字节数。', 'Enter a positive whole number of bytes.'],
			nonnegativeBytes: ['请填写 0 或正整数，填 0 可关闭加载。', 'Enter a positive whole number, or 0 to disable loading.'],
			bytesTooLarge: ['字节数过大，最多支持 9,007,199,254,740,991 字节。', 'The maximum is 9,007,199,254,740,991 bytes.'],
			range: ['请输入 {min} 到 {max} 之间的整数。', 'Enter an integer between {min} and {max}.'],
		};
		const dictionaries = Object.fromEntries(['zh', 'en'].map((lang, i) =>
			[lang, Object.fromEntries(Object.entries(messages).map(([key, text]) => [key, text[i]]))]));


		const styles = `
.dpm {
  --ink: var(--dsw-alias-label-primary, #20242b);
  --sub: var(--dsw-alias-label-secondary, #545e6c);
  --dim: color-mix(in srgb, var(--dsw-alias-label-tertiary, #6b7280) 76%, var(--ink));
  --accent: var(--dsw-alias-state-business-primary, #4569ea);
  --line: var(--dsw-alias-border-l2, #e2e5eb);
  --soft: var(--dsw-alias-bg-module-platform, #f4f6f9);
  --base: var(--dsw-alias-bg-layer-1, #fff);
  --danger: var(--dsw-alias-state-error-primary, #c33939);
  --success: var(--dsw-alias-state-success-primary, #19875d);
  color:var(--ink); font:inherit; font-size:13px; line-height:1.5; min-width:0;
  overflow-wrap:anywhere; container-type:inline-size;
}
.dpm * { box-sizing:border-box; }
.dpm .row { display:flex; align-items:center; gap:6px; min-width:0; }
.dpm .spread { justify-content:space-between; }
.dpm .wrap { flex-wrap:wrap; }
.dpm .dim { color:var(--dim); font-size:12px; }
.dpm .quiet { color:var(--sub); font-size:12px; }
.dpm .action,.dpm .disclosure,.dpm .toggle {
  display:inline-flex; align-items:center; justify-content:center; gap:4px; min-height:26px; min-width:0;
  appearance:none; border:0; padding:3px 6px; background:transparent; border-radius:6px; color:var(--sub);
  cursor:pointer; font:inherit; font-size:12px; text-align:start;
}
.dpm .action svg,.dpm .disclosure svg { flex-shrink:0; }
.dpm .ico { min-width:26px; padding:4px; }
.dpm .disclosure { width:100%; justify-content:space-between; }
.dpm .action:hover,.dpm .disclosure:hover { background:color-mix(in srgb, var(--ink) 6%, transparent); color:var(--ink); }
.dpm button:disabled { opacity:.5; cursor:default; }
.dpm :is(button,select,input,textarea):focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
.dpm .accent { color:color-mix(in srgb, var(--accent) 84%, var(--ink)); }
.dpm .danger { color:color-mix(in srgb, var(--danger) 80%, var(--ink)); }
.dpm .danger:hover { color:var(--danger); background:color-mix(in srgb, var(--danger) 9%, transparent); }
.dpm .confirm,.dpm .confirm:hover { color:white; background:color-mix(in srgb, var(--danger) 80%, black); padding-inline:9px; }
.dpm .toggle { width:32px; min-height:19px; height:19px; flex:none; padding:2px; border-radius:12px;
  background:color-mix(in srgb, var(--sub) 36%, transparent); justify-content:flex-start; }
.dpm .toggle[aria-checked=true] { background:var(--accent); justify-content:flex-end; }
.dpm .toggle::before { content:""; width:15px; height:15px; background:white; border-radius:50%; box-shadow:0 1px 3px #0002; }
.dpm .status-line { padding:2px 0 6px 6px; }
.dpm .status-line .toggle { margin-inline-start:auto; }
.dpm .metrics { background:var(--soft); border-radius:9px; padding:8px 10px; margin:1px 2px 8px; font-variant-numeric:tabular-nums; }
.dpm .metric-title { font-size:12px; color:var(--sub); }
.dpm .meter { height:4px; background:color-mix(in srgb, var(--ink) 9%, transparent); border-radius:6px; overflow:hidden; margin-top:5px; }
.dpm .meter span { height:100%; display:block; border-radius:inherit; background:var(--accent); }
.dpm .meter span.high { background:var(--dsw-alias-state-warn-primary,#ce8208); }
.dpm .meter span.full { background:var(--danger); }
.dpm .files { margin:5px -5px -3px; }
.dpm .file-list { margin:5px 0 2px; padding:6px 0 0; border-top:1px solid var(--line); }
.dpm .file-list div { padding:2px 0; }
.dpm .usage { margin:5px -5px -3px; padding-top:4px; border-top:1px solid var(--line); }
.dpm .usage:first-child { border:0; padding-top:0; margin-top:-3px; }
.dpm .usage dl { display:grid; grid-template-columns:minmax(0,1fr) fit-content(55%); gap:4px 12px; margin:5px 0; }
.dpm .usage dd { margin:0; font-weight:550; color:var(--ink); text-align:end; }
.dpm .usage dd.accent { color:color-mix(in srgb, var(--accent) 78%, var(--ink)); font-weight:600; }
.dpm .usage-body { padding:0 5px 4px; }
.dpm .usage .notice { margin-inline:0; }
.dpm .list-head { margin:0 6px 4px; font-variant-numeric:tabular-nums; }
.dpm .note { margin-block:1px; border-radius:8px; }
.dpm .note[data-expanded] { background:var(--soft); }
.dpm .note-label { font-weight:500; line-height:19px; }
.dpm .note [data-row-part=body] { min-height:42px; height:auto; }
.dpm .note [data-row-part=content] { display:block; }
.dpm .note .line { display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.dpm .note[data-expanded] .line { white-space:normal; }
.dpm .note .note-detail { padding:0 8px 8px 30px; user-select:text; }
.dpm .note-text { white-space:pre-wrap; color:var(--sub); font-size:13px; line-height:1.65; }
.dpm .note-source { margin-top:5px; }
.dpm .note .actions { gap:1px; margin:5px 0 0 -5px; }
.dpm .note .confirm-box { margin-top:6px; border-inline-start:2px solid var(--danger); padding-inline-start:8px; }
.dpm .topic { max-height:210px; overflow:auto; white-space:pre-wrap; margin:7px 0; padding:8px;
  font:inherit; font-size:12px; border:1px solid var(--line); border-radius:6px; background:var(--base); user-select:text; }
.dpm .notice { margin:4px 2px; padding:7px 9px; font-size:12px; border-radius:7px; background:var(--soft); color:var(--sub); }
.dpm .notice[data-issue] { display:flex; align-items:flex-start; gap:6px; background:color-mix(in srgb, var(--dsw-alias-state-warn-primary,#ce8208) 10%, transparent); }
.dpm .notice svg { color:var(--dsw-alias-state-warn-label,#ad700c); flex:none; margin-top:2px; }
.dpm .pagination { justify-content:center; margin-block:3px; }
.dpm .tools { padding-top:4px; margin-top:5px; border-top:1px solid var(--line); }
.dpm select,.dpm .path { border:0; background:transparent; color:var(--sub); min-width:0; font:inherit; font-size:12px; padding:4px 3px; }
.dpm select { cursor:pointer; }
.dpm option { color:var(--ink); background:var(--base); }
.dpm .path { flex:1; }
.dpm .banner { margin:5px 6px; padding:6px 8px; border-radius:10px; border:1px solid var(--line);
  background:var(--base); display:flex; align-items:center; gap:5px; flex-wrap:wrap; }
.dpm .banner .lead { justify-content:flex-start; flex:1 1 150px; gap:7px; color:var(--ink); }
.dpm .banner .lead strong { font-weight:550; }
.dpm .banner .lead svg:first-child { color:var(--accent); }
.dpm .topics { display:flex; gap:5px; flex-wrap:wrap; width:100%; padding:2px 6px 6px 29px; align-items:center; }
.dpm .topic-key { border-radius:5px; background:var(--soft); padding:2px 6px; font-size:12px; }
.dpm .settings-group { margin:0; padding:18px 0; border:0; border-bottom:1px solid var(--line); min-width:0; }
.dpm .settings-group h3 { font-size:14px; margin:0 0 12px; font-weight:600; }
.dpm .fields { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:14px 18px; align-items:start; }
.dpm .field { display:flex; flex-direction:column; align-items:stretch; gap:5px; min-width:0; }
.dpm .field-name { color:var(--ink); font-size:13px; font-weight:500; }
.dpm .textbox { padding:0 10px; min-height:35px; background:var(--base); border:1px solid var(--dsw-alias-border-l3, var(--line)); border-radius:8px; }
.dpm .textbox:focus-within { border-color:var(--accent); box-shadow:0 0 0 2px color-mix(in srgb, var(--accent) 12%, transparent); }
.dpm .textbox[data-invalid] { border-color:var(--danger); }
.dpm .textbox input,.dpm .textbox textarea { font:inherit; flex:1; color:var(--ink); border:0; margin:0; padding:6px 0; min-width:0;
  width:100%; background:transparent; font-variant-numeric:tabular-nums; outline:none; }
.dpm .textbox textarea { resize:vertical; min-height:33px; }
.dpm .textbox select { width:100%; padding:6px 0; font:inherit; color:var(--ink); text-overflow:ellipsis; }
.dpm .textbox select:disabled { color:var(--dim); cursor:default; }
.dpm .model-picker { padding:12px; background:var(--soft); border-radius:10px; row-gap:9px; }
.dpm .model-picker .notice { margin:0; flex:1 1 240px; }
.dpm .model-picker .notice + .row { margin-top:6px; }
.dpm .model-picker [aria-disabled=true] { cursor:progress; opacity:.65; }
.dpm .model-picker .field { gap:4px; }
.dpm .wide { grid-column:1 / -1; }
.dpm .toggle-line { display:flex; gap:18px; align-items:center; justify-content:space-between; }
.dpm > div:has(> .settings-actions) { display:grid; grid-template-columns:minmax(0,1fr) auto; column-gap:12px; align-items:center; }
.dpm > div:has(> .settings-actions) > * { grid-column:1 / -1; }
.dpm > div > .settings-actions { grid-column:1; padding-top:16px; justify-content:flex-end; }
.dpm > div > .settings-actions + div { grid-column:2; }
.dpm .settings-actions [role=status] { margin-inline-end:auto; color:color-mix(in srgb, var(--success) 65%, var(--ink)); }
@container (max-width:460px) { .dpm .fields { grid-template-columns:minmax(0,1fr); gap:12px; } }
@media (pointer:coarse) { .dpm .action,.dpm .disclosure { min-height:34px; } .dpm .toggle { position:relative; } .dpm .toggle::after { content:""; position:absolute; inset:-8px -3px; } }
`;
		// React 19 shares one stylesheet per document across the three slots.
		const style = () => h('style', { href: 'dsh-project-automemory', precedence: 'plugin' }, styles);
		const glyph = (Component, size = 15) => h(Component, { size, 'aria-hidden': true });
		function button(text, onClick, { icon, compact, className = '', ...props } = {}) {
			return h('button', {
				type: 'button', className: 'action ' + (compact ? 'ico ' : '') + className, onClick,
				...(compact ? { title: text, 'aria-label': text } : {}), ...props,
			}, icon && glyph(icon), !compact && text);
		}
		function toggle(label, checked, onClick, disabled, hint, descriptionId) {
			return h('button', {
				type: 'button', role: 'switch', 'aria-label': label, 'aria-checked': checked, title: hint,
				'aria-describedby': descriptionId, className: 'toggle', disabled, onClick,
			});
		}
		function size(bytes) {
			if (bytes < 1024) return bytes + ' B';
			const unit = bytes < 1048576 ? 1024 : 1048576;
			return Number((bytes / unit).toFixed(1)) + (unit === 1024 ? ' KiB' : ' MiB');
		}


		// Keep the panel and dock consistent even if the Session is idle.
		const refreshers = new Map();
		function subscribeRefresh(sessionId, fn) {
			const readers = refreshers.get(sessionId) ?? new Set();
			readers.add(fn);
			refreshers.set(sessionId, readers);
			return () => {
				readers.delete(fn);
				if (!readers.size) refreshers.delete(sessionId);
			};
		}
		function invalidate(sessionId) {
			for (const notify of refreshers.get(sessionId) ?? []) notify();
		}
		const endpoint = sessionId => 'api/project-memory/recent?manage=1&sessionId=' + encodeURIComponent(sessionId);
		function savedCount() {
			try {
				const count = Number(localStorage.getItem(preference));
				if (counts.includes(count)) return count;
			} catch { /* Optional per-client preference. */ }
		}

		function useRecentMemories(sessionId, url, running, onPage) {
			const [result, setResult] = useState(null);
			const [revision, setRevision] = useState(0);
			const requested = useRef(false);
			const refresh = () => setRevision(current => current + 1);
			function manualRefresh() {
				requested.current = true;
				setResult(previous => ({ ...previous, refreshing: true }));
				refresh();
			}
			useEffect(() => subscribeRefresh(sessionId, refresh), [sessionId]);
			useEffect(() => {
				if (!result?.refreshed) return;
				const timer = setTimeout(() => setResult(current => current === result ? { ...current, refreshed: false } : current), 1800);
				return () => clearTimeout(timer);
			}, [result]);
			useEffect(() => {
				const controller = new AbortController();
				const { signal } = controller;
				let timer, loading = false, queued = false, failures = 0;
				async function read() {
					if (document.hidden || signal.aborted) return;
					if (loading) { queued = true; return; }
					clearTimeout(timer);
					loading = true;
					try {
						const response = await fetch(url, { signal, cache: 'no-store' });
						if ([400, 401, 403, 404].includes(response.status)) {
							queued = false;
							if (!signal.aborted) setResult([401, 403].includes(response.status) ? { hidden: true } : { failed: true });
							return;
						}
						if (!response.ok) throw new Error();
						const data = await response.json();
						if (!Array.isArray(data.items) || !data.counts || !Array.isArray(data.issues)
							|| !Array.isArray(data.context?.files) || !Array.isArray(data.context?.omitted)
							|| !Array.isArray(data.context?.truncated) || !Number.isSafeInteger(data.offset)) throw new Error();
						if (signal.aborted) return;
						failures = 0;
						setResult({ ...data, refreshed: requested.current });
						requested.current = false;
						onPage(data.offset);
						if (data.pending) timer = setTimeout(read, 1000);
					} catch {
						if (signal.aborted) return;
						setResult(previous => previous?.items
							? { ...previous, disconnected: true, refreshing: false, refreshed: false } : { failed: true });
						if (failures < 5) timer = setTimeout(read, Math.min(750 * 2 ** failures++, 6000));
					} finally {
						loading = false;
						if (queued && !signal.aborted) { queued = false; void read(); }
					}
				}
				read();
				window.addEventListener('focus', read);
				document.addEventListener('visibilitychange', read);
				return () => {
					controller.abort();
					clearTimeout(timer);
					window.removeEventListener('focus', read);
					document.removeEventListener('visibilitychange', read);
				};
			}, [url, running, revision]);
			return [result, manualRefresh];
		}

		function useAction(sessionId) {
			const [state, setState] = useState({});
			const request = useRef(null);
			useEffect(() => () => request.current?.abort(), [sessionId]);
			useEffect(() => {
				if (!state.message) return;
				const timer = setTimeout(() => setState({}), 3500);
				return () => clearTimeout(timer);
			}, [state]);
			async function run(action, fields = {}, message) {
				if (request.current) return;
				const controller = new AbortController();
				const { signal } = controller;
				request.current = controller;
				setState({ busy: true, action });
				try {
					const response = await fetch(endpoint(sessionId), {
						method: 'POST', headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({ action, ...fields }), signal,
					});
					const data = await response.json();
					if (signal.aborted) return;
					if (!response.ok) {
						setState({ error: Object.hasOwn(messages, data.error) ? data.error : 'actionFailed' });
						if (response.status === 409) invalidate(sessionId);
						return;
					}
					setState({ message, directory: data.directory });
					if (!['open', 'detail'].includes(action)) invalidate(sessionId);
					return data;
				} catch {
					if (!signal.aborted) setState({ error: action === 'open' ? 'openFailed' : 'actionFailed' });
				} finally {
					if (request.current === controller) request.current = null;
				}
			}
			return [state, run, () => setState({})];
		}

		function Notice({ t, code }) {
			return h('div', { className: 'notice', role: 'alert', 'data-issue': '' }, glyph(Warning), t(code));
		}
		function FolderPath({ directory, t }) {
			const { copied, onCopy } = useClipboardCopy(directory);
			return h('div', { role: 'status', className: 'notice' }, t('unavailable'),
				h('div', { className: 'row' },
					h('input', { readOnly: true, value: directory, title: directory, className: 'path',
						'aria-label': t('path'), onFocus: event => event.target.select() }),
					button(t(copied ? 'copied' : 'copy'), onCopy, { icon: copied ? Check : Copy })));
		}
		function Meter({ label, bytes, limit }) {
			const ratio = Math.min(1, bytes / limit);
			const used = size(bytes) + ' / ' + size(limit);
			return h(Fragment, null,
				h('div', { className: 'row spread metric-title wrap' }, label,
					h('span', { title: bytes + ' / ' + limit + ' B' }, used)),
				h('div', { className: 'meter', role: 'meter', 'aria-label': label, 'aria-valuemin': 0,
					'aria-valuemax': limit, 'aria-valuenow': Math.min(bytes, limit), 'aria-valuetext': used },
					h('span', { className: ratio === 1 ? 'full' : ratio >= .85 ? 'high' : '', style: { width: ratio * 100 + '%' } })));
		}
		function ExtractionStats({ usage, t }) {
			const [expanded, setExpanded] = useState(false);
			const id = useId();
			const count = value => Number.isSafeInteger(value) ? value.toLocaleString('en-US') : t('noData');
			const rate = Number.isFinite(usage.hitRate) ? Number((usage.hitRate * 100).toFixed(1)) + '%' : t('noData');
			const summary = usage.calls === 1 ? t('oneRequest') : t('requestCount', { count: count(usage.calls) });
			return h('div', { className: 'usage' },
				h('button', { type: 'button', className: 'disclosure', 'aria-expanded': expanded,
					'aria-controls': id, onClick: () => setExpanded(!expanded) },
					h('span', { className: 'row' }, glyph(expanded ? Down : Right, 13), t('extractionStats')),
					h('span', null, expanded ? t('thisSession') : summary)),
				h('div', { id, className: 'usage-body quiet', hidden: !expanded },
					expanded && h('dl', null,
						h('dt', null, t('modelCalls')), h('dd', null, count(usage.calls)),
						h('dt', null, t('inputTokens')), h('dd', null, count(usage.inputTokens)),
						h('dt', null, t('hitTokens')), h('dd', null, count(usage.cacheReadTokens)),
						h('dt', { title: t('rateHint'), 'aria-description': t('rateHint') }, t('hitRate')), h('dd', { className: usage.hitRate != null ? 'accent' : undefined }, rate),
						h('dt', null, t('outputTokens')), h('dd', null, count(usage.outputTokens))),
					expanded && Boolean(usage.inFlight) && h('div', { role: 'status' }, t('usagePending')),
					expanded && usage.incomplete && h('div', { className: 'notice', 'data-issue': '', role: 'status' }, glyph(Warning), t('missingUsage')),
					expanded && h('div', { className: 'dim' }, t('statsHint'))));
		}
		function Usage({ data, t }) {
			const { context, autoBytes, autoLimit } = data;
			const [expanded, setExpanded] = useState(!data.totalCount && Boolean(context.files.length));
			const id = useId();
			const files = context.files;
			return h('div', { className: 'metrics' },
				context.limit > 0 && h(Meter, { label: t(context.preview ? 'preview' : 'current'), bytes: context.bytes, limit: context.limit }),
				context.limit > 0 && h('div', { className: 'files' },
					h('button', { type: 'button', className: 'disclosure', 'aria-expanded': expanded, 'aria-controls': id, onClick: () => setExpanded(!expanded) },
						h('span', { className: 'row' }, glyph(expanded ? Down : Right, 13), t('memoryFiles')),
						h('span', null, t('files', { count: files.length }))),
					h('div', { id, className: 'file-list quiet', hidden: !expanded },
						!files.length && context.limit > 0 && h('div', null, t('noFiles')),
						files.map(name => h('div', { key: name, className: 'row spread wrap' }, name,
							context.truncated.includes(name) && h('span', { className: 'dim' }, t('truncated')))),
						context.omitted.map(name => h('div', { className: 'dim', key: name }, name, ' · ', t('omitted'))),
						context.preview && h('div', { className: 'dim' }, t('refreshHint')))),
				(!context.limit || expanded || autoBytes >= autoLimit * .85) && !data.issues.some(code => code.startsWith('auto-'))
					&& h('div', { style: { marginTop: context.limit ? 9 : 0 } }, h(Meter, { bytes: autoBytes, limit: autoLimit, label: t('storage') })),
				data.extractionUsage && h(ExtractionStats, { usage: data.extractionUsage, t }));
		}


		function MemoryRow({ item, indexFile, run, busy, t, focused }) {
			const [expanded, setExpanded] = useState(focused);
			const [confirm, setConfirm] = useState(false);
			const [topic, setTopic] = useState(null);
			const restoreFocus = useRef(false);
			function cancel() {
				restoreFocus.current = true;
				setConfirm(false);
			}
			const { copied, onCopy } = useClipboardCopy(item.text);
			const source = item.file || 'AUTO_MEMORY.md';
			const id = item.id;
			const remove = () => {
				setConfirm(false);
				void run('delete', { id }, t('deleted'));
			};
			async function readTopic() {
				if (topic !== null) return setTopic(null);
				const result = await run('detail', { id });
				if (result) setTopic(result.detail);
			}
			return h('div', { className: 'note', 'data-expanded': expanded ? '' : undefined },
				h('div', { 'data-session-panel-row': '' },
					h('button', {
						type: 'button', 'data-row-part': 'body', 'aria-expanded': expanded, autoFocus: focused,
						title: item.key + '\n' + item.text + '\n' + source, 'aria-label': item.key + ' · ' + item.text,
						onClick: () => { setExpanded(!expanded); setConfirm(false); setTopic(null); },
					},
					h('span', { 'data-row-part': 'icon', className: item.file ? 'quiet' : 'accent' }, glyph(item.file ? Index : Auto, 16)),
					h('span', { 'data-row-part': 'content' },
						h('span', { className: 'line note-label' }, item.key),
						!expanded && h('span', { className: 'line quiet' }, item.text))),
					h('span', { 'data-row-part': 'trailing', 'aria-hidden': true, className: 'dim', style: { pointerEvents: 'none' } },
						glyph(expanded ? Up : Down, 14))),
				expanded && h('div', { className: 'note-detail', onKeyDown: event => {
					if (confirm && event.key === 'Escape') {
						event.preventDefault();
						event.stopPropagation();
						cancel();
					}
				} },
					h('div', { className: 'note-text' }, item.text),
					h('div', { className: 'row wrap dim note-source' }, t(item.file ? 'saved' : 'automatic'), ' · ', source),
					item.hasDetail && button(t(topic === null ? 'more' : 'less'), readTopic, { icon: topic === null ? Right : Down, disabled: busy }),
					topic !== null && h('pre', { className: 'topic', tabIndex: 0 }, topic),
					item.protected && h('div', { className: 'dim' }, t('protected')),
					confirm ? h('div', { className: 'confirm-box quiet', role: 'group', 'aria-label': t('confirm') },
						t('ask', { file: source }), item.hasDetail && h('div', { className: 'dim' }, t('removeTopic')),
						h('div', { className: 'row wrap actions' },
							button(t('cancel'), cancel, { autoFocus: true }),
							button(t('confirm'), remove, { className: 'confirm', disabled: busy })))
						: h('div', { className: 'row wrap actions' },
							button(t(copied ? 'copied' : 'copyItem'), onCopy, { icon: copied ? Check : Copy }),
							!item.file && button(t('promote'), () => run('promote', { id }, t('moved', { file: indexFile })), {
								icon: Index, title: t('promoteHint', { file: indexFile }), disabled: busy, className: 'accent',
							}),
							!item.protected && button(t('remove'), () => setConfirm(true), {
								icon: Trash, className: 'danger', disabled: busy,
								ref: node => {
									if (node && restoreFocus.current) {
										restoreFocus.current = false;
										node.focus();
									}
								},
							}))));
		}

		function Memories({ sessionId, running, t }) {
			const [count, setCount] = useState(savedCount);
			const [page, setPage] = useState({ offset: 0 });
			const [action, run, clear] = useAction(sessionId);
			const url = endpoint(sessionId) + '&offset=' + page.offset + (count ? '&count=' + count : '')
				+ (page.focus ? '&focus=' + encodeURIComponent(page.focus) : '');
			const [data, retry] = useRecentMemories(sessionId, url, running, offset => {
				if (offset !== page.offset) setPage(current => current === page ? { ...current, offset } : current);
			});
			if (!data || data.hidden) return null;
			if (data.failed) return h('div', { className: 'dpm' }, style(), h('div', { className: 'row quiet' },
				t('failed'), button(t('retry'), retry, { icon: Refresh })));
			function chooseCount(event) {
				const selected = Number(event.target.value);
				const override = selected === data.defaultCount ? undefined : selected;
				setCount(override);
				setPage({ offset: 0 });
				try {
					if (override) localStorage.setItem(preference, String(override));
					else localStorage.removeItem(preference);
				} catch { /* Keep the selection for this mount. */ }
			}
			const { items, counts: totals, totalCount, paused, disabled, pending, undo } = data;
			const pageSize = count ?? data.defaultCount;
			const start = data.offset, end = start + items.length;
			async function rowAction(action, fields, message) {
				const result = await run(action, fields, message);
				if (result?.focus) setPage({ offset: start, focus: result.focus });
				else if (result?.ok) setPage({ offset: start });
				return result;
			}
			const label = t(disabled ? 'off' : paused ? 'paused' : pending ? 'pending' : 'autoSession');
			const busy = action.busy;
			return h('div', { className: 'dpm' }, style(),
				h('div', { className: 'row wrap status-line' },
					h('span', { className: 'quiet', role: 'status' }, label),
					!disabled && toggle(t('autoSession'), !paused, () => run('pause', { paused: !paused }), busy,
						t(paused ? 'resumeHint' : 'pauseHint')),
					(data.refreshing || data.refreshed) && h('span', { role: 'status', className: 'dim' }, t(data.refreshing ? 'refreshing' : 'refreshed')),
					button(t('refresh'), () => { clear(); retry(); }, { icon: data.refreshed ? Check : Refresh, compact: true, disabled: busy || data.refreshing })),
				data.disconnected && h(Notice, { code: 'reconnecting', t }),
				disabled && h('div', { className: 'dim', style: { margin: '0 6px 7px' } },
					disabled !== 'off' && t(disabled), ' ', t('configHint')),
				paused && !disabled && h('div', { className: 'dim', style: { margin: '0 6px 7px' } }, t('resumeHint')),
				data.issues.map(code => h(Notice, { key: code, code: code === 'catalog-failed' ? 'catalogSkipped' : code, t })),
				h(Usage, { data, t }),
				h('div', { className: 'row spread wrap list-head quiet' },
					t('showing', { shown: start ? (start + 1) + '–' + end : end, total: totalCount }),
					h('span', { className: 'dim' }, t('explicitCount', { count: totals.saved }), ' · ', t('autoCount', { count: totals.automatic }))),
				action.error && h(Notice, { code: action.error, t }),
				action.message && h('div', { className: 'notice', role: 'status' }, action.message),
				!totalCount && !pending && !data.context.files.length && !data.issues.length && h('div', { className: 'notice' }, t('empty')),
				items.map(item => h(MemoryRow, { key: item.id, item, indexFile: data.indexFile, run: rowAction, busy, t, focused: item.id === page.focus })),
				totalCount > pageSize && h('div', { className: 'row pagination dim' },
					button(t('previous'), () => setPage({ offset: Math.max(0, start - pageSize) }), { compact: true, icon: Left, disabled: !start }),
					(Math.floor(start / pageSize) + 1) + ' / ' + Math.ceil(totalCount / pageSize),
					button(t('next'), () => setPage({ offset: end }), { compact: true, icon: Right, disabled: end >= totalCount })),
				undo && button(t('undoLast'), () => run('undo', { id: undo.id }, t('undone')),
					{ disabled: busy, className: 'accent', title: undo.keys.join(' · ') }),
				h('div', { className: 'row spread wrap tools' },
					button(t(action.action === 'open' ? 'opening' : 'open'), () => run('open'), { icon: Folder, disabled: busy }),
					h('select', { value: pageSize, onChange: chooseCount, 'aria-label': t('choose') },
						counts.map(n => h('option', { key: n, value: n }, t('count', { count: n }))))),
				action.directory && h(FolderPath, { directory: action.directory, t }));
		}

		function Section({ sessionId, useProjection, useSession, t }) {
			const cwd = useProjection('workingDirectory');
			const running = useSession(state => state.running);
			return h(Memories, { key: JSON.stringify([sessionId, cwd]), sessionId, running, t });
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
			return h('div', { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: 12, paddingBlock: 6 } }, props.t('summary'));
		}


		const labels = { added: 'added', automatic: 'automaticUpdate', promoted: 'promoted', saved: 'savedUpdate', expired: 'expired' };
		// Persist only a cursor. Note text, topic keys and undo handles never
		// enter Web Storage. The host clock is authoritative for freshness.
		const cursors = new Map();
		function cursorFor(id) {
			try { return Number(sessionStorage.getItem(id)) || 0; } catch { return cursors.get(id) ?? 0; }
		}
		function rememberCursor(id, at) {
			try { sessionStorage.setItem(id, String(at)); } catch {
				cursors.set(id, at);
				if (cursors.size > 100) cursors.delete(cursors.keys().next().value);
			}
		}

		function Banner({ sessionId, latest, setLatest, title, details, t }) {
			const [action, run] = useAction(sessionId);
			const { keys, expanded, undo } = latest;
			async function revert() {
				setLatest({ ...latest, expanded: true, undoPending: true });
				const result = await run('undo', { id: undo.id });
				setLatest(current => {
					if (current?.at !== latest.at || current.scope !== latest.scope) return current;
					return result ? { undone: true, at: latest.at, scope: latest.scope }
						: { ...latest, expanded: true, undoFailed: true, undo: undefined };
				});
			}
			const expandable = Boolean(keys?.length);
			return h('div', { className: 'banner' },
				latest.undone ? h('span', { className: 'row quiet lead' }, glyph(Check), t('undone'))
					: h(expandable ? 'button' : 'span', expandable ? { type: 'button', className: 'action lead',
						'aria-expanded': Boolean(expanded), onClick: () => setLatest({ ...latest, expanded: !expanded }) }
						: { className: 'row quiet lead' },
					glyph(Auto, 16), h('span', null, h('strong', null, title), details && ' · ', details),
					expandable && glyph(expanded ? Up : Down, 14)),
				undo && button(t('undo'), revert, { disabled: action.busy, className: 'accent', title: t('undoLast') }),
				button(t('dismiss'), () => setLatest(null), { compact: true, icon: Close }),
				expanded && expandable && h('div', { className: 'topics' },
					h('span', { className: 'dim' }, t('keys')), keys.map(key => h('span', { key, className: 'topic-key' }, key)),
					latest.keyCount > keys.length && h('span', { className: 'dim' }, t('moreKeys', { count: latest.keyCount }))),
				action.error && h(Notice, { code: action.error, t }));
		}
		function UpdateStatus({ sessionId, cwd, running, t }) {
			const [latest, setLatest] = useState(null);
			const seen = useRef({});
			useEffect(() => () => publishSummaries(sessionId, new Set()), [sessionId]);
			useEffect(() => {
				if (!latest || latest.expanded) return;
				const timer = setTimeout(() => setLatest(null), latest.undone ? 3500 : 10000);
				return () => clearTimeout(timer);
			}, [latest]);
			useEffect(() => {
				const controller = new AbortController();
				const { signal } = controller;
				let timer, loading = false, failures = 0, queued = false;
				async function refresh() {
					if (document.hidden || signal.aborted) return;
					if (loading) { queued = true; return; }
					loading = true;
					clearTimeout(timer);
					try {
						const url = 'api/project-memory/recent?manage=1&updates=1&sessionId=' + encodeURIComponent(sessionId);
						const response = await fetch(url, { signal, cache: 'no-store' });
						if ([400, 401, 403, 404].includes(response.status)) {
							if (!signal.aborted) {
								setLatest(null);
								publishSummaries(sessionId, new Set());
							}
							return;
						}
						if (!response.ok) throw new Error();
						const { updates, scope, pending, enabled, now = Date.now(), undo } = await response.json();
						if (signal.aborted) return;
						const last = updates.at(-1);
						if (scope !== seen.current.scope || last?.at !== seen.current.at || undo?.id !== seen.current.undo) {
							const cursor = 'dsh.projectMemory.notice.v1.' + sessionId + '.' + (scope ?? 0);
							const since = Math.max(cursorFor(cursor), scope === seen.current.scope ? seen.current.at ?? 0 : 0);
							const fresh = updates.filter(item => item.at > since && now - item.at < 60000);
							if (last && last.at > since) rememberCursor(cursor, last.at);
							if (fresh.length) {
								const keys = [...new Set(fresh.flatMap(item => item.keys ?? []))];
								setLatest({
									scope, at: last.at, changes: [...new Set(fresh.flatMap(item => item.changes))].filter(kind => Object.hasOwn(labels, kind)),
									keys: keys.slice(0, 20),
									keyCount: Math.max(keys.length, last.keyCount ?? 0), undo: undo?.at === last.at ? undo : undefined,
								});
							} else if (scope !== seen.current.scope) {
								setLatest(null);
							} else {
								// A successful undo removes the last event before this refresh.
								// Its confirmation (or a rejected edit) owns its own lifetime.
								const removed = last?.at !== seen.current.at;
								setLatest(current => {
									if (!current || current.undone || current.undoPending || current.undoFailed) return current;
									if (removed) return null;
									return current.undo?.id === undo?.id ? current : { ...current, undo: undefined };
								});
							}
							seen.current = { scope, at: last?.at, undo: undo?.id };
							publishSummaries(sessionId, new Set(updates.filter(item => item.changes.includes('saved')).map(item => item.turn)));
						}
						failures = 0;
						if (enabled && (running || pending)) timer = setTimeout(refresh, pending ? 750 : 2000);
					} catch {
						if (!signal.aborted && failures < 5) timer = setTimeout(refresh, Math.min(750 * 2 ** failures++, 6000));
					} finally {
						loading = false;
						if (queued && !signal.aborted) { queued = false; void refresh(); }
					}
				}
				refresh();
				const unsubscribe = subscribeRefresh(sessionId, refresh);
				document.addEventListener('visibilitychange', refresh);
				return () => {
					controller.abort();
					unsubscribe();
					clearTimeout(timer);
					document.removeEventListener('visibilitychange', refresh);
				};
			}, [sessionId, cwd, running]);
			const details = latest?.changes?.map(kind => t(labels[kind])).join(' ');
			return latest && h('div', { className: 'dpm', role: 'status', 'aria-live': 'polite' }, style(),
				h(Banner, { key: (latest.scope ?? 0) + ':' + latest.at, sessionId, latest, setLatest, title: t('updated'), details, t }));
		}

		function Dock(props) {
			const cwd = props.useProjection('workingDirectory');
			const running = props.useSession(state => state.running);
			return h(UpdateStatus, { key: props.sessionId, sessionId: props.sessionId, cwd, running, t: props.t });
		}


		// The native Plugins page owns persistence, authorization and version
		// checks. Drafts remain local until one atomic mutate() call succeeds.
		const ranges = {
			maxBytes: [0, Number.MAX_SAFE_INTEGER], maxSourceBytes: [1, Number.MAX_SAFE_INTEGER],
			maxAutoMemoryBytes: [1, Number.MAX_SAFE_INTEGER], autoExtractTimeoutMs: [1, 2147483647],
			recentMemoryCount: [1, 20],
		};
		const settings = ['autoExtract', 'extractToolTrace', 'extractProvider', 'extractModel',
			...Object.keys(ranges), 'indexFile', 'projectRootMarkers'];
		// Same ASCII header and minimal bullet as MIN_AUTO_MEMORY_BYTES on
		// the host. The browser entry cannot import node:buffer.
		const minimumAutoBytes = '<!-- dsh-project-automemory:v1 -->\n- **a**: b\n'.length;
		function validFilename(name) {
			return name && name !== '.' && name !== '..' && !/[<>:"/\\|?*\p{Cc}]|[. ]$/u.test(name)
				&& !/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/iu.test(name);
		}
		function fieldError(name, raw, t) {
			if (Object.hasOwn(ranges, name)) {
				const [min, max] = ranges[name];
				const n = Number(raw);
				if (!/^\d+$/u.test(String(raw)) || !Number.isSafeInteger(n) || n < min || n > max) {
					if (max !== Number.MAX_SAFE_INTEGER) return t('range', { min, max });
					if (n > max) return t('bytesTooLarge');
					return t(min ? 'positiveBytes' : 'nonnegativeBytes');
				}
			} else if (name === 'indexFile') {
				const file = normalized(name, raw);
				if (!validFilename(file) || !/^.+\.md$/iu.test(file)
					|| /^AUTO_MEMORY\.md$|^\.dsh-automemory-tmp-/iu.test(file)) return t('invalidName');
			} else if (name === 'projectRootMarkers') {
				const list = normalized(name, raw);
				if (!list.length || !list.every(validFilename)) return t('invalidName');
			}
		}
		function normalized(name, raw) {
			if (Object.hasOwn(ranges, name)) return Number(raw);
			if (name === 'projectRootMarkers') {
				const lines = Array.isArray(raw) ? raw : raw.split(/\r?\n/u);
				return [...new Set(lines.map(part => part.trim()).filter(Boolean))];
			}
			return typeof raw === 'string' ? raw.trim() : raw;
		}

		// models/catalog is the live, saved, routable catalog. Never use the
		// provider discovery endpoint, settings drafts or a default selection.
		function modelOptions(response) {
			if (!response?.ok || !Array.isArray(response.value?.groups)) throw new Error('Unavailable catalog');
			const { groups, failures = [], routableProviders } = response.value;
			if (routableProviders != null && !Array.isArray(routableProviders)) throw new Error('Invalid routes');
			const routes = new Set(routableProviders ?? groups.map(group => group?.id));
			const failed = new Set(failures.map(group => group?.id));
			const valid = id => typeof id === 'string' && id && id === id.trim() && !/\p{Cc}/u.test(id);
			const options = [];
			const seen = new Set();
			for (const group of groups) {
				if (!valid(group?.id) || !routes.has(group.id) || failed.has(group.id)
					|| seen.has(group.id) || !Array.isArray(group.models)) continue;
				const models = [...new Set(group.models.map(model => model?.id).filter(valid))];
				if (!models.length) continue;
				seen.add(group.id);
				const name = valid(group.name) && group.name !== group.id ? group.name + ' · ' + group.id : group.id;
				options.push({ id: group.id, name, models });
			}
			return { options, partial: failed.size > 0 };
		}
		function useModelCatalog(directory, enabled) {
			const [catalog, setCatalog] = useState(null);
			const pending = useRef(null);
			async function load(request) {
				let next;
				try {
					next = modelOptions(await directory.load());
				} catch {
					// A provider failure may contain sensitive diagnostics.
					next = { failed: true, options: [] };
				}
				if (pending.current !== request) return;
				pending.current = null;
				setCatalog(next);
				request.resolve(next);
			}
			function reload() {
				// A save waiting for a refresh must follow a newer invalidation,
				// even when the superseded request never settles.
				const request = Promise.withResolvers();
				pending.current?.resolve(request.promise);
				pending.current = request;
				setCatalog(previous => previous && { ...previous, loading: true });
				void load(request);
				return request.promise;
			}
			useEffect(() => {
				if (!enabled) {
					setCatalog(null);
					return;
				}
				const unsubscribe = directory.subscribe(reload);
				void reload();
				return () => {
					unsubscribe();
					pending.current?.resolve();
					pending.current = null;
				};
			}, [directory, enabled]);
			return [catalog, reload];
		}

		function ConfigPage({ form, t, directory }) {
			const [draft, setDraft] = useState(null);
			const [outcome, setOutcome] = useState('');
			const descriptionPrefix = useId();
			const state = form?.state;
			const edits = draft?.edits ?? {};
			function rawValue(name) {
				if (edits[name] === null) return state?.base?.[name] ?? state?.value?.[name];
				return edits[name] ?? state?.value?.[name];
			}
			const provider = rawValue('extractProvider')?.trim() ?? '';
			const model = rawValue('extractModel')?.trim() ?? '';
			const dedicated = draft?.dedicated ?? Boolean(provider || model);
			const [catalog, reload] = useModelCatalog(directory, dedicated && state?.status === 'ready');
			const providerControl = useRef(null);
			const retryControl = useRef(null);
			useEffect(() => {
				if (!retryControl.current || catalog?.loading) return;
				// Retry disappears on success. Keep keyboard navigation in the
				// picker unless the user moved focus elsewhere while waiting.
				if (!retryControl.current.isConnected && document.activeElement === document.body) providerControl.current?.focus();
				retryControl.current = null;
			}, [catalog]);
			if (state?.status === 'loading') return h('div', { role: 'status' }, t('loading'));
			if (state?.status !== 'ready' || !settings.every(name => state.value?.[name] != null)
				|| !Array.isArray(state.value.projectRootMarkers)) return h('div', { role: 'status' }, t('configUnavailable'));
			const { value, writable, revision } = state;
			const overridden = settings.some(name => Object.hasOwn(state.user ?? {}, name));
			const saving = outcome === 'saving';
			const stale = Boolean(draft && draft.revision !== revision);
			const values = {}, errors = {}, ops = [];
			for (const name of settings) {
				const route = name === 'extractProvider' || name === 'extractModel';
				const clear = route && draft?.dedicated === false;
				const edited = clear || Object.hasOwn(edits, name);
				const reset = !clear && edits[name] === null;
				const raw = clear ? '' : rawValue(name);
				values[name] = raw;
				const error = fieldError(name, raw, t);
				if (error) errors[name] = error;
				if (!edited) continue;
				if (reset) {
					if (Object.hasOwn(state.user ?? {}, name)) ops.push({ op: 'unset', path: [name] });
				} else {
					const next = normalized(name, raw);
					if (JSON.stringify(next) !== JSON.stringify(value[name])) ops.push({ op: 'set', path: [name], value: next });
				}
			}
			const options = catalog?.options ?? [];
			const group = options.find(group => group.id === provider);
			const validPair = group?.models.includes(model);
			const savedDedicated = Boolean(value.extractProvider.trim() || value.extractModel.trim());
			// Never lock users out of disabling extraction or editing budgets
			// just because an existing route cannot be verified right now.
			const checkRoute = dedicated && (!savedDedicated || (!value.autoExtract && values.autoExtract)
				|| ops.some(op => op.path[0] === 'extractProvider' || op.path[0] === 'extractModel'));
			const invalid = stale || Object.keys(errors).length > 0
				|| (dedicated && !validPair && (checkRoute || !ops.length)) || (checkRoute && !saving && Boolean(catalog?.loading));
			const locked = saving || !writable;
			function change(fields) {
				const next = { ...draft, revision: draft?.revision ?? revision, ...fields };
				if (fields.dedicated === false && !savedDedicated) {
					next.edits = { ...edits };
					delete next.edits.extractProvider;
					delete next.edits.extractModel;
				}
				const changed = (next.dedicated ?? savedDedicated) !== savedDedicated
					|| Object.entries(next.edits ?? {}).some(([key, raw]) => raw === null
						? Object.hasOwn(state.user ?? {}, key)
						: String(raw) !== (Array.isArray(value[key]) ? value[key].join('\n') : String(value[key])));
				setDraft(changed ? next : null);
				setOutcome('');
			}
			function edit(name, next) {
				change({ edits: { ...edits, [name]: next } });
			}
			function discard() {
				setDraft(null);
				setOutcome('');
			}
			function reset() {
				if (!overridden) return discard();
				setDraft({ revision, edits: Object.fromEntries(settings.map(key => [key, null])) });
				setOutcome('');
			}
			async function save() {
				if (invalid || locked || !ops.length) return;
				setOutcome('saving');
				try {
					// Another window can remove the route between selection and
					// save. Keep the draft visible if a fresh read cannot confirm it.
					if (checkRoute) {
						const fresh = await reload();
						if (!fresh?.options.some(entry => entry.id === provider && entry.models.includes(model))) {
							setOutcome('');
							return;
						}
					}
					if (await form.mutate(ops, revision)) {
						setDraft(null);
						setOutcome('applied');
						return;
					}
				} catch { /* The Host may have rejected a stale configuration. */ }
				setOutcome('failed');
			}
			function check(name, description, checked = values[name], onClick = () => edit(name, !checked)) {
				const id = descriptionPrefix + '-' + name;
				return h('div', { className: 'wide toggle-line' },
					h('div', null, h('div', { className: 'field-name' }, t(name)), h('div', { id, className: 'quiet' }, t(description))),
					toggle(t(name), checked, onClick, locked, t(description), id));
			}
			function modelPicker() {
				const incomplete = edits.extractProvider == null && edits.extractModel == null
					&& Boolean(provider) !== Boolean(model);
				const removed = catalog && !catalog.failed && !catalog.partial && options.length
					&& ((provider && !group) || (group && model && !validPair));
				let warning;
				if (catalog?.failed || (catalog?.partial && !options.length)) warning = 'catalog-failed';
				else if (catalog && !options.length) warning = 'catalogEmpty';
				else if (catalog?.partial) warning = 'catalogPartial';
				else if (removed) warning = incomplete ? 'incompleteRemoved' : 'routeRemoved';
				const hint = descriptionPrefix + '-route';
				function select(name, selected, choices, placeholder, onChange, disabled) {
					const missing = selected && !choices.some(choice => choice.id === selected);
					const unavailable = Boolean(missing && !disabled && catalog && !catalog.failed && !catalog.partial);
					const invalidField = unavailable || (incomplete && !selected && !disabled);
					return h('label', { className: 'field' },
						h('span', { className: 'field-name' }, t(name)),
						h('span', { className: 'row textbox', 'data-invalid': invalidField ? '' : undefined },
							h('select', {
								ref: name === 'extractProvider' ? providerControl : undefined,
								value: selected, disabled: locked || disabled || !choices.length, title: selected || undefined,
								'aria-label': t(name), 'aria-describedby': hint, 'aria-invalid': invalidField,
								onChange: event => {
									const id = event.target.value;
									if (id !== selected && choices.some(choice => choice.id === id)) onChange(id);
								},
							},
							h('option', { value: '', disabled: true }, t(placeholder)),
							missing && h('option', { value: selected, disabled: true }, unavailable ? t('unlisted', { id: selected }) : selected),
							choices.map(choice => h('option', { key: choice.id, value: choice.id }, choice.name)))));
				}
				function retry(event) {
					if (catalog?.loading) return;
					retryControl.current = event?.currentTarget;
					return reload();
				}
				return h('div', { className: 'wide fields model-picker', 'aria-busy': !catalog || Boolean(catalog.loading) },
					select('extractProvider', provider, options, 'chooseProvider',
						id => change({ edits: { ...edits, extractProvider: id, extractModel: '' } })),
					select('extractModel', model, (group?.models ?? []).map(id => ({ id, name: id })),
						group ? 'chooseModel' : 'chooseProviderFirst', id => edit('extractModel', id), !group),
					h('div', { className: 'wide quiet', id: hint },
						!catalog && h('div', { role: 'status' }, t('catalogLoading')),
						incomplete && warning !== 'incompleteRemoved' && h(Notice, { code: 'route-incomplete', t }),
						warning && h('div', { className: 'row wrap' }, h(Notice, { code: warning, t }),
							button(t('retry'), retry, { icon: Refresh, disabled: saving, 'aria-disabled': Boolean(catalog.loading), className: 'accent' })),
						validPair && h('div', { role: 'status' }, t('routeHint', { provider: group.name }))));
			}
			function field(name, unit, hint, wide = false) {
				const raw = values[name];
				const markers = name === 'projectRootMarkers';
				const numeric = Object.hasOwn(ranges, name);
				const error = errors[name];
				const description = descriptionPrefix + '-' + name;
				const props = {
					value: Array.isArray(raw) ? raw.join('\n') : raw, disabled: locked,
					onChange: event => edit(name, event.target.value), 'aria-invalid': Boolean(error), 'aria-label': t(name),
					'aria-describedby': error || hint ? description : undefined,
					...(numeric ? { inputMode: 'numeric' } : {}),
				};
				return h('label', { className: 'field' + (wide ? ' wide' : '') },
					h('span', { className: 'row spread field-name' }, t(name),
						unit === 'bytes' && !error && h('span', { className: 'dim' }, size(Number(raw)))),
					h('span', { className: 'row textbox', 'data-invalid': error ? '' : undefined },
						markers ? h('textarea', { ...props, rows: Math.min(5, Math.max(2, props.value.split('\n').length)) })
							: h('input', { type: 'text', ...props }),
						unit && h('span', { className: 'dim' }, t(unit))),
					error ? h('span', { id: description, className: 'danger', role: 'alert' }, error)
						: hint && h('span', { id: description, className: 'quiet' }, unit === 'ms' ? t(hint, {
							seconds: raw / 1000, reasoning: Math.min(raw * 2, ranges.autoExtractTimeoutMs[1]) / 1000,
						}) : t(hint)));
			}
			function settingsGroup(label, ...children) {
				return h('section', { className: 'settings-group' }, h('h3', null, t(label)), h('div', { className: 'fields' }, ...children));
			}
			const labels = {
				unavailable: t('configUnavailable'), readOnly: t('readOnly'), saveFailed: t('saveFailed'),
				save: t('save'), saving: t('saving'),
			};
			const limit = Math.min(Number(values.maxSourceBytes), Number(values.maxAutoMemoryBytes));
			const validLimits = !errors.maxSourceBytes && !errors.maxAutoMemoryBytes;
			const loadingOff = !errors.maxBytes && Number(values.maxBytes) === 0;
			let warning;
			if (loadingOff) warning = value.maxBytes === 0 ? 'loading-off' : 'loading-will-stop';
			else if (validLimits && limit < minimumAutoBytes) {
				warning = Math.min(value.maxSourceBytes, value.maxAutoMemoryBytes) < minimumAutoBytes ? 'capacity' : 'capacity-too-small';
			}
			return h('div', { className: 'dpm' }, style(),
				h(SettingsForm, {
					labels, state: { available: true, writable, dirty: ops.length > 0 && writable, invalid, saving, failed: outcome === 'failed' && !stale },
					onSave: save, onDiscard: discard,
				},
				settingsGroup('privacy', check('autoExtract', 'autoHelp'), check('extractToolTrace', 'traceHelp'),
					check('separateModel', dedicated ? 'separateHelp' : 'followSession', dedicated, () => change({ dedicated: !dedicated })),
					dedicated && modelPicker(),
					field('autoExtractTimeoutMs', 'ms', 'timeoutHelp', true)),
				settingsGroup('budgets', field('maxBytes', 'bytes'), field('maxSourceBytes', 'bytes'),
					field('maxAutoMemoryBytes', 'bytes'), field('recentMemoryCount', 'notes', 'pageHint'),
					validLimits && !warning && h('div', { className: 'wide quiet' }, t('budgetHelp', { size: size(limit) })),
					warning && h('div', { className: 'wide' }, h(Notice, { code: warning, t }))),
				settingsGroup('location', field('indexFile', null, 'indexHelp'), field('projectRootMarkers', null, 'markersHelp')),
				stale && h(Notice, { t, code: 'configStale' }),
				h('div', { className: 'row settings-actions wrap' },
					outcome === 'applied' && h('span', { className: 'row', role: 'status' }, glyph(Check), t('applied')),
					draft && button(t('discard'), discard, { disabled: saving }),
					button(t('reset'), reset, { disabled: locked || stale || (!overridden && !draft) }))));
		}

		return {
			inject: ['slots', 'locale', 'remote', 'remote.models'],
			apply(ctx) {
				ctx.effect(() => ctx.locale.register(namespace, dictionaries), 'project-memory.locale');
				const t = ctx.locale.bind(namespace);
				const directory = {
					load: () => ctx.remote.models.catalog(),
					subscribe(reload) {
						const refresh = () => { void reload(); };
						const off = ['settings/document-updated', 'credentials/record-updated', 'credentials/reference-updated',
							'llm/adapters-updated', 'llm/models-updated'].map(name => ctx.remote.$on(name, refresh));
						off.push(ctx.on('connection/reset', refresh));
						return () => { for (const dispose of off) dispose(); };
					},
				};
				function Configuration(props) {
					return props.view === 'summary' ? props.t('configSummary') : h(ConfigPage, { ...props, directory });
				}
				ctx.slots.inject(slot, () => ctx.slots.register({
					name: slot, id: 'project-memory', order: 350, label: () => t('title'), locale: namespace,
				}, Section));
				ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
					name: 'plugins.row.config', key: 'dsh-project-automemory#project-memory', locale: namespace,
				}, Configuration));
				for (const [name, component] of [['conversation.input.dock', Dock], ['conversation.chat.turnTail', Summary]]) {
					ctx.slots.inject(name, () => ctx.slots.register({
						name, id: 'project-memory-update', order: 1000, locale: namespace,
					}, component));
				}
			},
		};
	},
});
