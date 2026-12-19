# dsh-project-automemory

[中文](README.md) · [Changelog](CHANGELOG.md)

Per-project automatic memory for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH). After a successful turn, the plugin extracts reusable project knowledge in the background and saves it in the project's private directory under the DSH home. Later conversations load the notes automatically. Use the `memory` tool to inspect and edit them.

For example, if you explain that this repository uses pnpm and the assistant verifies that CI runs `pnpm test:ci`, the next conversation can pick up that convention even if the assistant never called `memory`.

> **Extraction is enabled by default.** It can make one extra request to the answering model per eligible turn and may incur usage charges. Set `autoExtract: false` to keep automatic loading and the tool without the extra requests. See [Automatic extraction](#automatic-extraction).

Memory lives outside the project directory, so it is not shared across projects (unlike `~/.dsh/AGENTS.md`) and is not visible to other agents working in the checkout (unlike a project `AGENTS.md`).

The design follows Claude Code's auto-memory approach: project-private, automatically loaded, model-maintained, human-readable.

> Distribution: **npm registry** (`dsh-project-automemory`); installing from GitHub (Git) is also supported. `index.js` and `lib/` are directly runnable ES modules with no build step.

## Install

Requires DSH `^0.2.1-rc.5 || ^0.3.0-rc.2` (`engines.dsh` is declared; incompatible DSH versions refuse to activate this bundle).

**Option 1 — npm install (recommended)**

On the DSH Web Plugins page choose **Add plugin** and enter the package name:

```text
dsh-project-automemory
```

Or use the CLI:

```bash
dsh plugin --profile <profile> add dsh-project-automemory
```

Or let an agent call `plugin_manager`:

```text
install_bundle  target = dsh-project-automemory
```

**Option 2 — Git install**

Install from the DSH Web Plugins page by choosing the Git install option and entering the repository URL:

```text
https://github.com/ThereWasAYang/dsh-project-automemory.git
```

Or use the CLI:

```bash
dsh plugin --profile <profile> add https://github.com/ThereWasAYang/dsh-project-automemory.git
```

Or let an agent call `plugin_manager`:

```text
install_bundle  target = https://github.com/ThereWasAYang/dsh-project-automemory.git
```

To pin a Git install to a published version, append its tag to the repository URL, for example `#v0.4.0`.

```text
install_bundle  target = https://github.com/ThereWasAYang/dsh-project-automemory.git#v0.4.0
```

**Option 3 — local directory (development)**

```text
install_bundle  target = /path/to/dsh-project-automemory
```

New conversations use it immediately; existing conversations load memory at their next turn start.

### Update

- **npm install**: open **Plugins → Installed → dsh-project-automemory**. DSH checks the npm registry automatically and shows **Update to x.y.z** at the top right when a newer version exists.
- **Git install**: this version check is not shown; update from a **Discover** index entry, or remove and reinstall:

```text
remove_bundle   target = dsh-project-automemory
install_bundle  target = https://github.com/ThereWasAYang/dsh-project-automemory.git
```

## Memory directory

```
$DSH_HOME/projects/<project-slug>/     # default ~/.dsh/projects/...
├── .project.json                     # absolute project path and creation time
└── memory/
    ├── MEMORY.md                     # index, loaded first
    ├── AUTO_MEMORY.md                # created on the first learned fact
    └── topics/…                      # details for on-demand access
```

- The **project root** is the nearest ancestor of the working directory containing a marker from `projectRootMarkers` (default `.git`). If none exists the working directory is the root. Windows uses the actual on-disk path spelling so case variations resolve consistently.
- The **directory name** comes from the absolute project path with characters outside `[A-Za-z0-9_-]` replaced by `-`. On collision the plugin tries an eight-character path digest suffix, then the full digest.
- The **identity file** `.project.json` identifies the owner. A damaged identity or a nonempty directory without an identity is left untouched. The plugin looks for another verified or free directory and fails if none is available. To recover previous notes, back up both directories, verify the project path and merge the Markdown files manually.
- **Automatic loading** includes only top-level `*.md` files within `maxSourceBytes`. The configured `indexFile` (default `MEMORY.md`) comes first, followed by the remaining files in name order. To fit `maxBytes`, the plugin drops trailing files before truncating the first one. Setting `maxBytes` to zero disables both loading and extraction and leaves the tool available.
- **Refresh** checks the project, visible snapshot and file metadata each turn. A project change, content change or missing snapshot after compaction triggers a new reminder. Removing the last eligible file explicitly clears the previous snapshot. Switching projects retains the conversation history. Use separate conversations to keep their contexts independent.

The injected content is an ordinary sourced `user/message` (`<system-reminder>`-framed, `source.kind = "project-memory"`), so it replays, compacts, and resumes exactly like other session history.

## Viewing memories in the Session panel

Open the Session panel from the conversation header. **Project memory** appears below Background jobs by default. Version 0.4.0 shows only automatic notes from `AUTO_MEMORY.md`. Starting with 0.4.1, the panel also shows list items and paragraphs in the project index (normally `MEMORY.md`), including notes the assistant saves directly with the `memory` tool. Click a row to read the full note and see its source.

- The more recently modified file comes first. Automatic notes keep their original order. Index entries lack individual timestamps, so the panel shows entries appended at the end first. Matching topics with identical text appear only once.
- Use **Up to 5** to choose a combined limit of 1–20 entries. The client remembers your selection. Select the configured default to clear the override. This affects only the display, leaving storage, model calls and the context budget unchanged.
- **Open memory folder** opens the project's `memory/` directory on the computer running DSH, creating it if needed. If the file manager is unavailable, use **Copy path**.
- Only the DSH owner can access this section. Existing notes remain visible when extraction is off. The panel reads only these two files and respects `maxSourceBytes` for the index. Find other topic files in the folder.

## Automatic extraction

The plugin listens for DSH's `turn/end` event. Extraction needs a completed turn with human text and a final answer. It skips subagents, cancelled, failed or truncated turns, mid-turn project changes, and turns with manual writes or deletions through `memory`.

**Model input** consists of the current turn's human text and visible final answer (up to 4,096 UTF-8 bytes each, retaining both ends), plus existing automatic notes for this project. The request uses the provider and model that produced the final answer. It needs no separate key and has no tools. The plugin excludes raw tool output, reasoning blocks, attachments, system reminders, handwritten files and past conversations. Output is capped at 1,024 tokens. This request adds no message to the conversation.

**Saved notes** cover project preferences, corrections, adopted decisions, verified commands and recurring problems with proven fixes. No new facts means no write. A turn can add up to three facts of 384 UTF-8 bytes each. Matching text is deduplicated and corrections reuse a topic key. Only `AUTO_MEMORY.md` is updated. Recent facts come first and older entries are dropped whole to stay within the file budget. Put permanent reference material in `MEMORY.md` or another handwritten file.

**Availability** starts with the next turn after saving, subject to the context budget. A follow-up sent immediately can still see the previous snapshot. Timeouts, invalid responses and plugin disposal drop the pending extraction without disrupting the main answer.

**Review and removal** work through `memory` commands such as `view`, `str_replace` and `delete`, or directly in an editor. Preserve the first-line marker and the `- **topic**: fact` format. A file with a missing marker, invalid entries or an excessive size is left untouched until resolved. Disabling extraction leaves existing notes eligible for loading. To clear automatic notes and stop accumulating new ones, first disable extraction, then delete the project's `AUTO_MEMORY.md`.

**Privacy** checks skip common credential patterns and requests to keep information out of memory. They cannot catch every case, and the model can make mistakes. Disable extraction before sensitive work and review the file periodically. Deleting a memory file leaves existing DSH conversation history intact.

## The `memory` tool

All paths are relative to the project memory directory.

| command | parameters | effect |
|---|---|---|
| `view` | `path` (omit or `/` to list) | list the directory or read a file |
| `create` | `path`, `file_text` | create a new file (fails if it exists) |
| `str_replace` | `path`, `old_str`, `new_str` | replace text that occurs exactly once |
| `insert` | `path`, `insert_line`, `insert_text` | insert text at a 0-based line |
| `delete` | `path` | delete a file |
| `rename` | `old_path`, `new_path` | rename or move a file |

Plugin writers in the same project share a lock across local processes. Edits are staged in a temporary file and atomically replace the original. External editors do not take the lock, so avoid simultaneous manual edits to the same file. Memory paths must be free of symbolic links and Windows junctions.

The complete `view` response is limited to 65,536 UTF-8 bytes. Truncation respects character boundaries and includes a notice. Read nested files by their relative paths.

## Configuration

Override the Host row by id (`project-memory`) in the profile `cordis.patch.yml`:

```yaml
- id: project-memory
  name: 'dsh-project-automemory'
  config:
    maxBytes: 16384
    maxSourceBytes: 262144
    projectRootMarkers: ['.git']
    indexFile: MEMORY.md
    autoExtract: true          # set to false to disable background model calls
    autoExtractTimeoutMs: 20000
    maxAutoMemoryBytes: 6144   # also limited by maxSourceBytes
    recentMemoryCount: 5       # default entries in the Session panel (1–20)
```

## Relationship to `AGENTS.md`

This plugin is additive; it does not change DSH's existing AGENTS.md loading:

- `~/.dsh/AGENTS.md` stays **user-global**: suitable for cross-project preferences.
- A project `AGENTS.md` stays **repository-level workspace guidance**: suitable for team conventions committed to the repo.
- This plugin adds **project-private memory** for one user, one project, one machine: useful for "where did I leave off", project-specific pitfalls, and personal conventions.

Move project-specific content out of `~/.dsh/AGENTS.md` into the matching project memory directory; keep genuinely cross-project preferences there.

## How it differs from other DSH memory plugins

- Memory is stored **under `~/.dsh`, outside the project directory**: it is not distributed with the repository, does not disturb other agents working in the same checkout, and needs no Git commits.
- **Automatic extraction** saves reusable knowledge from completed conversations. You can also maintain the Markdown files using the `memory` tool or a text editor.
- Memory is **loaded automatically every turn** and replaced automatically when it changes, with no `/memory` commands to run.
- Memory is keyed by the **project root (`.git`)**: one memory per monorepo, independent memory for separate repositories.

## Development and testing

```bash
# Node.js 24+
node --test                # unit, concurrency and simulated plugin tests
npm pack --dry-run         # optional: inspect the npm package contents
```

CI runs on Windows and Ubuntu. Plugin tests use a simulated DSH host and require no installed DSH runtime.

For local development, install the directory instead of the git URL; reinstalling after a code change picks up the new files:

```text
install_bundle  target = /path/to/dsh-project-automemory
```

## Release (maintainers)

1. Bump `version` in `package.json` and update the [English](CHANGELOG.md) and [Chinese](loc_docs/CHANGELOG.zh.md) changelogs.
2. Run `node --test` and inspect the package with `npm pack --dry-run`.
3. Review the staged release files, then commit, tag and push.

```bash
git commit -m "release: v0.4.1"
git tag v0.4.1
git push --atomic origin main v0.4.1
```

4. Publish to npm (run `npm login` first):

```bash
npm publish
```

5. Publish release notes on GitHub for that tag.

## Limitations

- Only top-level `*.md` files are auto-loaded; other files and subdirectories are reachable through the `memory` tool's `view` only.
- Memory is keyed by project root (`.git`): all subdirectories of a monorepo share one memory; separate repositories in one parent directory stay independent.
- External edits become visible at the next turn's start; writes made through the tool during a turn are loaded from the next turn onward.
- Memory is local `~/.dsh` data: it is not committed with the repository.
- Do not store secrets; `.project.json` records which absolute path owns a slug.

## License

MIT © 2026 ThereWasAYang
