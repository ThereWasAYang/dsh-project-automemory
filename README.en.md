# dsh-project-automemory

[中文](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/README.md) · [Changelog](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/CHANGELOG.md)

Give [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) a memory for each workspace. New conversations load your notes from private Markdown files under the DSH home directory. Your repository stays untouched.

- **One library per DSH workspace.** All folders and sessions in a workspace share its notes. Renaming it, adding or removing folders or switching the main directory keeps them available. Two workspaces with identical names and directories have separate libraries.
- **Save and find facts.** In-conversation saves and background extraction use the same store. Up to 256 index entries load automatically. The assistant can search all saved memories and open individual notes on demand.
- **Learn from difficult tasks.** When the same problem takes three or more attempts in one task, the main model is prompted to save the problem and its verified solution together under Experience. This category also holds your corrections and confirmed approaches.
- **Correct a fact and keep chatting.** When the assistant refines a new note in the same turn, the panel shows one addition. Clear corrections to existing notes take effect after backup. Choose **Undo** to restore the original or **Accept** to delete the temporary copy. The next turn or closing the host accepts the update. Deletion requests still need approval.
- **Manage the library.** The card lists the latest 10 notes by default. You can still search all saved notes, set a different total and change the shared page size. Each file, including `MEMORY.md`, is limited to 64 KiB.
- **Idle cleanup and usage.** [AutoDream](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/configuration.md#autodream) is on by default in desktop and Web profiles. It organizes changed notes while the workspace is idle and stops when work starts. Restore archived notes within 30 days and filter plugin usage by workspace, period and purpose.

> **Upgrading from 0.7.0?** You can go straight to 0.9.1. The plugin backs up and migrates existing notes locally. If subfolders in one repository used to share notes, open the original parent workspace to find them. [Upgrade and recovery](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/installation.md#update-and-migrate)

## Install

> **If you use 0.8.0, update to [0.9.1](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/CHANGELOG.md#091--2026-12-25).** We withdrew 0.8.0 because a failed memory check could trigger repeated model calls. Keep your migration backups and avoid writing to a migrated library with 0.7.0.

**0.9.1** supports Node.js 24+ and DSH `^0.3.0-rc.2 || ^0.4.0-alpha.1`. Keep the same `DSH_HOME` to reuse existing libraries in place when their owner is clear. All directories in a workspace share one library.

Open **Plugins → Add plugin**, choose npm, enter the package name below and install it in your active profile.

```text
dsh-project-automemory
```

> **Cost and privacy.** Extraction and idle cleanup are on by default and can incur additional charges. Extraction and review can send the current exchange, saved notes and applicable instructions in multiple requests. Cleanup may also send notes from other sessions in the workspace and selected project declarations. A dedicated model may use a different provider. Disable **Organize memory when idle** separately or turn off **Automatic extraction and review** to stop all auxiliary model calls. Keep secrets out of memory.

## Verify your first note

Send two messages in a test project.

> Remember that customer A will accept the first delivery on December 25, 2026.
>
> The customer has rescheduled. Please move that same acceptance date to December 29, 2026.

When the plugin recognizes this as the same delivery, **Session panel → Project memory** shows December 29 straight away. The notice beside the input compares both dates. Choose **Undo** to restore December 25 or **Accept** to keep December 29. You can also continue chatting.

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
