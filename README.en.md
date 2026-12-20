# dsh-project-automemory

[中文](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/README.md) · [Changelog](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/CHANGELOG.md)

Give [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) a memory for each project. New conversations load your notes from private Markdown files under the DSH home directory. Your repository stays untouched.

- **Save a fact.** Ask the assistant to remember a decision. `memory save` writes a titled summary immediately and can link to a longer procedure.
- **Capture useful decisions automatically.** After a successful turn, the plugin can extract reusable facts and review conflicts. Explicit notes take priority.
- **Check the result.** Inspect sources, details and extraction usage in the Session panel. Pause extraction for one session or undo the latest automatic update.

## Install

Use **Node.js 24+** and **DSH `^0.3.0-rc.2`**. In **Plugins → Add plugin**, select npm, enter the package name and install it in the active profile.

```text
dsh-project-automemory
```

> **Cost and privacy.** Extraction and review are on by default and can incur additional model charges. The session model can receive conversation excerpts, memory summaries and workspace instructions already loaded by DSH. A dedicated model may send this material to a different provider. Turn off **Automatic extraction and review** in the plugin settings to keep loading and saving notes without these calls. Keep secrets out of memory.

## Verify your first note

Open a conversation in the project and send this request.

> Use the memory tool’s save command to remember that this project installs dependencies with pnpm. Use the topic Dependencies.

In **Session panel → Project memory**, expand **Dependencies** and check for **Explicit · MEMORY.md**. Start a new conversation in the same project and ask “How do we install dependencies here?” to check that the note loads.

## Find a guide

| I want to… | Start here |
| --- | --- |
| Install from Git or a local folder, or update | [Installation and updates](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/installation.md) |
| Check usage, pause extraction, promote a note or undo | [Session panel](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/memory.md#session-panel) · [Extraction usage](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/memory.md#extraction-usage) |
| Find files, search topics or edit Markdown | [Memory directory](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/memory.md#memory-directory) · [Tool commands](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/memory.md#tool-commands) |
| Check what gets sent, merged or evicted | [Automatic extraction](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/extraction.md) · [Priority](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/extraction.md#priority) |
| Choose a dedicated model, adjust limits or edit YAML | [Model selection](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/configuration.md#model-selection) · [Full configuration](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/configuration.md#full-configuration) |
| Run tests or prepare a release | [Development and releases](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/development.md) |

[MIT](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/LICENSE) © 2026 ThereWasAYang
