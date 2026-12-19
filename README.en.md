# dsh-project-automemory

[中文](README.md) · [Changelog](docs/CHANGELOG.md)

Per-project automatic memory for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH). After a successful turn, the plugin extracts reusable project knowledge in the background and saves it in the project's private directory under the DSH home. Later conversations load the notes automatically. Use the `memory` tool to inspect and edit them.

For example, if you explain that this repository uses pnpm and the assistant verifies that CI runs `pnpm test:ci`, the next conversation can pick up that convention even if the assistant never called `memory`.

> **Extraction and semantic review are enabled by default.** Auxiliary requests to the session model may incur charges. Starting in 0.5.0 they include notes from the project index and workspace conventions already loaded by DSH. Set `autoExtract: false` to disable these requests while keeping automatic loading and the `memory` tool. See [Automatic extraction](#automatic-extraction).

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

To pin a Git install to a published version, append its tag to the repository URL, for example `#v0.5.0`.

```text
install_bundle  target = https://github.com/ThereWasAYang/dsh-project-automemory.git#v0.5.0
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

Open the Session panel from the conversation header. **Project memory** appears below Background jobs by default. The panel shows automatic notes from `AUTO_MEMORY.md` alongside list items and paragraphs in the project index (normally `MEMORY.md`), including notes the assistant saves directly with the `memory` tool. Click a row to read the full note and see its source.

- The more recently modified file comes first. Automatic notes keep their original order. Index entries lack individual timestamps, so the panel shows entries appended at the end first. Matching topics with identical text appear only once.
- Use **Up to 5** to choose a combined limit of 1–20 entries. The client remembers your selection. Select the configured default to clear the override. This affects only the display, leaving storage, model calls and the context budget unchanged.
- **Open memory folder** opens the project's `memory/` directory on the computer running DSH, creating it if needed. If the file manager is unavailable, use **Copy path**.
- Only the DSH owner can access this section. Existing notes remain visible when extraction is off. The panel reads only these two files and respects `maxSourceBytes` for the index. Find other topic files in the folder.

## Automatic extraction

### Priority and notifications

**Applicable workspace conventions (such as `AGENTS.md`) > explicit notes (normally `MEMORY.md`) > automatic notes (`AUTO_MEMORY.md`)**. Newer facts win within a source. DSH loads workspace conventions. The plugin leaves those files untouched and respects scoped rules without permanently erasing project-wide explicit notes on their account.

The model compares meaning and scope. The plugin resolves priority and recency. “Install with npm” conflicts with “We switched to pnpm” even under different keys. A frontend using pnpm and a backend using uv can share a topic label.

| New note | Conflicting older note | Result | Chat feedback |
|---|---|---|---|
| Automatic | Automatic | Replace older facts | Update notice |
| Automatic | Explicit | Discard the proposal | None |
| Explicit | Automatic | Remove conflicting automatic notes | Update notice |
| Explicit | Explicit | Keep the new explicit note and remove superseded ones | Update notice and a reminder at the end of that turn’s completed reply |

Equivalent notes are consolidated quietly. A user can explicitly retire an automatic fact without supplying a replacement. The model must cite the user's wording from this turn. Age alone never expires a fact. In Web chat a status appears above the composer without opening the Session panel or asking for confirmation. The client attaches the reminder to the matching reply even when review finishes late. The live Host session retains up to 50 update records with their type, turn and time. The original answer and conversation history stay unchanged.

### When review runs and what it sends

- A successful ordinary turn triggers one background request to the answering model for extraction and review. The user's text and visible final answer are each limited to 4,096 UTF-8 bytes, keeping both ends. Subagents, cancellations, failures, truncated answers, mid-turn project switches, detected credentials and requests to skip memory suppress extraction.
- Turns that mutate files with `memory` skip conversation extraction to avoid learning deleted notes again. Creating, inserting, replacing or moving notes into the index can trigger one separate background review per successful write when there are facts to compare. Explicit writes take effect immediately. These reviews omit the conversation and generate no new notes.
- Comparison uses recognized index items and paragraphs, automatic notes and workspace instructions already loaded by DSH. For in-place edits the model also sees the replaced item. Index front matter, comments, fenced code and suspected credentials are skipped. The request has no tools, attachments, reasoning blocks, raw tool outputs, other topic files or prior conversations. Reviews exceeding 65,536 serialized input bytes are skipped. Output is limited to 2,048 tokens.
- Each turn can add up to three automatic notes of 384 UTF-8 bytes each. Recent notes come first. The file budget drops whole older notes. Keep one fact per index bullet. The plugin tracks actual edits, including prepends, and detects new external entries observed during its lifetime on subsequent eligible turns. It preserves existing explicit notes when it cannot establish which is newer.
- The model supplies candidate facts, relationships between IDs and evidence of expiry. The Host validates references and checks both file revisions under the project lock before editing. It holds no lock during generation. Timeouts, invalid responses, intervening edits and disposal discard pending decisions. A turn starting before publication may still see the previous snapshot.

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

Keep both READMEs at the repository root and all other public documentation in `docs/`. Store local material such as reviews and design drafts in `loc_docs/`. Keep that directory out of Git and npm packages.

For local development, install the directory instead of the git URL; reinstalling after a code change picks up the new files:

```text
install_bundle  target = /path/to/dsh-project-automemory
```

## Release (maintainers)

1. Bump `version` in `package.json` and update the [English](docs/CHANGELOG.md) and [Chinese](docs/CHANGELOG.zh.md) changelogs.
2. Run `node --test` and inspect the package with `npm pack --dry-run`.
3. Review the staged release files, then commit, tag and push.

```bash
git commit -m "release: v0.5.0"
git tag v0.5.0
git push --atomic origin main v0.5.0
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
