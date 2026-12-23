# dsh-project-automemory

[中文](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/README.md) · [Changelog](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/CHANGELOG.md)

Give [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) a memory for each workspace. New conversations load your notes from private Markdown files under the DSH home directory. Your repository stays untouched.

- **One library per DSH workspace.** Sessions share memory by the workspace path shown in DSH. Opening a parent and a subfolder separately gives each its own library, even in the same repository.
- **Save and find facts.** In-conversation saves and background extraction use the same store. Up to 256 index entries load automatically. The assistant can search all saved memories and open individual notes on demand.
- **Learn from difficult tasks.** When the same problem takes three or more attempts in one task, the main model is prompted to save the problem and its verified solution together under Experience. This category also holds your corrections and confirmed approaches.
- **Decide what changes.** For a clear change to a single fact, choose to update or keep it in the Session panel. A count remains in the session header when the panel is closed. The existing fact stays in effect until you decide.
- **Manage the library.** Filter by people, experience, project or reference, inspect source sessions and dates, pause extraction and undo the latest update. Upgrades verify a per-project ZIP and migrate old notes locally without requiring any input.

> **Upgrading from 0.7.0?** Existing notes are backed up and migrated locally. If subfolders in one repository used to share notes, open the original parent workspace to find them. [Upgrade and recovery](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/installation.md#update-and-migrate) · [0.8.0 changelog](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/CHANGELOG.md#080--2026-12-23)

## Install

> **0.8.0 has been withdrawn. The 0.8.1 fix is not on npm yet.** If your library has already migrated, keep your backups and avoid writing to it with 0.7.0. Use the Git branch below or [install a local folder](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/installation.md#install-a-local-folder).

Use **Node.js 24+** and **DSH `^0.3.0-rc.2`**. In **Plugins → Add plugin**, select Git and install the branch in your active profile. Restart DSH and confirm it shows `0.8.1`.

```text
https://github.com/ThereWasAYang/dsh-project-automemory.git#codex/v0.8.1
```

> **Cost and privacy.** Optional model reviews are on by default. Extraction and review can send the current exchange, saved notes including their details, and applicable instructions loaded by DSH in multiple requests. A dedicated model may use a different provider. Disable **Automatic extraction and review** for local-only checks on explicit saves. Keep secrets out of memory.

## Verify your first note

Send two messages in a test project.

> Remember that customer A will accept the first delivery on December 25, 2026.
>
> The customer has rescheduled. Please move that same acceptance date to December 29, 2026.

In **Session panel → Project memory**, compare the two dates. Choose **Update memory** to use the 29th in a new session or **Keep current** to retain the 25th. You can continue without deciding. Each project keeps the latest ten unresolved proposals.

## Find a guide

| I want to… | Start here |
| --- | --- |
| Install from Git or a local folder, or update | [Installation and updates](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/installation.md) |
| Check usage, pause extraction, resolve conflicts or undo | [Session panel](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/memory.md#session-panel) · [Extraction usage](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/memory.md#extraction-usage) |
| Find files, search topics or edit Markdown | [Memory directory](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/memory.md#memory-directory) · [Tool commands](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/memory.md#tool-commands) |
| Check what gets sent, merged or evicted | [Automatic extraction](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/extraction.md) · [Priority](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/extraction.md#priority) |
| Choose a dedicated model, adjust limits or edit YAML | [Model selection](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/configuration.md#model-selection) · [Full configuration](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/configuration.md#full-configuration) |
| Run tests or prepare a release | [Development and releases](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/development.md) |

[MIT](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/LICENSE) © 2026 ThereWasAYang
