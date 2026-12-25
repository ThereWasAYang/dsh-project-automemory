# Plugin configuration

[Back to the overview](../README.en.md) · [中文](configuration.zh.md) · [Automatic extraction](extraction.md) · [Session panel](memory.md#session-panel)

Open **Plugins → Installed → dsh-project-automemory → Project memory → Configuration**. Set automatic loading, extraction, input limits, recent notes, paging and the legacy index filename here.

## Recent notes and file sizes

**Recent memory limit** defaults to 10. **Memories per page** defaults to 5. For example, setting the page size to 1 gives you at most ten pages with the default limit. Changing the page size in the Session panel saves the same setting for the active profile. Old per-browser overrides are ignored. Other open panels refresh automatically.

Each memory file, including `MEMORY.md`, each topic, each temporary file and each handwritten note, has a fixed **64 KiB (65,536 UTF-8 bytes)** limit including headers and newlines. A write that would exceed the limit leaves the original intact. Back up oversized files before shortening them. Old file-size settings in YAML have no effect.

**Workspace and migration** explains how all directories in one DSH workspace share a library. Switching the main directory preserves the same notes. The plugin ignores legacy project root markers. Existing profiles need no manual cleanup.

## Model selection

**Use a dedicated model for extraction** is off by default. Extraction and review use the provider and model of their own session. Turning this switch off leaves automatic extraction, the DSH default and all chat models unchanged.

1. Configure and save a model in **Settings → Models**.
2. Return to the plugin and enable **Use a dedicated model for extraction**. Choose a **Provider**, then a **Model ID**. Changing providers clears the model even if the two providers share an ID.
3. Check who receives your data and click **Save changes**. Background requests from all sessions now use that pair. If the provider differs from the chat provider, parts of the current exchange, saved notes with details and workspace rules may go to another service. Check [what gets sent](extraction.md#what-gets-sent) first.

The menus use the currently selectable DSH catalog. They exclude gateway probes and unsaved drafts. If there are no choices, configure a model in **Settings → Models** and click **Retry**. A catalog failure preserves the previous configuration and the draft. If one provider fails, you can still choose from the available groups. The plugin makes no substitution.

Existing `extractProvider` and `extractModel` settings are retained. A partial pair suspends background calls until you complete it or turn off the dedicated model. A removed selection causes extraction to skip the request and display a notice. The plugin checks the pair when you enable or change a dedicated model, resume automatic extraction in settings, and before each dedicated request. It never silently switches providers. If the catalog is unavailable, you can still turn off extraction or change budgets while keeping the existing pair.

### Reasoning effort

Extraction, pre-save review and both Dream checks use the same policy. Following a session inherits its provider and model only. The plugin has no separate effort setting and does not copy the chat's selected effort.

The plugin picks the first supported ID in the order `none`, `minimal`, `low`. If none of those appear, it uses the first effort in the model's list. For example, a model offering only `high` followed by `max` gets `high`. When no levels are advertised, the plugin omits `reasoningEffort`. The DSH adapter and provider determine how the request runs.

## AutoDream

**Organize memory when idle** is on by default in DSH desktop and Web workspaces. Upgrades use the new default when `autoDream` is missing and preserve an explicit `false`. Cleanup can consume additional tokens. You can turn it off in plugin settings. After an eligible user task completes, an automatic run requires all three conditions.

- All sessions, queued input, approvals, jobs and memory operations in this workspace have been idle for at least 10 minutes.
- The previous run ended at least 12 hours ago, including manual, interrupted, failed and unchanged runs. The two timers run concurrently.
- The library contains saved notes and its index or note bytes differ from the last successful result. An existing nonempty library is eligible on first use. Timestamps, draft decisions, code and `AGENTS.md` alone do not qualify. Continuous idle time never repeats a run.

For a manual run open **Session panel → Project memory → Dream history → ···**. This skips both timers and the change check. A busy workspace shows the reason and does not queue a request. Sending a message or starting a task stops the run. Switching pages, viewing history or typing a draft leaves it running. Look for `dreaming` beside the workspace name in the sidebar footer or in the conversation metrics row.

Dream follows automatic memory by default. In session mode, automatic runs use the latest eligible task's model and manual runs use the source session's model. **Use a dedicated Dream model** limits the picker to saved DSH routes. Turning that switch off and saving clears the pair. Turning off cleanup alone preserves it. Disabling extraction or automatic loading pauses Dream. Check whether the selected provider may receive saved notes from other sessions in this workspace and relevant rules or declarations. See [what Dream checks](extraction.md#autodream).

## Usage

Open **Usage** in plugin settings on desktop or Web. The default view covers the last 24 hours. Usage stays available when Dream is disabled. Choose a rolling 1 hour, 24 hours, 7 days or 30 days. View all plugin calls, automatic memory or Dream. Compare workspaces and select one to drill down. Calls without a registered workspace appear under **Unassigned**. Tracking began in 0.9.0 and uses the dispatch time.

Input includes cache reads and writes. Output includes reasoning. Total-only counts appear as **Unsplit**. Incomplete reports are identified separately. The hit rate uses only requests reporting both input and cache reads. Chat, preloading and local work are excluded. Each extraction batch, supplement, retry, initial check and verification counts separately. The Session panel still reports only automatic memory usage in that session during the current Host lifetime.

## Extraction limits

Under **Extraction and privacy**, set the **User input limit per turn** and **Final reply limit** independently. Both default to **4 KiB (4096 UTF-8 bytes)**. Use a positive whole number of bytes. For example, enter `8192` for 8 KiB. **Raising either limit may increase token usage and latency.**

If the user input exceeds its limit, extraction skips the turn. If only the final reply is too long, extraction omits it entirely. Exact matches are included. The [model context window and request budget](extraction.md#caching-and-limits) still apply. These settings do not change the chat or how many index entries load.

## Save and reset

- **Save changes** writes a valid draft to the current configuration layer. Changing the recent limit or page size preserves pending reviews and undo notices. Other runtime changes, such as switching the extraction model, cancel in-flight checks. Session pauses and usage totals survive.
- **Discard changes** drops the draft. If another window has saved changes, discard the outdated draft and check the latest values.
- **Restore defaults** at the top of the page applies the plugin’s built-in settings immediately. You can use it even with invalid edits or a missing extraction model. A successful reset discards the draft. No additional save is needed. Saved memories, pending decisions, backups and other plugins are unaffected.

Restoring defaults enables preloading, automatic extraction and idle cleanup. Both dedicated model switches return to off. Extraction follows the session model and Dream follows extraction. Both input limits return to 4 KiB. Check who receives your data before resetting. A paused session stays paused. The plugin removes local overrides whenever that restores the default. If a parent layer supplies a custom value, it sets the built-in value in the current layer. A read-only page cannot apply changes. If a newer revision exists, discard your outdated draft and check the current values first.

## Full configuration

You can also edit `cordis.patch.yml` in the active profile. These are the default settings for the project memory entry. Update the existing entry by ID to avoid installing it twice.

```yaml
- id: project-memory
  name: 'dsh-project-automemory'
  config:
    autoExtract: true
    extractProvider: ''
    extractModel: ''
    autoDream: true
    dreamProvider: ''
    dreamModel: ''
    maxExtractUserBytes: 4096
    maxExtractAnswerBytes: 4096
    autoExtractTimeoutMs: 20000
    maxBytes: 16384
    recentMemoryCount: 5
    recentMemoryLimit: 10
    indexFile: MEMORY.md
```

| Parameter | Effect |
| --- | --- |
| `autoExtract` | Controls automatic extraction and review before a proposed save. Loading and explicit saves remain available when off |
| `extractProvider`, `extractModel` | Leave both empty to follow each session. A dedicated route needs a complete pair from the catalog |
| `autoDream` | On by default. Disabling it stops automatic and manual runs. Restoration and usage remain available |
| `dreamProvider`, `dreamModel` | Leave both empty to follow automatic memory. A dedicated route must be a saved DSH pair |
| `maxExtractUserBytes` | Total user input per turn in UTF-8 bytes, minimum 1. Skip extraction if exceeded |
| `maxExtractAnswerBytes` | Final reply in UTF-8 bytes, minimum 1. Omit the whole reply if exceeded |
| `autoExtractTimeoutMs` | 1–2,147,483,647 milliseconds. Reasoning models get twice the value up to the same limit |
| `maxBytes` | Preload switch. Zero disables loading and automatic extraction. Any positive value preloads up to 256 entries |
| `recentMemoryCount` | Notes per page, from 1 to 20. Shared by the configuration page and the Session panel |
| `recentMemoryLimit` | Maximum recent notes or matches in the card. Positive safe integer, default 10 |
| `indexFile` | Name of the old top-level Markdown index for migration. The new index always uses `MEMORY.md`. Changing this field does not move files |

Byte values and timeouts must be safe integers. Existing YAML remains valid. Deletion requests and pending updates from earlier versions share a separate ten-item queue per project.
