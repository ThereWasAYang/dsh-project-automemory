# dsh-project-automemory

[中文](README.md) · [Changelog](docs/CHANGELOG.md)

Per-project automatic memory for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH). After a successful turn, the plugin extracts reusable project knowledge in the background and saves it in the project's private directory under the DSH home. Later conversations load the notes automatically. Use the `memory` tool to inspect and edit them.

For example, if you explain that this repository uses pnpm and the assistant verifies that CI runs `pnpm test:ci`, the next conversation can pick up that convention even if the assistant never called `memory`.

> **Extraction and semantic review are enabled by default.** Auxiliary requests may incur charges. They use the session model by default or a separately configured model. They can include the project index and workspace conventions already loaded by DSH. Set `autoExtract: false` to disable these requests while keeping automatic loading and the `memory` tool. See [Automatic extraction](#automatic-extraction).

Memory lives outside the project directory, so it is not shared across projects (unlike `~/.dsh/AGENTS.md`) and is not visible to other agents working in the checkout (unlike a project `AGENTS.md`).

The design follows Claude Code's auto-memory approach: project-private, automatically loaded, model-maintained, human-readable.

> Distribution: **npm registry** (`dsh-project-automemory`); installing from GitHub (Git) is also supported. `index.js` and `lib/` are directly runnable ES modules with no build step.

## Install

Requires Node.js 24 or later and DSH `^0.3.0-rc.2`. Starting with 0.6.0, the plugin uses the DSH Plugins page and live settings interfaces. If you use DSH 0.2.x, upgrade the host first.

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

To pin a Git install to a published version, append its tag to the repository URL, for example `#v0.6.0`.

```text
install_bundle  target = https://github.com/ThereWasAYang/dsh-project-automemory.git#v0.6.0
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
    ├── AUTO_MEMORY.md                # automatic summaries and optional detail links
    └── topics/                       # Markdown details for on-demand access
        ├── release.md                # example of a manually maintained procedure
        └── auto-deploy-<hash>.md     # example of an extracted procedure
```

- The **project root** is the nearest ancestor of the working directory containing a marker from `projectRootMarkers` (default `.git`). If none exists the working directory is the root. Windows uses the actual on-disk path spelling so case variations resolve consistently.
- The plugin **creates the directory** on the first write or explicit folder open. Starting a conversation, viewing the panel, reading or searching an empty project, and extracting no eligible facts leave the registry untouched.
- The **directory name** comes from the absolute project path with characters outside `[A-Za-z0-9_-]` replaced by `-`. Names over 100 characters use the first 80 characters, a dash and a 12-character path digest. Existing longer names remain accessible after ownership verification. On collision the plugin tries an eight-character digest suffix, then the full digest.
- The **identity file** `.project.json` identifies the owner. A damaged identity or a nonempty directory without an identity is left untouched. The plugin looks for another verified or free directory and fails if none is available. To recover previous notes, back up both directories, verify the project path and merge the Markdown files manually.
- **Automatic loading** reads the contents of top-level `*.md` files within `maxSourceBytes`. The configured `indexFile` (default `MEMORY.md`) comes first, then other explicit files in name order, then `AUTO_MEMORY.md`. A file containing only the automatic memory marker is skipped. The default context budget (`maxBytes`) remains 16 KiB. Explicit notes take priority. Remaining space goes to whole automatic notes, newest first. Use `memory search` to find older notes. Setting `maxBytes` to zero disables both loading and extraction. The `memory` tool and Session panel remain available.
- **Refresh** checks the project, visible snapshot and file metadata each turn. A project change, content change or missing snapshot after compaction triggers a new reminder. Removing the last eligible file explicitly clears the previous snapshot. Switching projects retains the conversation history. Use separate conversations to keep their contexts independent.

The injected content is an ordinary sourced `user/message` (`<system-reminder>`-framed, `source.kind = "project-memory"`), so it replays, compacts, and resumes exactly like other session history.

### Saving and reading topic details

- **Automatic extraction** can include a reusable procedure, design rationale or verified troubleshooting guide in the same request. The plugin writes a short summary and a `[details](topics/auto-….md)` link to `AUTO_MEMORY.md`. It chooses the filename and stores up to 4 KiB of Markdown detail in that file. Short facts need only a summary. The plugin leaves existing notes in place and does not add automatic links to the explicit index.
- **Explicit notes** can use any descriptive topic name. For example, put the steps in `topics/release.md` and add `- Check the version before publishing. See [release steps](topics/release.md)` to `MEMORY.md`. You can ask the assistant to do both with the `memory` tool. Manual topics work with extraction disabled.
- **On-demand reading** uses `{"command":"view","path":"topics/release.md"}` for the full procedure or `{"command":"search","path":"topics","query":"release"}` to find it. The reminder lists eligible paths and refreshes when files are added, moved or removed. The plugin scans up to 512 directory entries recursively, skipping hidden names, links and names that look sensitive. The catalog uses up to 2 KiB and at most one eighth of `maxBytes`. Background review receives automatic summaries with a flag for available details. It does not read the topic bodies.
- **Updates and cleanup** preserve details when a fact is reaffirmed. A replacement is written before the summary link changes. When summaries are replaced, retired or evicted, the plugin tries to remove their old generated versions. It preserves edited files, moved files and versions still referenced in the explicit index.

## Managing notes in the Session panel

Open **Session panel → Project memory** from the conversation header. Only the authenticated DSH owner can access these controls. The panel shows explicit index notes (normally `MEMORY.md`) and automatic notes (`AUTO_MEMORY.md`).

- **Auto-extract in this session** pauses pending and active reviews for this session only. It cannot recall data already sent to a provider. Saved notes still load and explicit writes still work. Resuming starts with the next turn and never replays skipped turns. Pause state lasts for the current Host process.
- **Current context** measures the visible reminder in bytes. **Next turn estimate** appears before loading or when files or configuration change. Expand **Context files** to see other top-level files, truncation, omissions and the separate automatic storage limit. Refresh after external edits. The panel offers recovery guidance for invalid files, input limits, timeouts and failed reviews.
- **Note counts** use distinct key and text pairs, with explicit copies taking priority. The most recently modified file comes first. Automatic notes keep their order. Index entries appear last-to-first. Choose 1–20 notes per page and use the page controls to see more. Selecting the configured default clears the local override.
- **Expand a note** to copy the text, read linked details or confirm deletion. Edit protected blocks such as annotated or nested lists in the original file. **Move to index** writes an automatic note to the explicit index with its detail link, then removes the automatic entry. Stale edits are refused. Refresh and check the current version.
- **Open memory folder** opens the project's `memory/` directory on the Host, creating it if needed. Use **Copy path** if the file manager is unavailable.

### Update notices and undo

Expand the notice above the composer to see the topics added, replaced or retired. You can dismiss it manually. The browser records the timestamp when it first displays an update, preventing repeats after a reload or session switch in the same tab. **Undo last automatic update** is also available in the panel after the notice disappears.

Undo checks the project and file revisions before restoring changes made by the latest background review, including any generated details it retired. It preserves the explicit edit that triggered a review. Manual deletion and promotion are outside its scope. The original session can undo the latest update for that project while the Host retains its in-memory record. Configuration changes, restarts, subsequent writes and cache limits can invalidate it. Recovery data is limited to 4 MiB per update and 16 MiB across at most 32 projects.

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

**Equivalent notes follow the same priority rules and are consolidated quietly.** Explicit notes take precedence even over newer automatic notes. Within the same source, the new topic and wording win. Repeating an identical automatic note that already leads the file does not rewrite it. Deduplication alone triggers no conflict notice.

A user can explicitly retire an automatic fact without supplying a replacement. The model must cite the user's wording from this turn. Age alone never expires a fact. The client attaches a reminder to the matching reply even when review finishes late. The live Host session retains up to 50 updates with their type, topic keys, turn and time. The original answer and conversation history stay unchanged.

### When review runs and what it sends

- A successful ordinary turn usually triggers one background request for extraction and review. The user's text and visible final answer are each limited to 4,096 UTF-8 bytes, keeping both ends. Subagents, cancellations, failures, truncated answers, mid-turn project switches, detected credentials and requests to skip memory suppress extraction.
- Turns that mutate files with `memory` skip conversation extraction to avoid learning deleted notes again. Creating, inserting, replacing or moving notes into the index can trigger one separate background review per successful write when there are facts to compare. Explicit writes take effect immediately. These reviews omit the conversation and generate no new notes.
- Conversation extraction compares recognized index items and paragraphs, automatic notes and workspace instructions already loaded by DSH. If active workspace instructions appear to contain credentials, the plugin skips extraction for that turn to avoid disclosing secrets or omitting applicable rules. Explicit edit reviews compare notes only. For in-place edits the model also sees the replaced item. Index front matter, comments, fenced code and suspected credentials are skipped. The request has no callable tools, attachments, reasoning blocks, raw tool outputs, other topic files or prior conversations.
- `extractToolTrace` is off by default. When enabled, conversation extraction can include up to 2,048 UTF-8 bytes of completed test, build and static check summaries from the current turn. Summaries can contain a filtered command including package names and relative source filenames, preceding environment variable names, the outcome and a recognized error code. Silent checks need an explicit successful exit code. Checks with unrecognized arguments, email addresses, connection strings or suspected credentials are skipped. Variable values, raw output and background jobs are excluded. Explicit edit reviews omit these summaries.
- `extractProvider` and `extractModel` independently override the session provider and model for both extraction and review. Leaving either field blank inherits its session value. **Set both fields if you switch between providers** to avoid inheriting an incompatible combination. The plugin will not reroute failed requests to a different provider. Check that you can share the inputs above with any alternate provider. The usual output limit is 2,048 tokens. For reasoning models the plugin prefers `none`, `minimal` or `low` effort, allows 4,096 output tokens and doubles the configured timeout.
- The serialized review input is capped at 384 KiB. If the Host supplies a context window, the plugin reserves space for system instructions, message formatting and output, then budgets one UTF-8 byte per remaining token. This conservative estimate can be smaller than the actual capacity. Oversized reviews first omit the tool summary and previous wording. If the full comparison still cannot fit, the plugin may consolidate existing notes when there is work to do and all notes fit. It cannot add new notes or infer expiry from that turn. Otherwise it skips review and logs the stage on the Host.
- Each turn can add up to three automatic notes with summaries of up to 384 UTF-8 bytes each. The plugin discards invalid candidates’ content and validates every relationship using the original IDs. Equivalent proposals share vetoes from workspace rules and existing notes. A suspected credential disqualifies the entire group. Independent eligible proposals can still be saved. Instruction injection or invalid references reject the entire response.
- `AUTO_MEMORY.md` defaults to **65,536 UTF-8 bytes (64 KiB)** including the marker, formatting and detail links. Topic bodies are stored separately. New and reconfirmed facts come first and eviction drops whole notes. At 85% capacity, the plugin suggests moving recurring core constraints into the index or `topics/*.md`. It never promotes facts automatically.
- Keep one fact per index bullet. The plugin tracks actual edits, including prepends, and detects new external entries observed during its lifetime on subsequent eligible turns. It preserves existing explicit notes when it cannot establish which is newer and protects complex structures such as annotated notes and nested lists from deletion.
- The model supplies candidate facts, relationships between IDs and evidence of expiry. The Host validates references and checks both file revisions under the project lock before editing. It holds no lock during generation. Concurrent additions can trigger a fresh read and one additional model request within the same deadline. Removing or rewriting an explicit or automatic note stops the retry. Timeouts, invalid responses and disposal discard pending decisions. A turn starting before publication may still see the previous snapshot.

**Review and removal** work through `memory` commands such as `view`, `str_replace` and `delete`, or directly in an editor. Preserve the first-line marker and the `- **topic**: fact` format. A file with a missing marker, invalid entries or an excessive size is left untouched until resolved. Disabling extraction leaves existing notes eligible for loading. To clear automatic notes and stop accumulating new ones, first disable extraction, then use `memory delete` on the project's `AUTO_MEMORY.md` so the plugin can clean up associated generated files. If deleting the file directly on disk, check `topics/` separately.

**Privacy** checks skip common credential patterns and requests to keep information out of memory. They cannot catch every case, and the model can make mistakes. Disable extraction before sensitive work and review the file periodically. Deleting a memory file leaves existing DSH conversation history intact.

## The `memory` tool

All paths are relative to the project memory directory.

| command | parameters | effect |
|---|---|---|
| `view` | `path` (omit or `/` to list) | list the directory or read a file |
| `search` | `query`, optional `path` and `regex` | recursively search Markdown for matching lines with relative paths, line numbers and snippets |
| `create` | `path`, `file_text` | create a new file (fails if it exists) |
| `str_replace` | `path`, `old_str`, `new_str` | replace text that occurs exactly once |
| `insert` | `path`, `insert_line`, `insert_text` | insert before a 0-based line and preserve the BOM and line endings. A final newline terminates the inserted line |
| `delete` | `path` | delete a file |
| `rename` | `old_path`, `new_path` | rename or move a file |

Plugin writers in the same project share a lock across local processes. Edits are staged in a temporary file and atomically replace the original. External editors do not take the lock, so avoid simultaneous manual edits to the same file. Memory paths must be free of symbolic links and Windows junctions.

Both `view` and `search` return up to 65,536 UTF-8 bytes. Truncation respects character boundaries and includes a notice. Search is case-insensitive and literal by default. Set `regex: true` for a JavaScript regular expression with a two-second search timeout. For example, `{"command":"search","path":"topics","query":"pnpm (test|build)","regex":true}` searches topic files. Omit `path` to start at the root or specify a single Markdown file. A query must fit on one line in 512 UTF-8 bytes. Each search visits at most 4,096 directories or files, scans up to 16 MiB and returns the first 100 matching lines. Narrow the path or query if a limit is reached.

## Configuration

Open **Plugins → Installed → dsh-project-automemory → Project memory → Configure** to edit all 11 fields. Check whether sharing filtered commands is appropriate before enabling **Verification summaries**. Leave both provider and model IDs blank to follow each session.

**Save changes** persists your edits through DSH and reloads the runtime, cancelling active background reviews. **Reset to inherited values** stages the removal of local overrides for the next save. The form reports read-only deployments and concurrent edits. You can also configure the profile's `cordis.patch.yml` directly.

```yaml
- id: project-memory
  name: 'dsh-project-automemory'
  config:
    maxBytes: 16384
    maxSourceBytes: 262144
    projectRootMarkers: ['.git']
    indexFile: MEMORY.md
    autoExtract: true          # set to false to disable background model calls
    extractProvider: ''        # empty inherits the session provider
    extractModel: ''           # empty inherits the session model
    extractToolTrace: false    # include filtered verification summaries
    autoExtractTimeoutMs: 20000 # base timeout in ms, doubled for reasoning models
    maxAutoMemoryBytes: 65536  # also limited by maxSourceBytes
    recentMemoryCount: 5       # default entries in the Session panel (1–20)
```

An explicit `maxAutoMemoryBytes` in an existing profile still applies. To adopt the new default, set it to `65536` or remove the override.

Byte budgets must be safe integers. The minimum is 0 for `maxBytes` and 1 for `maxSourceBytes` and `maxAutoMemoryBytes`. Extraction is disabled if the smaller of the latter two cannot fit the marker and one minimal entry. `autoExtractTimeoutMs` accepts integers from 1 to 2,147,483,647. The same upper bound applies after doubling.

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
npm test                   # unit, concurrency and simulated plugin tests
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
git commit -m "release: v0.6.0"
git tag v0.6.0
git push --atomic origin main v0.6.0
```

4. Publish to npm (run `npm login` first):

```bash
npm publish
```

5. Publish release notes on GitHub for that tag.

## Limitations

- Only top-level `*.md` files have their contents loaded automatically. The `topics/` directory contributes paths only. Use `search` to find nested Markdown and `view` to read it.
- Memory is keyed by project root (`.git`): all subdirectories of a monorepo share one memory; separate repositories in one parent directory stay independent.
- External edits become visible at the next turn's start; writes made through the tool during a turn are loaded from the next turn onward.
- Memory is local `~/.dsh` data: it is not committed with the repository.
- Do not store secrets; `.project.json` records which absolute path owns a slug.

## License

MIT © 2026 ThereWasAYang
