# Plugin configuration

[Back to the overview](../README.en.md) · [中文](configuration.zh.md) · [Automatic extraction](extraction.md) · [Session panel](memory.md#session-panel)

Open **Plugins → Installed → dsh-project-automemory → Project memory → Configuration**. All 11 parameters are available on the page.

## Model selection

**Use a dedicated model for extraction** is off by default. Extraction and review use the provider and model of their own session. Turning this switch off leaves automatic extraction, the DSH default and all chat models unchanged.

1. Configure and save a model in **Settings → Models**.
2. Return to the plugin and enable **Use a dedicated model for extraction**. Choose a **Provider**, then a **Model ID**. Changing providers clears the model even if the two providers share an ID.
3. Check who receives your data and click **Save changes**. Background requests from all sessions now use that pair. If the provider differs from the chat provider, conversation excerpts, summaries and workspace conventions may go to another service. Check [what gets sent](extraction.md#what-gets-sent) first.

The menus use the currently selectable DSH catalog. They exclude gateway probes and unsaved drafts. If there are no choices, configure a model in **Settings → Models** and click **Retry**. A catalog failure preserves the previous configuration and the draft. If one provider fails, you can still choose from the available groups. The plugin makes no substitution.

Existing `extractProvider` and `extractModel` settings are retained. A partial pair suspends background calls until you complete it or turn off the dedicated model. A removed selection causes extraction to skip the request and display a notice. The plugin checks the pair when you enable or change a dedicated model, resume automatic extraction in settings, and before each dedicated request. It never silently switches providers. If the catalog is unavailable, you can still turn off extraction or change budgets while keeping the existing pair.

## Save and reset

- **Save changes** writes a valid draft to the current configuration layer. Effective runtime changes cancel in-flight reviews. Session pauses and usage totals survive.
- **Discard changes** drops the draft. If another window has saved changes, discard the outdated draft and check the latest values.
- **Reset to inherited values** previews the parent layer. Saving removes local overrides. Parent values can differ from the plugin’s built-in defaults. Read-only configurations cannot be saved.

## Full configuration

You can also edit `cordis.patch.yml` in the active profile. These are the default settings for the project memory entry. Update the existing entry by ID to avoid installing it twice.

```yaml
- id: project-memory
  name: 'dsh-project-automemory'
  config:
    autoExtract: true
    extractProvider: ''
    extractModel: ''
    extractToolTrace: false
    autoExtractTimeoutMs: 20000
    maxBytes: 16384
    maxSourceBytes: 262144
    maxAutoMemoryBytes: 65536
    recentMemoryCount: 5
    indexFile: MEMORY.md
    projectRootMarkers: ['.git']
```

| Parameter | Effect |
| --- | --- |
| `autoExtract` | Controls automatic extraction and review of explicit edits. Loading and explicit saves remain available when off |
| `extractProvider`, `extractModel` | Leave both empty to follow each session. A dedicated route needs a complete pair from the catalog |
| `extractToolTrace` | Optional verification summaries up to 2 KiB, potentially including commands and relative paths |
| `autoExtractTimeoutMs` | 1–2,147,483,647 milliseconds. Reasoning models get twice the value up to the same limit |
| `maxBytes` | UTF-8 bytes per memory reminder, minimum 0. Zero disables loading and extraction |
| `maxSourceBytes` | Per-file read limit in bytes, minimum 1. Larger files are skipped |
| `maxAutoMemoryBytes` | Automatic storage limit in bytes, minimum 1. The smaller of this limit and `maxSourceBytes` applies |
| `recentMemoryCount` | Default page size from 1 to 20. Each client can override it |
| `indexFile` | A valid top-level `.md` filename for explicit notes, excluding `AUTO_MEMORY.md`. Renaming this setting does not move files |
| `projectRootMarkers` | At least one file or folder name to find the project root. Enter one per line. Changes can select a different memory directory |

Byte limits must be safe integers. Automatic extraction stops below 46 effective bytes because the header and a minimal note cannot fit. Existing profile overrides remain in effect.
