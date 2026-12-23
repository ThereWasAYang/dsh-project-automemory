# Plugin configuration

[Back to the overview](../README.en.md) · [中文](configuration.zh.md) · [Automatic extraction](extraction.md) · [Session panel](memory.md#session-panel)

Open **Plugins → Installed → dsh-project-automemory → Project memory → Configuration**. Set loading, models, input limits, per-note size, paging and the legacy index filename here. The retired automatic capacity setting is accepted in YAML only.

**Workspace and migration** explains how each library follows the workspace path shown in DSH. The plugin ignores legacy project root markers. Existing profiles need no manual cleanup.

## Model selection

**Use a dedicated model for extraction** is off by default. Extraction and review use the provider and model of their own session. Turning this switch off leaves automatic extraction, the DSH default and all chat models unchanged.

1. Configure and save a model in **Settings → Models**.
2. Return to the plugin and enable **Use a dedicated model for extraction**. Choose a **Provider**, then a **Model ID**. Changing providers clears the model even if the two providers share an ID.
3. Check who receives your data and click **Save changes**. Background requests from all sessions now use that pair. If the provider differs from the chat provider, parts of the current exchange, saved notes with details and workspace rules may go to another service. Check [what gets sent](extraction.md#what-gets-sent) first.

The menus use the currently selectable DSH catalog. They exclude gateway probes and unsaved drafts. If there are no choices, configure a model in **Settings → Models** and click **Retry**. A catalog failure preserves the previous configuration and the draft. If one provider fails, you can still choose from the available groups. The plugin makes no substitution.

Existing `extractProvider` and `extractModel` settings are retained. A partial pair suspends background calls until you complete it or turn off the dedicated model. A removed selection causes extraction to skip the request and display a notice. The plugin checks the pair when you enable or change a dedicated model, resume automatic extraction in settings, and before each dedicated request. It never silently switches providers. If the catalog is unavailable, you can still turn off extraction or change budgets while keeping the existing pair.

## Extraction limits

Under **Extraction and privacy**, set the **User input limit per turn** and **Final reply limit** independently. Both default to **4 KiB (4096 UTF-8 bytes)**. Use a positive whole number of bytes. For example, enter `8192` for 8 KiB. **Raising either limit may increase token usage and latency.**

If the user input exceeds its limit, extraction skips the turn. If only the final reply is too long, extraction omits it entirely. Exact matches are included. The [model context window and request budget](extraction.md#caching-and-limits) still apply. These settings do not change the chat or how many index entries load.

## Save and reset

- **Save changes** writes a valid draft to the current configuration layer. Effective runtime changes cancel in-flight reviews. Session pauses and usage totals survive.
- **Discard changes** drops the draft. If another window has saved changes, discard the outdated draft and check the latest values.
- **Restore defaults** at the top of the page applies the plugin’s built-in settings immediately. You can use it even with invalid edits or a missing extraction model. A successful reset discards the draft. No additional save is needed. Saved memories, pending decisions, backups and other plugins are unaffected.

Restoring defaults enables preloading and automatic extraction, follows the session model, and sets both input limits to 4 KiB. Check who receives your data before resetting. A paused session stays paused. The plugin removes local overrides whenever that restores the default. If a parent layer supplies a custom value, it sets the built-in value in the current layer. A read-only page cannot apply changes. If a newer revision exists, discard your outdated draft and check the current values first.

## Full configuration

You can also edit `cordis.patch.yml` in the active profile. These are the default settings for the project memory entry. Update the existing entry by ID to avoid installing it twice.

```yaml
- id: project-memory
  name: 'dsh-project-automemory'
  config:
    autoExtract: true
    extractProvider: ''
    extractModel: ''
    maxExtractUserBytes: 4096
    maxExtractAnswerBytes: 4096
    autoExtractTimeoutMs: 20000
    maxBytes: 16384
    maxSourceBytes: 262144
    maxAutoMemoryBytes: 65536
    recentMemoryCount: 5
    indexFile: MEMORY.md
```

| Parameter | Effect |
| --- | --- |
| `autoExtract` | Controls automatic extraction and review before a proposed save. Loading and explicit saves remain available when off |
| `extractProvider`, `extractModel` | Leave both empty to follow each session. A dedicated route needs a complete pair from the catalog |
| `maxExtractUserBytes` | Total user input per turn in UTF-8 bytes, minimum 1. Skip extraction if exceeded |
| `maxExtractAnswerBytes` | Final reply in UTF-8 bytes, minimum 1. Omit the whole reply if exceeded |
| `autoExtractTimeoutMs` | 1–2,147,483,647 milliseconds. Reasoning models get twice the value up to the same limit |
| `maxBytes` | Preload switch. Zero disables loading and automatic extraction. Any positive value preloads up to 256 entries |
| `maxSourceBytes` | Per-record byte limit, minimum 1. Oversized files trigger a warning. Incomplete checks suspend automatic writes. Raise the limit or review and rebuild the index. Index reads use chunks |
| `maxAutoMemoryBytes` | Legacy configuration only, minimum 1. The unified library has no automatic file or capacity-based eviction |
| `recentMemoryCount` | Default page size from 1 to 20. Each client can override it |
| `indexFile` | Name of the old top-level Markdown index for migration. The new index always uses `MEMORY.md`. Changing this field does not move files |

Byte values and timeouts must be safe integers. Existing YAML remains valid. The preload switch uses a positive value to enable loading. Every project shares a fixed ten-item review queue.
