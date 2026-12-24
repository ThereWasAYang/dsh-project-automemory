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
		const counts = Array.from({ length: 20 }, (_, i) => i + 1);
		const messages = {
			title: ['项目记忆', 'Project memory'],
			empty: ['暂无项目记忆', 'No project memories yet'],
			pending: ['正在提取记忆…', 'Extracting memories…'],
			refresh: ['刷新项目记忆', 'Refresh project memory'],
			refreshing: ['正在刷新…', 'Refreshing…'],
			refreshed: ['已刷新', 'Refreshed'],
			reconnecting: ['刷新失败，暂时显示上次读取的内容。', 'Refresh failed. Showing the last successful read.'],
			count: ['每页 {count} 条', '{count} per page'],
			choose: ['设置每页显示条数', 'Notes per page'],
			showing: ['显示 {shown} / {total} 条', 'Showing {shown} of {total}'],
			previous: ['上一页', 'Previous page'],
			next: ['下一页', 'Next page'],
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
			autoSession: ['本会话自动提取', 'Auto-extract in this session'],
			'user-too-long': ['你的消息超过 {limit}。为避免截断后误解原意，本轮跳过自动提取。', 'Your message exceeded {limit}. Automatic extraction was skipped this turn to avoid losing context.'],
			'answer-too-long': ['回答超过 {limit}。为避免截断后误解原意，本轮只从你的消息中提取。', 'The reply exceeded {limit}. To avoid losing context, extraction used only your message this turn.'],
			paused: ['本会话已暂停提取', 'Paused in this session'],
			pauseHint: ['暂停本会话后，已有记忆仍可读取。', 'Pausing leaves saved notes available.'],
			resumeHint: ['仍可读取已有记忆。重新开启后从下一轮恢复提取。', 'Saved notes remain available. Turn this on to resume extraction from the next turn.'],
			off: ['自动提取已关闭', 'Automatic extraction is off'],
			'loading-off': ["自动加载与自动提取已关闭。","Automatic loading and extraction are off."],
			'loading-will-stop': ["保存后将关闭自动加载和提取。","Saving will disable loading and extraction."],
			configHint: ['可在插件详情的「配置」中调整。', 'Change this in the plugin configuration.'],
			remove: ['删除', 'Delete'],
			confirm: ['确认删除', 'Confirm delete'],
			ask: ['从 {file} 删除这条记忆？', 'Delete this note from {file}?'],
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
			'index-invalid': ['索引不可读，请检查文件权限、链接和 UTF-8 编码。', 'Cannot read the index. Check permissions, links and UTF-8 encoding.'],
			'index-format': ["索引排版异常，请核对原文件。","Check formatting in the index file."],
			'context-limit': ['上次检查超出输入预算，未提取新记忆。可精简索引或选用更大上下文的模型。', 'Review input was too large. No new notes were extracted. Shorten the index or choose a larger context window.'],
			timeout: ["检查超时，未保存。请核对模型或延长超时。","Timed out without saving. Check the model or increase the timeout."],
			model: ['提取模型调用失败，请核对提供商、模型和连接。', 'Review request failed. Check your provider, model and connection.'],
			'route-incomplete': ['独立模型配置不完整。请补全提供商和模型 ID，或关闭独立模型。', 'Incomplete dedicated model. Choose both a provider and a model ID or turn off the dedicated model.'],
			'route-missing': ['所选模型已不可用。请在「设置 → 模型」核对配置，或在插件中重新选择、关闭独立模型。', 'The selected model is unavailable. Check Settings → Models, choose another model or turn off the dedicated model.'],
			'catalog-failed': ['无法读取模型目录。已保留原配置，请重试。', 'Could not load the model catalog. Your settings are unchanged. Try again.'],
			catalogSkipped: ['无法读取模型目录，已跳过本次提取。请在「设置 → 模型」检查提供商。', 'Extraction skipped because the model catalog was unavailable. Check the provider in Settings → Models.'],
			response: ['有一项记忆检查结果未通过校验，已跳过该项写入。', 'A memory check returned an invalid result. That write was skipped.'],
			read: ['上次读取失败，请检查记忆文件后刷新。', 'Last read failed. Check the files and refresh.'],
			write: ['上次写入失败，请检查目录权限和文件状态。', 'Last write failed. Check folder permissions and file status.'],
			updated: ['项目记忆已更新', 'Project memory updated'],
			updatedDetails: ['记忆详情已更新', 'Memory details updated'],
			approveReplacement: ['同意', 'Accept'],
			previousMemory: ['原记忆', 'Before'],
			activeMemory: ['已生效', 'Now'],
			compareDetails: ['查看详情变更', 'Compare details'],
			replacementHint: ['开始下一轮对话或关闭软件后默认同意。', 'Accepted automatically at the next turn or when you close the app.'],
			replacementInvalid: [
				'无法核对本次更正的临时备份。原记忆无法恢复，点「同意」可保留当前记忆。',
				'The temporary backup could not be verified. Choose Accept to keep the current note.',
			],
			added: ["新增记忆已生效。","New memories saved."],
			summary: ["项目记忆已更新。","Project memory updated."],
			undo: ['撤销', 'Undo'],
			undoLast: ["撤销最近一次更新","Undo latest update"],
			undone: ["已撤销最近一次更新","Latest update undone"],
			dismiss: ['关闭更新提示', 'Dismiss update'],
			keys: ['涉及主题', 'Affected topics'],
			moreKeys: ['等 {count} 个主题', '{count} topics in total'],
			configSummary: ["管理记忆加载、提取模型和显示选项。","Manage loading, extraction models and display options."],
			loading: ['正在读取配置…', 'Loading configuration…'],
			configUnavailable: ['当前宿主未提供此配置。请检查插件是否已启用。', 'Configuration is unavailable. Check that the plugin is enabled.'],
			readOnly: ['当前配置为只读。', 'This configuration is read-only.'],
			save: ['保存更改', 'Save changes'],
			saving: ['正在保存…', 'Saving…'],
			applied: ['配置已生效', 'Changes applied'],
			saveFailed: ['保存失败，请检查输入并重试。', 'Could not save. Check the fields and try again.'],
			discard: ['放弃修改', 'Discard changes'],
			reset: ['恢复默认值', 'Restore defaults'],
			resetHelp: ['立即恢复并保存全部插件设置。默认启用自动提取，跟随会话模型。已存记忆会保留。', 'Apply all plugin defaults now. Automatic extraction will use the session model. Saved memories are kept.'],
			resetting: ['正在恢复…', 'Restoring…'],
			restored: ['已恢复默认值', 'Defaults restored'],
			resetFailed: ['恢复失败，当前修改已保留。请重试。', 'Could not restore defaults. Your edits are still here. Try again.'],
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
			autoHelp: ["回合结束、主动保存和重试时，可能分批发送问答片段、正式记忆与适用约定，产生额外费用。关闭后只作本地检查。","Reviews may send conversation excerpts, saved memories and applicable rules in batches after turns, on save and on retry. Charges may apply. Turn off for local checks only."],
			extractProvider: ['提供商', 'Provider'],
			extractModel: ['模型 ID', 'Model ID'],
			maxExtractUserBytes: ['本轮用户消息上限', 'User input limit per turn'],
			maxExtractAnswerBytes: ['助手最终回答上限', 'Final reply limit'],
			userLimitHelp: ['超限时跳过本轮自动提取。', 'Skip extraction for this turn if exceeded.'],
			answerLimitHelp: ['超限时省略整条回答。', 'Omit the entire reply if exceeded.'],
			limitHelp: ['两项默认各为 4 KiB，按 UTF-8 字节计算。调高上限可能增加 Token 消耗和处理延迟。', 'Each limit defaults to 4 KiB in UTF-8. Raising either limit may increase token usage and latency.'],
			autoExtractTimeoutMs: ['提取超时', 'Review timeout'],
			timeoutHelp: ['普通模型最多等待 {seconds} 秒，推理模型最多等待 {reasoning} 秒。', 'Wait up to {seconds} s for standard models and {reasoning} s for reasoning models.'],
			budgets: ['容量与显示', 'Storage and display'],
			maxBytes: ["自动加载索引","Preload the index"],
			fileLimit: ['每个记忆文件上限为 64 KiB，包括 MEMORY.md 和主题文件。', 'Each memory file, including MEMORY.md and topic files, is limited to 64 KiB.'],
			recentMemoryCount: ['每页显示记忆数', 'Memories per page'],
			recentMemoryLimit: ['最近记忆显示上限', 'Recent memory limit'],
			recentHint: ['默认 10 条。搜索全部记忆时，也只显示最近的匹配项。', 'Defaults to 10. Searches cover all memories and show the latest matches.'],
			positiveCount: ['请输入大于 0 的安全整数。', 'Enter a positive safe integer.'],
			pageSaveFailed: ['每页条数未保存。请核对最新配置后重试。', 'Page size was not saved. Check the latest settings and try again.'],
			bytes: ['字节', 'bytes'],
			ms: ['毫秒', 'ms'],
			notes: ['条', 'notes'],
			pageHint: ['1–20 条，与会话面板同步。', '1–20. Shared with the Session panel.'],
			location: ['工作区与迁移', 'Workspace and migration'],
			workspaceHelp: ['每个 DSH 工作区有一个独立的记忆库。重命名工作区或调整目录后，仍使用原来的记忆库。', 'Each DSH workspace has its own memory library. Renaming the workspace or changing its directories keeps the same library.'],
			indexFile: ["旧版索引文件名","Legacy index filename"],
			indexHelp: ["仅在迁移时读取旧的顶层 .md 文件。新索引固定为 MEMORY.md。","Read the old top-level .md file during migration. The new index is MEMORY.md."],
			invalidName: ['请输入有效名称，不能包含路径或保留名称。', 'Use a valid name without paths or reserved filenames.'],
			positiveBytes: ['请填写大于 0 的整数字节数。', 'Enter a positive whole number of bytes.'],
			nonnegativeBytes: ['请填写 0 或正整数，填 0 可关闭加载。', 'Enter a positive whole number, or 0 to disable loading.'],
			bytesTooLarge: ['字节数过大，最多支持 9,007,199,254,740,991 字节。', 'The maximum is 9,007,199,254,740,991 bytes.'],
			range: ['请输入 {min} 到 {max} 之间的整数。', 'Enter an integer between {min} and {max}.'],
			all: ['全部', 'All'],
			Character: ['人物', 'People'],
			experience: ['经验', 'Experience'],
			project: ['项目', 'Project'],
			reference: ['参考', 'References'],
			recent: ['最近记忆', 'Recent memories'],
			recentMatches: ['最近匹配', 'Recent matches'],
			autoLoad: ['自动加载索引', 'Preload index'],
			loaded: ['已加载 {count} / 256 条', '{count} / 256 preloaded'],
			willLoad: ['下轮加载 {count} / 256 条', '{count} / 256 next turn'],
			loadHelp: ['共 {total} 条，全部可搜索。只加载描述和路径。', 'Search all {total} notes. Only descriptions and paths load automatically.'],
			partialIndex: ['模型窗口预计只能容纳 {count} 条，应加载 {expected} 条。其余可搜索。', 'The estimated model window fits {count} of {expected} entries. Search for the rest.'],
			safety: ['可继续对话。确认前仍使用原记忆。', 'Keep chatting. The current memory stays in effect until you decide.'],
			review: ['待确认', 'Pending review'],
			checkFailed: ['检查失败', 'Check failed'],
			reviewTitle: ['{count} 项记忆待确认', '{count} pending decisions'],
			full: ['已满。新提案会挤出最早一项，原记忆保留。', 'Full. A new proposal drops the oldest one. Saved notes stay intact.'],
			currentValue: ['当前', 'Current'],
			newValue: ['建议', 'Proposed'],
			accept: ['更新记忆', 'Update memory'],
			acceptNew: ['作为新记忆保存', 'Save as new'],
			keep: ['保留原记忆', 'Keep current'],
			discardDraft: ['放弃提案', 'Discard proposal'],
			suggestDelete: ['删除此记忆', 'Delete this memory'],
			changed: ['原文或工作区约定有变化。请重新核对。', 'The original note or workspace rules changed. Review again.'],
			missing: ['原记忆已删除', 'Original note missing'],
			recheck: ['重新核对', 'Recheck'],
			checked: ['核对完成，请确认最新差异。', 'Rechecked. Review the latest differences.'],
			kept: ['已保留原记忆', 'Current memory kept'],
			dropped: ['已放弃提案', 'Proposal discarded'],
			decisionSource: ['查看依据', 'Review source'],
			session: ['来源会话', 'Source session'],
			extracted: ['提取时间', 'Extracted'],
			modified: ['修改时间', 'Modified'],
			confirmed: ['确认时间', 'Confirmed'],
			legacy: ['旧版记录，来源未知', 'Legacy source unknown'],
			unknown: ['未知', 'Unknown'],
			topic: ['主题', 'Topic'],
			category: ['分类', 'Category'],
			description: ['简短描述', 'Description'],
			detail: ['详情（可选）', 'Details (optional)'],
			edit: ['编辑', 'Edit'],
			editHelp: ['直接修改正式记忆，同时清除这条记忆的待确认提案。', 'This edits the saved note and clears its pending proposal.'],
			removeHelp: ['同时清除关联提案，无法撤销。会话记录和外部备份不受影响。', 'Clears its proposal. Cannot be undone. Chat history and external backups remain.'],
			search: ['搜索全部正式记忆', 'Search all saved memories'],
			clearSearch: ['清空搜索', 'Clear search'],
			noMatch: ['没有符合条件的记忆', 'No matching memories'],
			emptyTip: ['告诉助手“记住项目的验收日期”，或在对话中分享偏好。', 'Tell the assistant a deadline to remember or share a preference in chat.'],
			loadingMemory: ['正在读取记忆…', 'Reading memories…'],
			emptyReview: ['没有待确认的记忆', 'All decisions complete'],
			stillPending: ['已提交，等待确认。原记忆仍然有效。', 'Pending review. The current memory stays in effect.'],
			duplicate: ['正式记忆已包含这条内容，无需更新。', 'Already saved. The current note has not changed.'],
			topicRules: ['以文字或数字开头，可使用点、短横线和下划线，最多 48 个字符。', 'Start with a letter or number. Dots, dashes and underscores are allowed. Up to 48 characters.'],
			lineRules: ['请将描述写成一行，分段内容可放在详情中。', 'Use a single line for the description. Put paragraphs in the details.'],
			noDetail: ['无详情', 'No details'],
			'rules-unavailable': ['暂时无法核对这个会话的工作区约定。请在项目的活跃会话中保存或确认更新。', 'Workspace rules are unavailable. Save or approve updates in an active session for this project.'],
			backupRecovery: ['备份与恢复', 'Backup and recovery'],
			historyUnavailable: [
				'内部迁移记录不可读。正式记忆仍可使用。请从原始 ZIP 核对资料。',
				'Migration history unavailable. Saved notes still work. Check the independent ZIP.',
			],
			upgradePaused: ['记忆暂时只读', 'Memory temporarily read-only'],
			upgradeRetry: ['重试迁移', 'Retry migration'],
			upgradeRestore: [
				'请将 ZIP 解压到新的空目录，避免覆盖当前记忆。备份未加密，请妥善保管。',
				'Extract the ZIP into a new empty folder to protect current notes. Keep this unencrypted backup private.',
			],
			oldIndex: [
				'旧索引 {name} 已归档。当前索引为 MEMORY.md。',
				'Previous index {name} archived. MEMORY.md is now active.',
			],
			'open-backup': ['打开备份目录', 'Open backup folder'],
			backupHost: ['备份目录位于 DSH 宿主机，可复制路径。', 'Copy this path on the DSH host.'],
			backupStatus: ['升级时已核验 {fileCount} 个原文件', '{fileCount} originals verified at migration'],
			'backup-missing': [
				'找不到备份目录。请检查 DSH 数据目录或自行保存的副本。',
				'Backup folder not found. Check your DSH data directory or a separate copy.',
			],
			'backup-space': ['磁盘空间不足。请释放空间后重试。', 'Not enough disk space. Free up space and retry.'],
			'backup-invalid': [
				'无法验证备份完整性，请检查 ZIP 和原文件。',
				'Backup verification failed. Check the ZIP and originals.',
			],
			'backup-access': ['无法读写迁移文件，请检查文件夹权限。', 'Check read and write permissions on the host.'],
			'backup-failed': [
				'备份未完成，当前记忆已保留。请检查备份目录和原文件。',
				'Backup incomplete. Current notes are intact. Check the backup folder and source files.',
			],
			'migration-owner': [
				'无法确认项目归属，请检查重复的项目目录和 .project.json。',
				'Check for duplicate project folders and verify .project.json.',
			],
			'migration-index': [
				'无法确认旧索引，请核对配置中的 indexFile 和旧文件名。',
				'Check the old filename and the indexFile setting.',
			],
			'migration-mixed': [
				'发现新旧格式混用。请先分别保留原件，核对索引和分类文件。',
				'Mixed formats found. Keep separate copies and check the indexes and note files.',
			],
			'migration-unsafe': [
				'发现不可读文件、链接或不兼容的路径。请检查原目录。',
				'Check the original folder for unreadable files, links or incompatible paths.',
			],
			'migration-limit': [
				'文件、路径长度或资料总量超过迁移上限。请保留原件，检查大型附件和长路径。',
				'Migration limit reached. Keep originals and check large files and long paths.',
			],
			'migration-changed': [
				'迁移期间原文件有变化。请关闭旧版写入后重试。',
				'The source changed during migration. Stop older writers and retry.',
			],
			'migration-busy': [
				'正在迁移，本次未保存。请稍后重试。',
				'Migration in progress. Not saved. Try again shortly.',
			],
			'conflict-auto': ['沿用原值，另一版本已备份', 'Original retained. Alternative backed up.'],
			'conflict-ambiguous': ['内容有分歧，仅备份', 'Conflicting sources · backed up only'],
			unclassified: ['含义不明，仅备份', 'Unclear meaning · backed up only'],
			'broken-link': ['详情链接失效', 'Missing details'],
			oversize: ['内容超长', 'Exceeds size limit'],
			'protected-block': ['复杂排版或不支持的内容', 'Complex or unsupported content'],
			'unmarked-auto': ['缺少旧版自动记忆标记', 'Missing legacy file marker'],
			handwritten: ['手写资料，仅备份', 'Handwritten note · backed up only'],
			organized: ['此前已保存', 'Previously saved'],
			'legacy-excluded': ['不符合当前保存规则', 'Outside current memory rules'],
			'legacy-sensitive': ['敏感内容', 'Sensitive content'],
			migrationDone: [
				'已导入 {imported} 条，合并 {merged} 项，仅备份 {archived} 项。',
				'{imported} imported, {merged} merged, {archived} kept only in backup.',
			],
			migrationHelp: [
				'已暂停自动升级。重新迁移后才能保存和自动提取记忆。',
				'Automatic migration is paused. Migrate again to enable saving and extraction.',
			],
			migrate: ['重新备份并迁移', 'Back up and migrate again'],
			imported: ['已导入', 'Imported'],
			merged: ['合并重复', 'Duplicate merged'],
			rollback: ['回退至旧版', 'Roll back'],
			rollbackHelp: [
				'将先把当前记忆和待确认建议备份到新 ZIP。回退后记忆只读，原 ZIP 保留。',
				'Current notes and proposals will be saved in a separate ZIP before rollback. Memory becomes read-only. The original ZIP stays intact.',
			],
			rolledBack: ['已回退，记忆只读', 'Restored · read only'],
			migrationReport: ['查看迁移记录', 'View migration report'],
			backup: ['备份编号', 'Backup ID'],
			'rollback-changed': [
				'无法核验恢复资料，已停止回退。原件可在备份目录查看。',
				'Recovery data could not be verified. Rollback stopped. Check the original backup.',
			],
			'migration-required': ['记忆处于只读状态，请查看迁移记录。', 'Read only. Check the migration report.'],
			'invalid-note': ['请检查主题、分类和内容。描述限 384 字节，详情限 4096 字节。', 'Check the topic, category and text. Descriptions allow 384 bytes and details 4096.'],
			'rule-conflict': ['未保存。请核对适用的工作区约定及记忆内容。', 'Not saved. Check workspace rules and the proposed content.'],
			'target-conflict': ['另有相关记忆，请先核对正式记忆。', 'Review the related saved memory first.'],
			'source-limit': ['有记忆文件超过 64 KiB，已保留原件。请先备份，再精简内容。', 'A memory file exceeds 64 KiB. Its contents are intact. Back it up before shortening it.'],
			'target-missing': ['原记忆已不存在，请重新查找。', 'The original memory is missing. Search again.'],
			'index-limit': ['MEMORY.md 的上限为 64 KiB。请先备份，再精简索引。', 'MEMORY.md is limited to 64 KiB. Back up the index before shortening it.'],
			'index-full': ['这次操作会使 MEMORY.md 超过 64 KiB，已保留原件。请先备份，再精简索引。', 'This change would push MEMORY.md over 64 KiB. The originals are intact. Back up the index before shortening it.'],
			'replacement-backup': ['原记忆备份失败，未替换。请检查备份目录和可用空间。', 'Could not back up the original. It is unchanged. Check the backup folder and disk space.'],
			'queue-invalid': ['待确认列表读取不完整，请检查临时目录。', 'Could not read the full queue. Check the temporary files.'],
			'index-missing': ['索引缺失，核对文件后可重建。', 'The index is incomplete. Check files before rebuilding.'],
			'index-mismatch': ['索引描述与记忆原文不一致，请核对。', 'The descriptions differ from the note files. Check them first.'],
			'duplicate-id': ['多个文件使用相同 ID，请打开目录核对。', 'Multiple files share an ID. Check the files in the folder.'],
			'record-invalid': ['部分记忆文件缺失、格式错误或过大。原文件已保留。', 'Some files are missing, malformed or too large. Originals were preserved.'],
			rebuild: ['重建索引', 'Rebuild index'],
			repairHelp: ['备份旧索引，再按四类正文修复链接。跳过损坏或过大的文件，保留原文件。不会加入待确认提案。', 'Back up the index and rebuild links from saved notes. Oversized or invalid files are skipped and kept intact. Pending proposals stay separate.'],
			'repair-skipped': ['上次重建跳过了部分文件。请核对原文件格式或调高单文件上限，再重建索引。', 'Some files were skipped. Check their format or raise the file limit, then rebuild again.'],
			repaired: ['已重建索引', 'Index rebuilt'],
			recovery: ['恢复时发现外部修改，请检查文件后重试。', 'Files changed during recovery. Check them and retry.'],
			unchecked: ['未保存，检查未完成。', 'Not saved. The review was incomplete.'],
			unstable: ['检查时资料再次变化，未保存。请重新检查。', 'The library changed twice during review. Retry to check again.'],
			'sensitive-rules': ['适用约定可能含有敏感信息，已停止发送和保存。请核对工作区约定。', 'A workspace rule may contain sensitive data. Review is paused until the rules are checked.'],
			retryReview: ['重新检查', 'Retry review'],
			retried: ['已重新检查', 'Checked again'],
			'new-version': ['项目记忆 {version} 可用', 'Project memory {version} available'],
			managePlugin: ['前往插件管理', 'Manage plugin'],
			ignore: ['忽略此版本', 'Skip this version'],
			updatedNote: ['已更新记忆。', 'Memory updated.'],
			removed: ['已删除记忆。', 'Memory deleted.'],
			loadHint: ['每轮按需加载前 256 条。关闭后保留手动搜索。', 'Preload up to 256 entries when needed. Search still works when off.'],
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
.dpm .usage { margin:5px 0 -3px; padding-top:4px; border-top:1px solid var(--line); }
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
.dpm .backup-path { display:block; margin:5px 0; overflow-wrap:anywhere; white-space:normal; user-select:all; }
.dpm .banner { margin:5px 6px; padding:6px 8px; border-radius:10px; border:1px solid var(--line);
  background:var(--base); display:flex; align-items:center; gap:5px; flex-wrap:wrap; }
.dpm .banner .lead { justify-content:flex-start; flex:1 1 150px; gap:7px; color:var(--ink); }
.dpm .banner .lead strong { font-weight:550; }
.dpm .banner .lead svg:first-child { color:var(--accent); }
.dpm .replacements { max-height:min(34vh,300px); overflow:auto; max-width:790px; margin-inline:auto; }
.dpm .replacement { box-shadow:0 2px 10px #0000000a; }
.dpm .replacement .lead { flex:1 1 160px; overflow-wrap:anywhere; }
.dpm .replacement .compare,.dpm .replacement .unchanged { width:100%; margin:1px 6px; overflow-wrap:anywhere; }
.dpm .replacement .hint { margin:0 6px 2px; }
.dpm .replacement .previous { color:var(--sub); }
.dpm .replacement details { width:100%; margin-inline:6px; }
.dpm .replacement details summary { font-size:12px; cursor:pointer; color:var(--accent); }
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
.dpm .textbox input { font:inherit; flex:1; color:var(--ink); border:0; margin:0; padding:6px 0; min-width:0;
  width:100%; background:transparent; font-variant-numeric:tabular-nums; outline:none; }
.dpm .textbox select { width:100%; padding:6px 0; font:inherit; color:var(--ink); text-overflow:ellipsis; }
.dpm .textbox select:disabled { color:var(--dim); cursor:default; }
.dpm .model-picker { padding:12px; background:var(--soft); border-radius:10px; row-gap:9px; }
.dpm .model-picker .notice { margin:0; flex:1 1 240px; }
.dpm .model-picker .notice + .row { margin-top:6px; }
.dpm .model-picker [aria-disabled=true] { cursor:progress; opacity:.65; }
.dpm .model-picker .field { gap:4px; }
.dpm .wide { grid-column:1 / -1; }
.dpm .toggle-line { display:flex; gap:18px; align-items:center; justify-content:space-between; }
.dpm .settings-reset { gap:12px; padding:10px 12px; background:var(--soft); border-radius:10px; }
.dpm .settings-reset > div { flex:1 1 180px; }
.dpm .settings-reset .action { flex:none; padding:5px 10px; border:1px solid var(--line); background:var(--base); color:var(--ink); }
.dpm .settings-reset .action:hover:not(:disabled) { border-color:var(--accent); color:var(--accent); }
.dpm .settings-reset [role=status] { color:color-mix(in srgb, var(--success) 65%, var(--ink)); }
.dpm > div:has(> .settings-actions) { display:grid; grid-template-columns:minmax(0,1fr) auto; column-gap:12px; align-items:center; }
.dpm > div:has(> .settings-actions) > * { grid-column:1 / -1; }
.dpm > div > .settings-actions { grid-column:1; padding-top:16px; justify-content:flex-end; }
.dpm > div > .settings-actions + div { grid-column:2; }
.dpm .settings-actions [role=status] { margin-inline-end:auto; color:color-mix(in srgb, var(--success) 65%, var(--ink)); }
@container (max-width:460px) { .dpm .fields { grid-template-columns:minmax(0,1fr); gap:12px; } }

.dpm { --warn:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d38a12) 62%,var(--ink)); }
.dpm .review-box { border:1px solid color-mix(in srgb,var(--warn) 34%,var(--line)); border-radius:11px;
  background:color-mix(in srgb,var(--warn) 6%,var(--base)); margin:2px 0 10px; padding:9px 10px 10px; }
.dpm .review-head { padding:0; color:var(--warn); font-weight:600; font-size:13px; }
.dpm .review-head:hover { color:var(--warn); background:transparent; }
.dpm .decision { padding:9px 0 2px; border-top:1px solid color-mix(in srgb,var(--warn) 20%,transparent); margin-top:8px; user-select:text; }
.dpm .decision h4 { font-size:13px; font-weight:600; margin:0 0 6px; color:var(--ink); }
.dpm .compare { display:grid; grid-template-columns:minmax(38px,max-content) 1fr; gap:4px 9px; margin:7px 0; align-items:baseline; }
.dpm .compare dd,.dpm .compare dt { margin:0; min-width:0; }
.dpm .compare dd { white-space:pre-wrap; line-height:1.5; }
.dpm .compare dt { font-size:12px; color:var(--sub); }
.dpm .proposed { color:color-mix(in srgb,var(--accent) 68%,var(--ink)); font-weight:550; }
.dpm .source-meta { padding:5px 0 1px; margin:0; user-select:text; }
.dpm .source-meta .dim { display:block; }
.dpm details > summary { cursor:pointer; margin:4px 0; color:var(--sub); font-size:12px; }
.dpm details > summary:focus-visible { outline:2px solid var(--accent); }
.dpm .strong,.dpm .strong:hover { background:color-mix(in srgb,var(--accent) 87%,#182040); color:white; padding:5px 10px; font-weight:550; }
.dpm .strong:hover { filter:brightness(.95); }
.dpm .decision .buttons { margin-top:9px; }
.dpm .hint { line-height:1.55; font-size:12px; color:var(--sub); margin-top:4px; }
.dpm .source-meta p { white-space:pre-wrap; margin:4px 0; }
.dpm .filters { margin:7px 0; gap:3px; }
.dpm .filter { padding:3px 6px; flex:1 0 auto; border:1px solid transparent; font-size:12px; white-space:nowrap; }
.dpm .filter[aria-pressed=true] { color:color-mix(in srgb,var(--accent) 70%,var(--ink)); background:color-mix(in srgb,var(--accent) 9%,transparent); font-weight:550; }
.dpm .filter small { color:inherit; font-size:11px; font-variant-numeric:tabular-nums; }
.dpm .note { border-radius:0; border-top:1px solid var(--line); }
.dpm .note[data-expanded] { border-radius:9px; border-color:transparent; margin:4px 0; }
.dpm .note .disclosure { align-items:flex-start; justify-content:flex-start; gap:6px; padding:8px 5px; }
.dpm .note .disclosure > svg { margin-top:3px; color:var(--dim); }
.dpm .note .note-detail { padding:0 9px 9px 24px; }
.dpm .note-body { min-width:0; flex:1; }
.dpm .note-label { color:var(--ink); font-size:13px; font-weight:475; line-height:1.55; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
.dpm .note[data-expanded] .note-label { display:block; }
.dpm .note-byline { margin-top:5px; font-size:11px; }
.dpm .tag { font-size:11px; font-weight:500; border-radius:4px; padding:1px 5px; color:color-mix(in srgb,var(--tag) 66%,var(--ink)); background:color-mix(in srgb,var(--tag) 10%,transparent); }
.dpm [data-kind=Character] { --tag:#aa61d0; }
.dpm [data-kind=experience] { --tag:#178673; }
.dpm [data-kind=project] { --tag:var(--accent); }
.dpm [data-kind=reference] { --tag:#b57731; }
.dpm .usage-summary { padding:6px 5px 5px; }
.dpm .usage-summary .meter { height:4px; margin:6px 0; }
.dpm .usage-summary .meter span { display:block; background:var(--accent); width:0; height:100%; border-radius:6px; }
.dpm .search { display:flex; margin:6px 0; min-height:30px; padding-right:4px; align-items:center; }
.dpm .search input { font-size:12px; padding:4px 0; }
.dpm .editor { display:grid; gap:8px; margin-top:8px; }
.dpm .editor .textbox { display:block; min-height:30px; }
.dpm .editor textarea { display:block; resize:vertical; min-height:52px; }
.dpm .metadata { font-size:12px; color:var(--sub); margin:4px 0; }
.dpm .metadata dd { word-break:break-word; }
.dpm .interrupt { margin:7px 0; padding:9px; border:1px solid var(--line); border-radius:9px; }
.dpm .interrupt .row { margin-top:6px; }
.dpm .upgrade { margin:6px 0; padding:6px 9px; border-radius:8px; background:color-mix(in srgb,var(--accent) 6%,transparent); font-size:12px; }
.dpm .upgrade .action { padding-inline:2px; }
.dpm .tabs-title { font-weight:600; margin:9px 4px 0; }
.dpm.dpm-entry { container-type:normal; display:inline-flex; align-items:center; flex-shrink:0; }
.dpm .attention { color:var(--warn); font-weight:600; background:color-mix(in srgb,var(--warn) 12%,var(--base)); border-radius:7px; font-size:12px; line-height:17px; white-space:nowrap; padding:3px 7px; }
.dpm .attention:hover { color:var(--warn); background:color-mix(in srgb,var(--warn) 20%,var(--base)); }
.dpm .review-pop { position:fixed; inset:auto; inset-block-start:var(--dpm-top,52px); inset-inline-end:14px; width:min(355px,calc(100vw - 28px)); max-height:min(75dvh,680px,calc(100dvh - var(--dpm-top,52px) - 12px)); padding:12px; font:inherit; white-space:normal;
  color:var(--ink); margin:0; border-radius:14px; overflow:auto; overscroll-behavior:contain; box-shadow:0 8px 36px #0002; border:1px solid var(--line); background:var(--base); }
.dpm .review-pop .review-box { margin:7px 0 0; }
.dpm .review-pop .dpm { width:100%; }
.dpm .recovery-tools { margin:3px 0 0; border-top:1px solid var(--line); padding-top:3px; }
.dpm .recovery-body { padding:6px; overflow-wrap:anywhere; }
.dpm .recovery-body .row { margin-block:5px; }
.dpm .recovery-body p { margin-block:5px; }
.dpm .legacy-reason { color:var(--sub); font-size:12px; margin:4px 0; }
.dpm .destinations { margin-block:8px; }
.dpm .destinations .migration-list > div { padding-block:6px; border-bottom:1px solid var(--line); }
.dpm .migration-list { max-height:360px; overflow:auto; }
@media (max-width:560px) { .dpm .attention .word { display:none; } }
@container (max-width:255px) {
  .dpm .compare { grid-template-columns:minmax(0,1fr); gap:2px; }
  .dpm .compare dd { margin-bottom:4px; }
  .dpm .filter { padding-inline:4px; }
}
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

		// A cutoff must be exact, even one byte above a round KiB value.
		function limitSize(bytes = 4096) {
			return bytes % 1024 ? bytes.toLocaleString('en-US') + ' B' : (bytes / 1024).toLocaleString('en-US') + ' KiB';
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

		function useRecentMemories(sessionId, url, running, onPage, resetWorkspace) {
			const [result, setResult] = useState(null);
			const [revision, setRevision] = useState(0);
			const requested = useRef(false);
			const refresh = () => setRevision(current => current + 1);
			function manualRefresh() {
				requested.current = true;
				setResult(previous => ({ ...previous, refreshing: true }));
				refresh();
			}
			useEffect(() => subscribeRefresh(sessionId, discard => {
				if (discard) {
					setResult({ hidden: true });
					resetWorkspace();
				}
				refresh();
			}), [sessionId]);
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
							if (!signal.aborted) setResult([401, 403, 404].includes(response.status) ? { hidden: true } : { failed: true });
							return;
						}
						if (!response.ok) {
							const failure = await response.json().catch(() => ({}));
							if (response.status === 409 && ['stale', 'migration-owner'].includes(failure.error)) {
								// The workspace changed while the Host read the panel.
								// Drop the old notes before fetching the current scope.
								if (!signal.aborted) {
									setResult({ hidden: true });
									resetWorkspace();
									if (failures++ < 5) timer = setTimeout(read, 750);
								}
								return;
							}
							if (['recovery','rollback-changed'].includes(failure.error)) { setResult({failed:true,error:failure.error}); return; }
							throw new Error();
						}
						const data = await response.json();
						if (!Array.isArray(data.items) || !data.types || !Array.isArray(data.reviews) || !Array.isArray(data.issues)
							|| !Array.isArray(data.context?.files) || !Array.isArray(data.context?.omitted)
							|| !Array.isArray(data.context?.truncated) || !Number.isSafeInteger(data.offset)) throw new Error();
						if (signal.aborted) return;
						failures = 0;
						setResult({ ...data, refreshed: requested.current });
						requested.current = false;
						onPage(data.offset, data);
						if (data.pending || data.migration?.phase) timer = setTimeout(read, data.migration?.phase ? 500 : 1000);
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
						setState({ action, error: Object.hasOwn(messages, data.error) ? data.error : 'actionFailed' });
						if (response.status === 409) invalidate(sessionId);
						return;
					}
					setState({ message, status:data.status, directory: data.directory, backup:action==='open-backup' });
					if (!['open', 'open-backup', 'replacement-detail'].includes(action)) invalidate(sessionId);
					return data;
				} catch {
					if (!signal.aborted) setState({ action, error: action === 'open' ? 'openFailed' : 'actionFailed' });
				} finally {
					if (request.current === controller) request.current = null;
				}
			}
			return [state, run, () => {
				request.current?.abort();
				request.current = null;
				setState({});
			}];
		}

		function Notice({ t, code }) {
			return h('div', { className: 'notice', role: 'alert', 'data-issue': '' }, glyph(Warning), t(code));
		}
		function FolderPath({ directory, t, backup = false }) {
			const { copied, onCopy } = useClipboardCopy(directory);
			if (backup) return h('div', { role: 'status', className: 'notice' },
				t('backupHost'),
				h('code', { className: 'backup-path' }, directory),
				button(t(copied ? 'copied' : 'copy'), onCopy, { icon: copied ? Check : Copy })
			);
			return h('div', { role: 'status', className: 'notice' }, t('unavailable'),
				h('div', { className: 'row' },
					h('input', { readOnly: true, value: directory, title: directory, className: 'path',
						'aria-label': t('path'), onFocus: event => event.target.select() }),
					button(t(copied ? 'copied' : 'copy'), onCopy, { icon: copied ? Check : Copy })));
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
		const kinds = ['Character', 'experience', 'project', 'reference'];
		const formatTime = (iso, short = false) =>
			!iso
				? ''
				: new Date(iso).toLocaleString(
						undefined,
						short
							? { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
							: { dateStyle: 'medium', timeStyle: 'medium' }
					);
		const tag = (kind, t) => h('span', { className: 'tag', 'data-kind': kind, title: kind }, t(kind));

		function Source({ row, t }) {
			const source = (session, time) =>
				h(
					'div',
					{ className: 'dim' },
					h('span', null, formatTime(time) || t('legacy')),
					session && h('div', null, t('session'), ' · ', session)
				);
			return h(
				'details',
				null,
				h('summary', null, t('decisionSource'), ' · ', formatTime(row.at, true) || t('legacy')),
				h(
					'div',
					{ className: 'source-meta' },
					row.current?.detail && h('p', null, t('currentValue'), ' · ', row.current.detail),
					row.proposed.detail && h('p', null, t('newValue'), ' · ', row.proposed.detail),
					source(row.sessionId, row.at)
				)
			);
		}

		function actionable(row) {
			return !row.alternative && row.state !== 'protected' && !(row.state === 'missing' && row.op === 'delete');
		}
		function Decision({ row, run, busy, t }) {
			if (!actionable(row)) return null;
			const { current, proposed, state, id } = row;
			const missing = state === 'missing';
			const stale = state === 'changed';
			const deleting = row.op === 'delete';
			const showDetail = current && current.text === proposed.text && current.detail !== proposed.detail;
			const showType = current && current.type !== proposed.type;
			const text = (value, op) => (op === 'delete' ? t('suggestDelete') : value.text);
			const summary = (value, op, showTag) =>
				h(
					Fragment,
					null,
					showTag && tag(value.type, t),
					showTag && ' ',
					text(value, op),
					value.key && value.key !== row.key && h('div', { className: 'dim' }, t('topic'), ' · ', value.key),
					showDetail && op !== 'delete' && h('div', { className: 'topic' }, value.detail || t('noDetail'))
				);
			const positive = stale ? 'recheck' : missing ? 'recreate' : 'accept';
			const negative = stale || missing ? 'discardDraft' : 'keep';
			const confirm = stale ? 'recheck' : missing ? 'acceptNew' : deleting ? 'confirm' : 'accept';
			const classes = !stale && deleting ? 'confirm' : 'strong';
			return h(
				'article',
				{ className: 'decision' },
				h('h4', { className: 'row wrap' }, tag(proposed.type, t), row.key),
				h(
					'dl',
					{ className: 'compare' },
					h('dt', null, t('currentValue')),
					h('dd', null, current ? summary(current, 'current', showType) : t('missing')),
					h('dt', null, t('newValue')),
					h('dd', { className: deleting ? 'danger' : 'proposed' }, summary(proposed, row.op, showType))
				),
				h(Source, { row, t }),
				stale && h('div', { className: 'hint' }, t('changed')),
				deleting && !stale && h('div', { className: 'hint' }, t('removeHelp')),
				h(
					'div',
					{ className: 'row wrap buttons' },
					button(
						t(confirm),
						() => run(positive, { id }, t(stale ? 'checked' : deleting ? 'deleted' : 'updated')),
						{
							className: classes,
							disabled: busy,
							icon: stale ? Refresh : deleting ? Trash : Check,
						}
					),
					button(t(negative), () => run('reject', { id }, t(negative === 'keep' ? 'kept' : 'dropped')), {
						disabled: busy,
					})
				)
			);
		}

		function Decisions({ data, t, run, busy }) {
			const [closed, close] = useState('');
			const rows = data.reviews?.filter(actionable);
			if (!rows?.length) return null;
			const revision = rows.map((row) => row.id).join('/');
			const open = closed !== revision;
			return h(
				'section',
				{ className: 'review-box', 'aria-label': t('review') },
				h(
					'button',
					{
						type: 'button',
						className: 'disclosure review-head',
						'aria-expanded': open,
						onClick: () => close(open ? revision : ''),
					},
					h('span', { className: 'row' }, glyph(Warning, 16), t('review')),
					h('span', { className: 'row' }, rows.length, '/10', glyph(open ? Up : Down, 14))
				),
				open &&
					h(
						Fragment,
						null,
						h('div', { className: 'hint' }, t(rows.length >= 10 ? 'full' : 'safety')),
						rows.map((row) => h(Decision, { key: row.id, row, t, run, busy }))
					)
			);
		}

		function Editor({ item, t, run, busy, close }) {
			const [key, setKey] = useState(item.key ?? 'legacy');
			const [type, setType] = useState(item.type ?? 'project');
			const [text, setText] = useState(item.text ?? '');
			const [detail, setDetail] = useState(item.detail ?? '');
			const bytes = (value) => new TextEncoder().encode(value.trim()).length;
			const textBytes = bytes(text),
				detailBytes = bytes(detail);
			const keyValid = /^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,47}$/u.test(key.trim());
			const singleLine = !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(text.trim());
			const within = textBytes > 0 && textBytes <= 384 && detailBytes <= 4096;
			const counter = (value, limit) =>
				h('span', { className: value > limit ? 'danger' : 'dim' }, value, ' / ', limit, ' ', t('bytes'));
			const field = (label, child, hint) =>
				h(
					'label',
					{ className: 'field' },
					h('span', { className: 'quiet' }, t(label)),
					h('span', { className: 'textbox' }, child),
					hint
				);
			async function save() {
				const result = await run(
					'edit',
					{
						id: item.id,
						type,
						key: key.trim(),
						text: text.trim(),
						...(detail.trim() && { detail: detail.trim() }),
					},
					t('updated')
				);
				if (result) close();
			}
			return h(
				'div',
				{ className: 'editor' },
				h('span', { className: 'dim' }, t('editHelp')),
				field(
					'category',
					h(
						'select',
						{ value: type, onChange: (e) => setType(e.target.value), disabled: busy },
						kinds.map((k) => h('option', { key: k, value: k }, t(k) + ' · ' + k))
					)
				),
				field(
					'topic',
					h('input', {
						value: key,
						'aria-invalid': !keyValid,
						onChange: (e) => setKey(e.target.value),
						disabled: busy,
					}),
					h('span', { className: keyValid ? 'dim' : 'danger' }, t('topicRules'))
				),
				field(
					'description',
					h('textarea', {
						value: text,
						'aria-invalid': !singleLine || !textBytes || textBytes > 384,
						rows: 2,
						onChange: (e) => setText(e.target.value),
						disabled: busy,
					}),
					singleLine ? counter(textBytes, 384) : h('span', { className: 'danger' }, t('lineRules'))
				),
				field(
					'detail',
					h('textarea', {
						value: detail,
						'aria-invalid': detailBytes > 4096,
						rows: 3,
						onChange: (e) => setDetail(e.target.value),
						disabled: busy,
					}),
					counter(detailBytes, 4096)
				),
				h(
					'div',
					{ className: 'row wrap' },
					button(t('save'), save, {
						className: 'strong',
						disabled: busy || !keyValid || !singleLine || !within,
					}),
					button(t('cancel'), close, { disabled: busy })
				)
			);
		}

		// The host handle (and React key) changes with the file's contents.
		// Read details independently so opening another note cannot drop a
		// read, dismiss a write confirmation or clear the folder path.
		function MemoryRow({ item, sessionId, t, run, busy }) {
			const restoreDeleteFocus = useRef(false);
			const [mode, setMode] = useState('');
			const [body, setBody] = useState(item.hasDetail ? null : '');
			const [failed, setFailed] = useState(false);
			const request = useRef(null);
			useEffect(() => () => request.current?.abort(), [sessionId, item.id]);
			const { copied, onCopy } = useClipboardCopy(item.text + (body ? '\n\n' + body : ''));
			const id = useId();
			async function readDetails() {
				if (body !== null || request.current) return;
				const controller = new AbortController();
				request.current = controller;
				const { signal } = controller;
				setFailed(false);
				try {
					const response = await fetch(endpoint(sessionId), {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({ action: 'detail', id: item.id }),
						signal,
					});
					if (signal.aborted) return;
					if (response.status === 409) invalidate(sessionId);
					if (!response.ok) throw new Error();
					const data = await response.json();
					if (typeof data.detail !== 'string') throw new Error();
					if (!signal.aborted) setBody(data.detail);
				} catch {
					if (!signal.aborted) setFailed(true);
				} finally {
					if (request.current === controller) request.current = null;
				}
			}
			function expand() {
				if (mode) {
					setMode('');
					return;
				}
				setMode('read');
				return readDetails();
			}
			const meta = (key, value) => h(Fragment, null, h('dt', null, t(key)), h('dd', null, value || t('unknown')));
			const close = () => {
				restoreDeleteFocus.current = mode === 'delete';
				setMode('read');
			};
			return h(
				'div',
				{ className: 'note', 'data-expanded': mode ? '' : undefined },
				h(
					'button',
					{
						type: 'button',
						className: 'disclosure',
						'aria-expanded': !!mode,
						'aria-controls': id,
						onClick: expand,
					},
					glyph(mode ? Down : Right, 14),
					h(
						'span',
						{ className: 'note-body' },
						h('span', { className: 'note-label' }, item.text),
						h(
							'span',
							{ className: 'row wrap note-byline dim' },
							tag(item.type, t),
							h('span', null, item.key),
							(item.updatedAt || item.extractedAt) && h('span',
								{ style: { marginInlineStart: 'auto' } },
								formatTime(item.updatedAt || item.extractedAt, true)
							)
						)
					)
				),
				mode &&
					h(
						'div',
						{ id, className: 'note-detail' },
						body === null &&
							(failed
								? h(
										'div',
										{ className: 'row', role: 'alert' },
										t('failed'),
										button(t('retry'), readDetails, { icon: Refresh })
									)
								: h('div', { className: 'dim', role: 'status' }, t('loadingMemory'))),
						body && h('div', { className: 'topic' }, body),
						!item.sessionId && !item.extractedAt && !item.updatedAt && !item.confirmedAt
							? h('div', { className: 'dim' }, t('legacy'))
							: h(
							'dl',
							{ className: 'metadata compare' },
							meta('session', item.sessionId),
							meta('extracted', formatTime(item.extractedAt)),
							meta('modified', formatTime(item.updatedAt)),
							item.confirmedAt && meta('confirmed', formatTime(item.confirmedAt))
						),
						h('div', { className: 'dim' }, item.file),
						item.protected && !item.preview && h('div', { className: 'hint' }, t('protected')),
						mode === 'edit'
							? h(Editor, { item: { ...item, detail: body }, t, run, busy, close })
							: mode === 'delete'
								? h(
										'div',
										{
											className: 'confirm-box',
											onKeyDown: (e) => {
												if (e.key === 'Escape') close();
											},
										},
										h('p', { className: 'quiet' }, t('ask', { file: item.file })),
										h('p', { className: 'dim' }, t('removeHelp')),
										h(
											'div',
											{ className: 'row wrap' },
											button(t('confirm'), () => run('delete', { id: item.id }, t('deleted')), {
												className: 'confirm',
												disabled: busy,
											}),
											button(t('cancel'), close, { autoFocus: true, disabled: busy })
										)
									)
								: h(
										'div',
										{ className: 'row wrap actions' },
										button(t(copied ? 'copied' : 'copyItem'), onCopy, {
											icon: copied ? Check : Copy,
											disabled: body === null,
										}),
										!item.protected &&
											button(t('edit'), () => setMode('edit'), {
												icon: Index,
												disabled: busy || body === null,
											}),
										!item.protected &&
											button(t('remove'), () => setMode('delete'), {
												icon: Trash,
												disabled: busy,
												className: 'danger',
												ref: (node) => {
													if (node && restoreDeleteFocus.current) {
														restoreDeleteFocus.current = false;
														node.focus();
													}
												},
											})
									)
					)
			);
		}

		function Search({ value, change, label, t }) {
			const [draft, setDraft] = useState(value);
			const timer = useRef(null);
			useEffect(() => {
				setDraft(value);
				return () => clearTimeout(timer.current);
			}, [value]);
			function edit(next) {
				clearTimeout(timer.current);
				setDraft(next);
				if (!next) change('');
				else if (next !== value) timer.current = setTimeout(() => change(next), 250);
			}
			return h(
				'div',
				{ className: 'textbox search' },
				h('input', {
					type: 'text',
					placeholder: t(label),
					'aria-label': t(label),
					value: draft,
					maxLength: 256,
					onChange: (e) => edit(e.target.value),
				}),
				draft && button(t('clearSearch'), () => edit(''), { icon: Close, compact: true })
			);
		}

		function Pager({ count, start, total, go, t }) {
			return (
				total > count &&
				h(
					'div',
					{ className: 'row pagination dim' },
					button(t('previous'), () => go(Math.max(0, start - count)), {
						compact: true,
						icon: Left,
						disabled: !start,
					}),
					Math.floor(start / count) + 1 + ' / ' + Math.ceil(total / count),
					button(t('next'), () => go(start + count), {
						compact: true,
						icon: Right,
						disabled: start + count >= total,
					})
				)
			);
		}


		function migrationReason(t, reason) {
			const key = ['sensitive', 'excluded'].includes(reason) ? 'legacy-' + reason : reason;
			return t(Object.hasOwn(messages, key) ? key : 'unclassified');
		}

		function Destinations({ data, t, goto, count }) {
			const result = data.migrationRows;
			return h(
				'details',
				{
					className: 'destinations',
					onToggle: (e) => {
						if (e.currentTarget.open && !result) goto({ reportOffset: 0 });
						if (!e.currentTarget.open) goto({ reportOffset: undefined });
					},
				},
				h('summary', null, t('migrationReport')),
				data.migration.zip && h('div', { className: 'dim' },
					h('p', null, t('backupStatus', data.migration.zip)),
					data.migration.zip.name,
					h('p', null, t('upgradeRestore'))
				),
				data.migration.indexFile &&
					data.migration.indexFile !== 'MEMORY.md' &&
					h('p', { className: 'dim' }, t('oldIndex', { name: data.migration.indexFile })),
				!result
					? h('span', { className: 'dim' }, t('loadingMemory'))
					: h(
							Fragment,
							null,
							h(
								'div',
								{ className: 'migration-list' },
								result.rows.map((row, n) =>
									h(
										'div',
										{ key: result.offset + n },
										h('div', { className: 'dim' }, row.file, row.line ? ' · ' + row.line : ''),
										h('div', { className: 'legacy-reason' }, migrationReason(t, row.reason)),
										row.text && h('div', { className: 'quiet' }, row.text),
										row.target && h('div', { className: 'dim' }, row.target)
									)
								)
							),
							h(Pager, {
								t,
								count,
								start: result.offset,
								total: result.total,
								go: (reportOffset) => goto({ reportOffset }),
							})
						)
			);
		}

		// Migration never opens a panel or creates work for the user. Only an
		// explicit request exposes the read-only history and recovery controls.
		const recoveryActions = new Set(['open-backup', 'retry-migration', 'migrate', 'rollback']);
		function Migration({ data, run, busy, t, goto, count, action }) {
			const [expanded, setExpanded] = useState(false);
			const [confirm, setConfirm] = useState(null);
			const toggleRef = useRef(null);
			const id = useId();
			const info = data.migration;
			if (!info || (info.preview && !info.issue && !info.rolledBack)) return null;
			const rollback = confirm !== null && confirm === data.version && !info.historyUnavailable && !info.preview;
			const label = info.rolledBack ? 'rolledBack' : info.issue ? 'upgradePaused' : 'backupRecovery';
			const open = button(t('open-backup'), () => run('open-backup'), { disabled: busy, icon: Folder });
			const path = action.backup && action.directory &&
				h(FolderPath, { directory: action.directory, t, backup: true });

			function collapse() {
				setConfirm(null);
				setExpanded(false);
				goto({ reportOffset: undefined });
			}
			function cancel() {
				setConfirm(null);
				toggleRef.current?.focus({ preventScroll: true });
			}
			function preview() {
				const reason = info.issue && Object.hasOwn(messages, info.issue) ? info.issue : 'migrationHelp';
				return h(Fragment, null,
					h('div', { className: 'quiet' }, t(reason)),
					h('div', { className: 'row wrap' },
						info.rolledBack && info.id && !info.issue &&
							button(t('migrate'), () => run('migrate', { id: info.id }), { disabled: busy }),
						info.issue && !info.rolledBack && info.id &&
							button(t('upgradeRetry'), () => run('retry-migration', { id: info.id }), { disabled: busy }),
						(info.zip || info.preservedZip || info.issue === 'recovery') && open
					),
					path,
					info.preservedZip && h('div', { className: 'dim' }, info.preservedZip.name)
				);
			}
			function confirmRollback() {
				return h('div', {
					className: 'confirm-box',
					onKeyDown: (e) => {
						if (e.key === 'Escape' && !busy) {
							e.stopPropagation();
							cancel();
						}
					},
				},
					h('p', { className: 'quiet' }, t('rollbackHelp')),
					h('div', { className: 'row wrap' },
						button(t('rollback'), async () => {
							if (await run('rollback', { id: confirm })) collapse();
						}, { className: 'confirm', disabled: busy }),
						button(t('cancel'), cancel, { autoFocus: true, disabled: busy })
					)
				);
			}
			function summary() {
				return h(Fragment, null,
					h('div', { className: 'quiet' }, t('migrationDone', info)),
					info.zip ? h('div', { className: 'row wrap' }, open)
						: h('div', { className: 'dim' }, t('backup'), ' · ', info.backup),
					path,
					info.historyUnavailable
						? h('div', { className: 'quiet' }, t('historyUnavailable'))
						: h(Fragment, null,
							(info.count > 0 || info.zip) && h(Destinations, { data, t, goto, count }),
							button(t('rollback'), () => {
								if (data.migrationRows) goto({ reportOffset: undefined });
								setConfirm(data.version);
							}, { disabled: busy })
						)
				);
			}
			return h('div', { className: 'recovery-tools' },
				h('button', {
					type: 'button', className: 'disclosure', 'aria-expanded': expanded,
					'aria-controls': id, ref: toggleRef,
					onClick: () => expanded ? collapse() : setExpanded(true),
				}, h('span', null, t(label)), glyph(expanded ? Down : Right, 14)),
				h('div', { id, hidden: !expanded, className: 'recovery-body' },
					expanded && (info.preview ? preview() : rollback ? confirmRollback() : summary()),
					expanded && action.error && recoveryActions.has(action.action) &&
						h(Notice, { code: action.error, t })
				)
			);
		}

		// Optional host capabilities. Use the active profile and its registry
		// policy. Only a version string and check time ever go into storage.
		const packageName = 'dsh-project-automemory';
		const checks = new Map();
		let services;
		const day = 86400000;
		const stable = (version) =>
			typeof version === 'string' &&
			/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u.test(version) &&
			version.split('.').every((v) => Number.isSafeInteger(Number(v)));
		function newer(candidate, installed) {
			if (!stable(candidate) || !stable(installed)) return false;
			const parts = installed.split('.').map(Number);
			for (const [index, value] of candidate.split('.').map(Number).entries()) {
				if (value !== parts[index]) return value > parts[index];
			}
			return false;
		}
		async function checkUpdate(profile) {
			const api = services.remote?.pluginManager;
			if (!api?.listVersions || !api.listBundles || !profile) return;
			const key = 'dsh.projectMemory.versions.v1.' + profile;
			const bundles = await api.listBundles({});
			const row = bundles?.ok && bundles.value?.find((row) => row.name === packageName);
			if (
				!row ||
				row.update !== 'registry' ||
				row.availability !== 'profile' ||
				!stable(row.version) ||
				!row.enabled ||
				row.readOnlyReason
			)
				return;
			const id = key + '.' + row.version;
			let last;
			try {
				last = JSON.parse(localStorage.getItem(id));
			} catch {
				/* optional */
			}
			if (!(
				Number.isSafeInteger(last?.at) &&
				last.at <= Date.now() &&
				last.at > Date.now() - day &&
				(last.version === undefined || newer(last.version, row.version))
			)) {
				const answer = await api.listVersions(packageName, {});
				const value = answer?.ok && answer.value;
				if (value?.status !== 'listed' || value.installed !== row.version || !Array.isArray(value.versions))
					return;
				let version;
				for (const v of value.versions) {
					if (
						v?.bundle &&
						!v.incompatible &&
						!v.deprecated &&
						!v.prerelease &&
						newer(v.version, version || row.version)
					) {
						version = v.version;
					}
				}
				last = { at: Date.now(), version };
				try {
					localStorage.setItem(id, JSON.stringify(last));
				} catch {
					/* memory only */
				}
			}
			const seen = key + '.seen';
			return { ...last, seen };
		}
		function Upgrade({ profile, t }) {
			const [update, setUpdate] = useState(null);
			useEffect(() => {
				let alive = true;
				let timer;
				setUpdate(null);
				function refresh() {
					if (
						!profile ||
						document.hidden ||
						!alive ||
						(typeof navigator !== 'undefined' && navigator.onLine === false)
					)
						return;
					clearTimeout(timer);
					let state = checks.get(profile);
					if (!state || state.until <= Date.now() || state.until > Date.now() + day) {
						state = {
							until: Date.now() + day,
							check: checkUpdate(profile).catch(() => undefined),
							ignored: state?.ignored,
						};
						checks.set(profile, state);
					}
					state.check.then((value) => {
						if (!value && checks.get(profile) === state) checks.delete(profile);
						if (!alive) return;
						if (!value) {
							// A failed query must not suppress checks after reconnect.
							timer = setTimeout(refresh, 15 * 60000);
							return;
						}
						if (checks.get(profile) !== state) return;
						state.until = value.at + day;
						timer = setTimeout(refresh, Math.max(1, state.until - Date.now()));
						let ignored = state.ignored;
						try {
							ignored ||= localStorage.getItem(value.seen);
						} catch {
							/* memory only */
						}
						setUpdate(!value.version || ignored === value.version ? null : { ...value, profile });
					});
				}
				refresh();
				document.addEventListener('visibilitychange', refresh);
				window.addEventListener('online', refresh);
				return () => {
					alive = false;
					clearTimeout(timer);
					document.removeEventListener('visibilitychange', refresh);
					window.removeEventListener('online', refresh);
				};
			}, [profile]);
			if (!update || profile !== update.profile) return null;
			function dismiss() {
				const state = checks.get(profile);
				if (state) state.ignored = update.version;
				try {
					localStorage.setItem(update.seen, update.version);
				} catch {
					/* memory only */
				}
				setUpdate(null);
			}
			const open = () => {
				const navigation = services.get?.('pluginNavigation');
				if (navigation?.openBundle) navigation.openBundle(packageName);
				else services.get?.('layout')?.selectPanel?.('plugins');
				dismiss();
			};
			return h(
				'div',
				{ className: 'upgrade', role: 'status' },
				h('div', null, t('new-version', { version: update.version })),
				h(
					'div',
					{ className: 'row wrap spread' },
					button(t('managePlugin'), open, { className: 'accent' }),
					button(t('ignore'), dismiss)
				)
			);
		}

		function Repair({ data, t, busy, run }) {
			const [confirm, setConfirm] = useState(false);
			if (
				!data.issues.some((code) =>
					['index-missing', 'index-mismatch', 'record-invalid', 'source-limit', 'repair-skipped'].includes(code)
				)
			)
				return null;
			return confirm
				? h(
						'div',
						{
							className: 'interrupt',
							onKeyDown: (e) => {
								if (e.key === 'Escape' && !busy) {
									e.stopPropagation();
									setConfirm(false);
								}
							},
						},
						h('div', { className: 'quiet' }, t('repairHelp')),
						h(
							'div',
							{ className: 'row wrap' },
							button(
								t('rebuild'),
								async () => {
									if (await run('rebuild', { id: data.version }, t('repaired'))) setConfirm(false);
								},
								{ className: 'strong', disabled: busy }
							),
							button(t('cancel'), () => setConfirm(false), { autoFocus: true, disabled: busy })
						)
					)
				: button(t('rebuild'), () => setConfirm(true), { disabled: busy });
		}

		function Memories({ sessionId, running, t, compact = false }) {
			const display = useRef();
			const [page, setPage] = useState({ offset: 0, type: '', q: '' });
			const goto = (fields) => setPage((previous) => ({ ...previous, ...fields }));
			const [action, run, clear] = useAction(sessionId);
			function resetWorkspace() {
				clear();
				display.current = undefined;
				setPage({ offset: 0, type: '', q: '' });
			}
			const url =
				endpoint(sessionId) +
				'&offset=' +
				page.offset +
				'&type=' +
				page.type +
				'&q=' +
				encodeURIComponent(page.q) +
				(page.reportOffset === undefined ? '' : '&reportOffset=' + page.reportOffset);
			const [data, retry] = useRecentMemories(sessionId, url, running, (offset, snapshot) => {
				const key = snapshot.defaultCount + '/' + snapshot.recentLimit;
				const previous = display.current;
				const switched = previous && previous.libraryId !== snapshot.libraryId;
				if (switched) resetWorkspace();
				display.current = { key, libraryId: snapshot.libraryId };
				if (switched) return;
				const changed = previous && previous.key !== key;
				if (changed && (page.offset || page.reportOffset))
					goto({ offset: 0, reportOffset: page.reportOffset === undefined ? undefined : 0 });
				else if (offset !== page.offset) setPage((current) => (current === page ? { ...current, offset } : current));
			}, resetWorkspace);
			if (data?.hidden) return null;
			if (!data)
				return h(
					'div',
					{ className: 'dpm' },
					style(),
					h('span', { className: 'dim', role: 'status' }, t('loadingMemory'))
				);
			if (data.failed)
				return h(
					'div',
					{ className: 'dpm' },
					style(),
					h(
						'div',
						{ className: 'row quiet' },
						t(data.error || 'failed'),
						button(t('retry'), retry, { icon: Refresh })
					),
					data.error &&
						button(t('open-backup'), () => run('open-backup'), { icon: Folder, disabled: action.busy }),
					action.error && h(Notice, { code: action.error, t }),
					action.directory && h(FolderPath, { directory: action.directory, t, backup: true })
				);
			const { items, total, paused, disabled, pending, undo, context } = data;
			const pageSize = data.defaultCount;
			function chooseCount(event) {
				const count = Number(event.target.value);
				if (counts.includes(count) && count !== pageSize)
					return run('page-size', { count, previous: pageSize });
			}
			const start = data.offset,
				end = start + items.length;
			const label = t(disabled ? 'off' : paused ? 'paused' : pending ? 'pending' : 'autoSession');
			const busy = !!action.busy || !!data.disconnected;
			const status = h(
				Fragment,
				null,
				data.disconnected &&
					h(
						'div',
						null,
						h(Notice, { code: 'reconnecting', t }),
						button(t('retry'), retry, { icon: Refresh })
					),
				action.error && !data.issues.includes(action.error) && (!data.migration || !recoveryActions.has(action.action)) &&
					h(Notice, { code: action.error, t }),
				action.message &&
					h(
						'div',
						{ className: 'notice', role: 'status' },
						action.status === 'pending'
							? t('stillPending')
							: action.status === 'duplicate'
								? t('duplicate')
								: action.message
					),
				data.issues.map((code) =>
					h(Notice, { key: code, code: Object.hasOwn(messages, code) ? code : 'unchecked', t })
				),
				data.canRetry &&
					button(t('retryReview'), () => run('retry', {}, t('retried')), {
						icon: Refresh,
						className: 'accent',
						disabled: busy,
					}),
				h(Decisions, { data, t, run, busy })
			);
			if (compact)
				return h(
					'div',
					{ className: 'dpm' },
					style(),
					status,
					h(Repair, { data, t, run, busy }),
					data.reviews.some((row) => row.state === 'protected') &&
						button(t('open'), () => run('open'), { disabled: busy, icon: Folder }),
					!action.backup && action.directory && h(FolderPath, { directory: action.directory, t }),
					!data.reviews.length &&
						!data.issues.length &&
						!data.migration?.preview &&
						h('div', { className: 'hint' }, t('emptyReview'))
				);
			const memoryCount = context.total;
			const loaded = t(context.preview ? 'willLoad' : 'loaded', { count: context.count });
			return h(
				'div',
				{ className: 'dpm' },
				style(),
				status,
				h(Repair, { data, t, run, busy }),
				h(
					'div',
					{ className: 'row wrap status-line' },
					h('span', { className: 'quiet', role: 'status' }, label),
					!disabled &&
						toggle(
							t('autoSession'),
							!paused,
							() => run('pause', { paused: !paused }),
							busy,
							t(paused ? 'resumeHint' : 'pauseHint')
						),
					(data.refreshing || data.refreshed) &&
						h(
							'span',
							{ role: 'status', className: 'dim' },
							t(data.refreshing ? 'refreshing' : 'refreshed')
						),
					button(
						t('refresh'),
						() => {
							clear();
							retry();
						},
						{
							icon: data.refreshed ? Check : Refresh,
							compact: true,
							disabled: action.busy || data.refreshing,
						}
					)
				),
				!running && !disabled && !paused &&
					['user-too-long', 'answer-too-long'].includes(data.extractionNotice) &&
					h('div', { className: 'notice', role: 'status' }, t(data.extractionNotice, { limit: limitSize(data.extractionLimitBytes) })),
				disabled &&
					h(
						'div',
						{ className: 'dim', style: { margin: '0 6px 7px' } },
						disabled !== 'off' && t(disabled),
						' ',
						t('configHint')
					),
				paused && !disabled && h('div', { className: 'dim', style: { margin: '0 6px 7px' } }, t('resumeHint')),
				!context.disabled && !data.issues.includes('index-limit') &&
					h(
						'div',
						{ className: 'usage-summary' },
						h(
							'div',
							{ className: 'row spread wrap quiet' },
							h('span', null, loaded),
							h('span', { className: 'dim' }, size(context.bytes))
						),
						h(
							'div',
							{
								className: 'meter',
								role: 'meter',
								'aria-label': t('autoLoad'),
								'aria-valuemin': 0,
								'aria-valuemax': 256,
								'aria-valuenow': context.count,
								'aria-valuetext': loaded,
							},
							h('span', { style: { width: (context.count / 256) * 100 + '%' } })
						),
						h('div', { className: 'dim' }, t('loadHelp', { total: memoryCount })),
						context.truncated.length > 0 &&
							h('div', { className: 'notice', role: 'status' }, t('partialIndex', context))
					),
				data.extractionUsage && h(ExtractionStats, { usage: data.extractionUsage, t }),
				h(Upgrade, { profile: data.profile, t }),
				h(
					'div',
					{ className: 'row spread wrap tabs-title' },
					t(page.q.trim() ? 'recentMatches' : 'recent'),
					h('span', { className: 'dim' }, t('showing', { shown: start && items.length > 1 ? start + 1 + '–' + end : end, total }))
				),
				!!memoryCount &&
					h(
						Fragment,
						null,
						h(
							'div',
							{ className: 'row wrap filters', role: 'group', 'aria-label': t('category') },
							['', ...kinds].map((type) =>
								button(
									h(
										Fragment,
										null,
										t(type || 'all'),
										h('small', null, type ? data.types[type] : data.allCount ?? memoryCount)
									),
									() => goto({ type, offset: 0 }),
									{ key: type, className: 'filter', 'aria-pressed': page.type === type }
								)
							)
						),
						h(Search, { key: data.libraryId, value: page.q, label: 'search', t, change: (q) => goto({ q, offset: 0 }) })
					),
				!total &&
					!data.migration?.preview &&
					!pending &&
					!data.issues.length &&
					h(
						'div',
						{ className: 'notice' },
						t(memoryCount ? 'noMatch' : 'empty'),
						!memoryCount && h('div', { className: 'hint' }, t('emptyTip'))
					),
				items.map((item) => h(MemoryRow, { key: item.id, item, sessionId, run, busy, t })),
				h(Pager, { t, count: pageSize, start, total, go: (offset) => goto({ offset }) }),
				undo &&
					button(t('undoLast'), () => run('undo', { id: undo.id }, t('undone')), {
						disabled: busy,
						className: 'accent',
						title: undo.keys.join(' · '),
					}),
				h(
					'div',
					{ className: 'row spread wrap tools' },
					button(t(action.action === 'open' ? 'opening' : 'open'), () => run('open'), {
						icon: Folder,
						disabled: action.busy,
					}),
					h(
						'select',
						{ value: pageSize, onChange: chooseCount, 'aria-label': t('choose'),
							disabled: busy || !data.canSetPageSize, title: !data.canSetPageSize ? t('readOnly') : undefined },
						counts.map((n) => h('option', { key: n, value: n }, t('count', { count: n })))
					)
				),
				!action.backup && action.directory && h(FolderPath, { directory: action.directory, t }),
				data.migration &&
					h(Migration, {
						key: data.migration.backup ?? 'new',
						data,
						t,
						run,
						busy,
						goto,
						count: pageSize,
						action,
					})
			);
		}

		// Header, collapsed section and dock share one lightweight reader even
		// when the conversation or its extraction is idle. No drafts are cached.
		const readers = new Map();
		function watch(sessionId, cwd, listener) {
			const key = JSON.stringify([sessionId, cwd]);
			let entry = readers.get(key);
			if (!entry) {
				const observers = new Set();
				const controller = new AbortController();
				const { signal } = controller;
				let timer,
					loading = false,
					queued = false,
					failures = 0;
				function notify(value) {
					entry.value = value;
					for (const callback of observers) callback(value);
				}
				function refreshPanels(discard = false) {
					for (const fn of refreshers.get(sessionId) ?? []) if (!fn.isPoll) fn(discard);
				}
				async function refresh() {
					if (document.hidden || signal.aborted) return;
					if (loading) {
						queued = true;
						return;
					}
					loading = true;
					clearTimeout(timer);
					try {
						const url =
							'api/project-memory/recent?manage=1&updates=1&sessionId=' + encodeURIComponent(sessionId);
						const response = await fetch(url, { signal, cache: 'no-store' });
						if ([400, 401, 403, 404].includes(response.status)) {
							if (!signal.aborted) {
								if (entry.value && !entry.value.hidden) refreshPanels(true);
								notify({ hidden: true });
								// A registry may still be loading, or the Session may
								// be between workspaces without a change in cwd.
								if (response.status === 404 && failures++ < 3 &&
									(await response.json().catch(() => ({}))).error === 'no-session' && !signal.aborted)
									timer = setTimeout(refresh, 4000);
							}
							return;
						}
						if (response.status === 409) {
							if (signal.aborted) return;
							if (!entry.value?.hidden) refreshPanels(true);
							notify({ hidden: true });
							timer = setTimeout(refresh, Math.min(1200 * 2 ** failures++, 30000));
							return;
						}
						if (!response.ok) throw new Error();
						const value = await response.json();
						if (signal.aborted) return;
						const previous = entry.value;
						notify(value);
						if (
							previous &&
							(previous.hidden || previous.libraryId !== value.libraryId || previous.stamp !== value.stamp ||
								previous.issue !== value.issue || previous.upgrading !== value.upgrading ||
								previous.extractionNotice !== value.extractionNotice ||
								previous.extractionLimitBytes !== value.extractionLimitBytes ||
								previous.pending !== value.pending)
						) {
							refreshPanels(previous.libraryId !== value.libraryId);
						}
						failures = 0;
						timer = setTimeout(refresh, value.pending ? 800 : 4000);
					} catch {
						if (!signal.aborted) {
							notify({ error: true });
							timer = setTimeout(refresh, Math.min(1200 * 2 ** failures++, 30000));
						}
					} finally {
						loading = false;
						if (queued && !signal.aborted) {
							queued = false;
							void refresh();
						}
					}
				}
				refresh.isPoll = true;
				const unsubscribe = subscribeRefresh(sessionId, refresh);
				entry = {
					refresh,
					observers,
					dispose() {
						controller.abort();
						clearTimeout(timer);
						unsubscribe();
						document.removeEventListener('visibilitychange', refresh);
						window.removeEventListener?.('focus', refresh);
					},
				};
				readers.set(key, entry);
				document.addEventListener('visibilitychange', refresh);
				window.addEventListener?.('focus', refresh);
				refresh();
			}
			entry.observers.add(listener);
			if (entry.value) listener(entry.value);
			return () => {
				entry.observers.delete(listener);
				if (!entry.observers.size) {
					entry.dispose();
					readers.delete(key);
				}
			};
		}

		function Attention({ sessionId, cwd, t, header }) {
			const [state, setState] = useState({});
			const [open, setOpen] = useState(false);
			const ref = useRef(null);
			const id = useId();
			useEffect(() => watch(sessionId, cwd, setState), [sessionId, cwd]);
			const count = state.pendingReviewCount;
			// An upgrade is not a decision. Keep the badge for normal reviews.
			const issue = state.error || (!/^(?:migration-|backup-)/u.test(state.issue) && state.issue);
			if (state.hidden || (!count && !issue && !open)) return null;
			const label = count
				? t('reviewTitle', { count })
				: state.error
					? t('failed')
					: issue
						? t(Object.hasOwn(messages, issue) ? issue : 'unchecked')
						: t('emptyReview');
			const content = h(
				Fragment,
				null,
				glyph(count || issue ? Warning : Check, 14),
				h('span', { className: 'word' }, t(header ? 'title' : count ? 'review' : state.error ? 'failed' : 'checkFailed')),
				count || (issue ? '!' : '')
			);
			return h(
				'span',
				{ className: 'dpm dpm-entry' },
				style(),
				!header
					? h(
							'span',
							{ role: 'status', className: 'row attention', title: label, 'aria-label': label },
							content
						)
					: h(
							Fragment,
							null,
							button(
								content,
								(event) => {
									const el = ref.current;
									if (!el) return;
									if (el.matches(':popover-open')) el.hidePopover();
									else {
										const top = event.currentTarget.getBoundingClientRect().bottom + 6;
										el.style.setProperty(
											'--dpm-top',
											Math.max(8, Math.min(top, window.innerHeight - 180)) + 'px'
										);
										el.showPopover();
										el.querySelector('button')?.focus({ preventScroll: true });
										setOpen(true);
									}
								},
								{
									title: label,
									'aria-label': label,
									'aria-haspopup': 'dialog',
									'aria-expanded': open,
									'aria-controls': id,
									className: 'attention',
								}
							),
							h(
								'div',
								{
									id,
									ref,
									popover: 'auto',
									role: 'dialog',
									'aria-label': t('title'),
									className: 'review-pop',
									onToggle: (event) => {
										const el = event.currentTarget;
										const visible = el.matches(':popover-open');
										if (!visible) {
											const toggle = el.previousElementSibling;
											const focus = document.activeElement;
											if (focus === toggle || el.contains(focus) || focus === document.body) {
												const controls = [
													...document.querySelectorAll(
														'button:enabled, [tabindex="0"], [contenteditable="true"]'
													),
												].filter((node) => node.getClientRects().length && !el.contains(node));
												const index = controls.indexOf(toggle);
												const next =
													count || issue
														? toggle
														: controls[index + 1] || controls[index - 1];
												next?.focus({ preventScroll: true });
											}
										}
										setOpen(visible);
									},
								},
								h(
									'div',
									{ className: 'row spread' },
									h('strong', null, t('title')),
									button(t('dismiss'), () => ref.current?.hidePopover(), {
										compact: true,
										icon: Close,
									})
								),
								open && h(Memories, { sessionId, running: false, compact: true, t })
							)
						)
			);
		}
		function Badge(props) {
			const cwd = props.useProjection('workingDirectory');
			return h(Attention, {
				key: JSON.stringify([props.sessionId, cwd]),
				sessionId: props.sessionId,
				cwd,
				t: props.t,
				header: props.header,
			});
		}

		function Section({ sessionId, useProjection, useSession, t }) {
			const cwd = useProjection('workingDirectory');
			const running = useSession((state) => state.running);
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
			const updated = useSyncExternalStore(
				subscribe,
				() => summaries.get(props.sessionId)?.has(props.turn.turn) ?? false
			);
			if (!updated || props.turn.end?.data?.reason?.kind !== 'completed') return null;
			return h(
				'div',
				{ style: { color: 'var(--dsw-alias-label-secondary)', fontSize: 12, paddingBlock: 6 } },
				props.t('summary')
			);
		}

		const labels = { added: 'added', updated: 'updatedNote', removed: 'removed' };
		// Persist only a cursor. Note text, topic keys and undo handles never
		// enter Web Storage. The host clock is authoritative for freshness.
		const cursors = new Map();
		function cursorFor(id) {
			try {
				return Number(sessionStorage.getItem(id)) || 0;
			} catch {
				return cursors.get(id) ?? 0;
			}
		}
		function rememberCursor(id, at) {
			try {
				sessionStorage.setItem(id, String(at));
			} catch {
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
		// Unlike a transient save notification these choices survive a remount,
		// a hidden sidebar and the normal ten-second banner timeout.
		function Replacement({ item, sessionId, t, onDone }) {
			const [action, run] = useAction(sessionId);
			const [details, setDetails] = useState(null);
			const detailOnly = item.detailChanged && item.previous === item.current && !item.previousType && !item.previousKey;
			async function decide(name) {
				if (await run(name, { id: item.id })) onDone(item.id);
			}
			return h('div', { className: 'banner replacement' },
				h('span', { className: 'row lead' }, glyph(Auto),
					h('strong', null, t(detailOnly ? 'updatedDetails' : 'updated'), ' · ', item.key)),
				h('div', { className: 'row' },
					button(t('undo'), () => decide('undo-replacement'), { disabled: action.busy, className: 'accent' }),
					button(t('approveReplacement'), () => decide('approve-replacement'), { disabled: action.busy, className: 'strong' })),
				detailOnly ? h('div', { className: 'unchanged' }, item.current) : h('dl', { className: 'compare' },
					h('dt', null, t('previousMemory')), h('dd', { className: 'previous' },
						item.previousType && tag(item.previousType, t), item.previousKey && item.previousKey + ' · ', item.previous),
					h('dt', null, t('activeMemory')), h('dd', null,
						item.previousType && tag(item.type, t), item.previousKey && item.key + ' · ', item.current)),
				item.detailChanged && h('details', { async onToggle(event) {
					if (event.currentTarget.open && !details)
						setDetails(await run('replacement-detail', { id: item.id }));
				} }, h('summary', null, t('compareDetails')),
					details && h('dl', { className: 'compare' },
						h('dt', null, t('previousMemory')), h('dd', null, details.previous || t('noDetail')),
						h('dt', null, t('activeMemory')), h('dd', null, details.current || t('noDetail')))),
				h('div', { className: 'hint' }, t('replacementHint')),
				action.error && h(Notice, { code: action.error === 'backup-invalid' ? 'replacementInvalid' : action.error, t }));
		}
		function UpdateStatus({ sessionId, cwd, running, t }) {
			const [latest, setLatest] = useState(null);
			const [replacements, setReplacements] = useState([]);
			const seen = useRef({});
			useEffect(() => () => publishSummaries(sessionId, new Set()), [sessionId]);
			useEffect(() => {
				if (!latest || latest.expanded) return;
				const timer = setTimeout(() => setLatest(null), latest.undone ? 3500 : 10000);
				return () => clearTimeout(timer);
			}, [latest]);
			useEffect(() => watch(sessionId,cwd,data => {
				if (data.hidden) { setLatest(null); setReplacements([]); publishSummaries(sessionId,new Set()); return; }
				if (data.error) return;
				if (Array.isArray(data.replacements)) {
					setReplacements(old => old.length === data.replacements.length &&
						old.every((item, i) => item.id === data.replacements[i].id) ? old : data.replacements);
				}
				const { scope,now = Date.now(),undo } = data;
				const updates = data.updates.filter(item => item.changes.some(kind => Object.hasOwn(labels,kind)));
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
					publishSummaries(sessionId, new Set(updates.filter(item => item.changes.includes('updated')).map(item => item.turn)));
				}
			}),[sessionId,cwd]);
			const previousRunning = useRef(running);
			useEffect(() => {
				if (previousRunning.current !== running) readers.get(JSON.stringify([sessionId,cwd]))?.refresh();
				previousRunning.current = running;
			},[running]);
			const details = latest?.changes?.filter(kind => kind !== 'updated').map(kind => t(labels[kind])).join(' ');
			return (replacements?.length || latest) && h('div', { className: 'dpm', role: 'status', 'aria-live': 'polite' }, style(),
				!!replacements?.length && h('div', { className: 'replacements' }, replacements.map(item =>
					h(Replacement, { key: item.id, item, sessionId, t,
						onDone: id => setReplacements(rows => rows.filter(row => row.id !== id)) }))),
				latest && h(Banner, { key: (latest.scope ?? 0) + ':' + latest.at, sessionId, latest, setLatest, title: t('updated'), details, t }));
		}

		function Dock(props) {
			const cwd = props.useProjection('workingDirectory');
			const running = props.useSession(state => state.running);
			return h(UpdateStatus, { key: JSON.stringify([props.sessionId,cwd]), sessionId: props.sessionId, cwd, running, t: props.t });
		}


		// The native Plugins page owns persistence, authorization and version
		// checks. Drafts remain local until one atomic mutate() call succeeds.
		const ranges = {
			maxBytes: [0, Number.MAX_SAFE_INTEGER],
			maxExtractUserBytes: [1, Number.MAX_SAFE_INTEGER], maxExtractAnswerBytes: [1, Number.MAX_SAFE_INTEGER],
			autoExtractTimeoutMs: [1, 2147483647],
			recentMemoryCount: [1, 20], recentMemoryLimit: [1, Number.MAX_SAFE_INTEGER],
		};
		// The browser factory has no Node imports. Keep this list in sync with
		// Config and the bundle patch (checked by the settings tests).
		const defaults = {
			autoExtract: true, extractProvider: '', extractModel: '', maxExtractUserBytes: 4096, maxExtractAnswerBytes: 4096,
			maxBytes: 16384, autoExtractTimeoutMs: 20000,
			recentMemoryCount: 5, recentMemoryLimit: 10, indexFile: 'MEMORY.md',
		};
		const settings = Object.keys(defaults);
		const sameSetting = (a, b) => JSON.stringify(a) === JSON.stringify(b);
		function defaultChanges({ base, user, value }) {
			const ops = [];
			for (const name of settings) {
				const target = defaults[name];
				// The Host may retain an explicit value after a reset. Compare
				// effective settings so another click cannot undo the reset.
				const isDefault = v => name === 'maxBytes' ? v > 0 : sameSetting(v, target);
				if (isDefault(value[name])) continue;
				const canInherit = Object.hasOwn(user ?? {}, name) && isDefault(base?.[name] ?? target);
				ops.push(canInherit ? { op: 'unset', path: [name] } : { op: 'set', path: [name], value: target });
			}
			return ops;
		}
		function validFilename(name) {
			return name && name !== '.' && name !== '..' && !/[<>:"/\\|?*\p{Cc}]|[. ]$/u.test(name)
				&& !/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/iu.test(name);
		}
		function fieldError(name, raw, t) {
			if (Object.hasOwn(ranges, name)) {
				const [min, max] = ranges[name];
				const n = Number(raw);
				if (!/^\d+$/u.test(String(raw)) || !Number.isSafeInteger(n) || n < min || n > max) {
					if (name === 'recentMemoryLimit') return t('positiveCount');
					if (max !== Number.MAX_SAFE_INTEGER) return t('range', { min, max });
					if (n > max) return t('bytesTooLarge');
					return t(min ? 'positiveBytes' : 'nonnegativeBytes');
				}
			} else if (name === 'indexFile') {
				const file = normalized(name, raw);
				if (!validFilename(file) || !/^.+\.md$/iu.test(file)
					|| /^AUTO_MEMORY\.md$|^\.dsh-automemory-tmp-/iu.test(file)) return t('invalidName');
			}
		}
		function normalized(name, raw) {
			if (Object.hasOwn(ranges, name)) return Number(raw);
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
			const writing = useRef(false);
			const resetRevision = useRef();
			const descriptionPrefix = useId();
			const state = form?.state;
			const edits = draft?.edits ?? {};
			const rawValue = name => edits[name] ?? state?.value?.[name];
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
			const ready = state?.status === 'ready' && settings.every(name => state.value?.[name] != null);
			const stale = Boolean(draft && draft.revision !== state?.revision);
			const resetOps = ready ? defaultChanges(state) : [];
			const atDefaults = ready && !resetOps.length && !draft;
			const canReset = ready && state.writable && !stale && !atDefaults;
			// A write may settle before its snapshot arrives. Show success only
			// for effective defaults and retire obsolete feedback across windows.
			const obsolete = (outcome === 'resetFailed' && !canReset)
				|| (outcome === 'restored' && !atDefaults && (!ready || resetRevision.current !== state.revision));
			useEffect(() => {
				if (obsolete) setOutcome('');
			}, [obsolete]);
			if (state?.status === 'loading') return h('div', { role: 'status' }, t('loading'));
			if (!ready) return h('div', { role: 'status' }, t('configUnavailable'));
			const { value, writable, revision } = state;
			const saving = outcome === 'saving' || outcome === 'resetting';
			const values = {}, errors = {}, ops = [];
			for (const name of settings) {
				const route = name === 'extractProvider' || name === 'extractModel';
				const clear = route && draft?.dedicated === false;
				const edited = clear || Object.hasOwn(edits, name);
				const raw = clear ? '' : rawValue(name);
				values[name] = raw;
				const error = fieldError(name, raw, t);
				if (error) errors[name] = error;
				if (!edited) continue;
				const next = normalized(name, raw);
				if (!sameSetting(next, value[name])) ops.push({ op: 'set', path: [name], value: next });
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
					|| Object.entries(next.edits ?? {}).some(([key, raw]) =>
						String(raw) !== String(value[key]));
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
			async function applyChanges(restore) {
				if (writing.current || locked || stale) return;
				if (!restore && (invalid || !ops.length)) return;
				if (restore) resetRevision.current = revision;
				if (restore && !resetOps.length) {
					if (draft) {
						setDraft(null);
						setOutcome('restored');
					}
					return;
				}
				writing.current = true;
				setOutcome(restore ? 'resetting' : 'saving');
				try {
					// Another window can remove the route between selection and
					// save. Keep the draft visible if a fresh read cannot confirm it.
					if (!restore && checkRoute) {
						const fresh = await reload();
						if (!fresh?.options.some(entry => entry.id === provider && entry.models.includes(model))) {
							setOutcome('');
							return;
						}
					}
					if (await form.mutate(restore ? resetOps : ops, revision)) {
						setDraft(null);
						setOutcome(restore ? 'restored' : 'applied');
						return;
					}
				} catch { /* The Host may have rejected a stale configuration. */ }
				finally { writing.current = false; }
				setOutcome(restore ? 'resetFailed' : 'failed');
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
			function field(name, unit, hint, wide = false, sharedHelp) {
				const raw = values[name];
				const numeric = Object.hasOwn(ranges, name);
				const error = errors[name];
				const description = descriptionPrefix + '-' + name;
				const props = {
					value: raw, disabled: locked,
					onChange: event => edit(name, event.target.value), 'aria-invalid': Boolean(error), 'aria-label': t(name),
					'aria-describedby': error || hint ? [description, sharedHelp].filter(Boolean).join(' ') : undefined,
					...(numeric ? { inputMode: 'numeric' } : {}),
				};
				return h('label', { className: 'field' + (wide ? ' wide' : '') },
					h('span', { className: 'row spread field-name' }, t(name),
						unit === 'bytes' && !error && h('span', { className: 'dim' }, size(Number(raw)))),
					h('span', { className: 'row textbox', 'data-invalid': error ? '' : undefined },
						h('input', { type: 'text', ...props }),
						unit && h('span', { className: 'dim' }, t(unit))),
					error ? h('span', { id: description, className: 'danger', role: 'alert' }, error)
						: hint && h('span', { id: description, className: 'quiet' }, unit === 'ms' ? t(hint, {
							seconds: raw / 1000, reasoning: Math.min(raw * 2, ranges.autoExtractTimeoutMs[1]) / 1000,
						}) : t(hint)));
			}
			function settingsGroup(label, ...children) {
				return h('section', { className: 'settings-group' }, h('h3', null, t(label)), h('div', { className: 'fields' }, ...children));
			}
			const limitHelp = descriptionPrefix + '-limits';
			const resetHelp = descriptionPrefix + '-reset';
			const labels = {
				unavailable: t('configUnavailable'), readOnly: t('readOnly'), saveFailed: t('saveFailed'),
				save: t('save'), saving: t('saving'),
			};
			const loadingOff = !errors.maxBytes && Number(values.maxBytes) === 0;
			const warning = loadingOff ? value.maxBytes === 0 ? 'loading-off' : 'loading-will-stop' : undefined;
			return h('div', { className: 'dpm' }, style(),
				h(SettingsForm, {
					labels, state: { available: true, writable, dirty: ops.length > 0 && writable, invalid, saving, failed: outcome === 'failed' && !stale },
					onSave: () => applyChanges(false), onDiscard: discard,
				},
				h('div', { className: 'row settings-reset wrap' },
					h('div', null,
						h('div', { id: resetHelp, className: 'quiet' }, t('resetHelp')),
						outcome === 'restored' && atDefaults && h('div', { className: 'row', role: 'status' }, glyph(Check), t('restored')),
						outcome === 'resetFailed' && canReset && h('div', { className: 'danger', role: 'alert' }, t('resetFailed'))),
					button(t(outcome === 'resetting' ? 'resetting' : 'reset'), () => applyChanges(true), {
						icon: Refresh, 'aria-describedby': resetHelp, disabled: saving || !canReset,
					})),
				stale && h(Notice, { t, code: 'configStale' }),
				settingsGroup('privacy', check('autoExtract', 'autoHelp'),
					check('separateModel', dedicated ? 'separateHelp' : 'followSession', dedicated, () => change({ dedicated: !dedicated })),
					dedicated && modelPicker(),
					field('maxExtractUserBytes', 'bytes', 'userLimitHelp', false, limitHelp),
					field('maxExtractAnswerBytes', 'bytes', 'answerLimitHelp', false, limitHelp),
					h('div', { className: 'wide quiet', id: limitHelp }, t('limitHelp')),
					field('autoExtractTimeoutMs', 'ms', 'timeoutHelp', true)),
				settingsGroup('budgets',
					check('autoLoad', 'loadHint', !loadingOff, () => edit('maxBytes',loadingOff ? (value.maxBytes > 0 ? value.maxBytes : defaults.maxBytes) : 0)),
					field('recentMemoryLimit', 'notes', 'recentHint'), field('recentMemoryCount', 'notes', 'pageHint'),
					h('div', { className: 'wide quiet' }, t('fileLimit')),
					warning && h('div', { className: 'wide' }, h(Notice, { code: warning, t }))),
				settingsGroup('location', h('div', { className: 'wide quiet' }, t('workspaceHelp')),
					field('indexFile', null, 'indexHelp', true)),
				h('div', { className: 'row settings-actions wrap' },
					outcome === 'applied' && h('span', { className: 'row', role: 'status' }, glyph(Check), t('applied')),
					draft && button(t('discard'), discard, { disabled: saving }))));
		}

		return {
			inject: ['slots', 'locale', 'remote', 'remote.models'],
			apply(ctx) {
				services = ctx;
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
				ctx.slots.inject(slot + '.actions', () => ctx.slots.register({
					name:slot + '.actions',key:'project-memory',locale:namespace,
				}, Badge));
				ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
					name:'conversation.session.header.utilities',id:'project-memory-reviews',order:-6,locale:namespace,
				}, props => h(Badge,{...props,header:true})));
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
