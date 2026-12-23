# Changelog

[中文更新日志](CHANGELOG.zh.md) · [Overview](../README.en.md)

## 0.8.0 (unreleased)

- Use the workspace path shown in DSH for each memory library. Retire project root markers and [upgrade existing libraries in place](installation.md#update-and-migrate). Separate workspaces within one repository now keep independent notes.
- **Restore defaults** at the top of Configuration applies the plugin defaults in one click, even with invalid edits or a missing model. Memories are kept.
- Set separate user input and final reply limits, both 4 KiB by default. The right panel shows the active limit. Longer user input skips extraction. A longer reply is omitted in full. Increasing the limits may increase token usage and latency.
- Remove optional tool verification summaries from background extraction. Existing `extractToolTrace` settings are ignored. No action is needed.
- [Experience](extraction.md#how-experience-is-recorded) covers corrections, confirmed approaches and reusable solutions. The main model is prompted to save the problem and verified solution together when one problem in the same task takes at least three attempts.
- Unify project memory in four categories with source and time metadata. [Automatic upgrades](installation.md#update-and-migrate) verify a per-project ZIP and create no review tasks. Inspect history, retry or roll back on demand. Rollback verifies a separate backup of current notes first.
- Resolve conflicts in the [Session panel](memory.md#session-panel) or session header. Each project retains its latest ten proposals across conversations.
- Preload up to 256 valid index entries. Search all formal notes. Pending changes, raw provenance and backups stay outside agent retrieval.
- Use one decision path for explicit saves and extraction. Filter, edit, confirm deletions, recheck changes and undo moves between categories. Details, batches and supplementary extraction may increase model usage.
- Check compatible npm updates, reuse verified macOS path aliases, handle AppleDouble metadata for locks on exFAT, and let one-shot headless reviews finish before shutdown.

## 0.7.0 — 2026-12-20

- Expand [extraction usage](memory.md#extraction-usage) in the Session panel to check model calls, input tokens, cache hits, hit rate and output tokens. Partial results are flagged.
- Use [`memory save`](memory.md#tool-commands) for a titled summary and optional details in one call. Explicit and automatic notes share the Markdown format. Explicit saves work while paused.
- Choose a [dedicated model](configuration.md#model-selection) with a switch and linked menus. **Check older configurations**. An incomplete pair suspends background calls until you complete it or switch back to following each session.
- Send stable history before conversation text. Adding automatic notes preserves existing prefixes and IDs where possible. Files and the panel still put the newest automatic notes first.
- Shorten both overviews and organize detailed guides by task.

## 0.6.0 — 2026-12-20

**Upgrade requirements**　Use Node.js 24 or later and DSH `^0.3.0-rc.2`. If you use DSH 0.2.x, upgrade the host before updating the plugin.

- Manage explicit and automatic notes in the Session panel. Inspect counts and context use, preview topic details, pause extraction per session, copy, promote or delete individual notes.
- Inspect affected topics in chat and undo the latest automatic update when the files still match.
- Configure all 11 settings through the Plugins page. Extraction uses the current session model by default. Tool verification summaries are opt-in.
- Raise automatic storage to 64 KiB by default. Keep the 16 KiB context budget, save reusable details under `topics/` and search Markdown recursively.
- Improve duplicate handling, file recovery, privacy filters and Windows project identification.

## 0.5.0 — 2026-12-20

- Review explicit and automatic notes together by meaning. Workspace conventions take precedence, followed by explicit notes and then automatic notes. Newer information wins within a source.
- Remove superseded entries and retire obsolete automatic facts with direct evidence. Automatic proposals that contradict explicit notes are silently discarded.
- Show non-blocking updates in Web chat. When a newer explicit note replaces an earlier one, repeat the update at the end of the completed reply.
- Background reviews now include project index entries and workspace conventions already loaded by DSH. Explicit index writes can trigger additional reviews. Set `autoExtract: false` to disable auxiliary model calls.

- Fix an empty Session panel after the `memory` tool saves a note to `MEMORY.md`. Project memory now shows both index and automatic notes, with the source visible when expanded.
- Label the count selector “Up to 5” to clarify that it sets the combined display limit.

## 0.4.0 — 2026-12-19

- Show recent automatically extracted notes for the current project in the Session panel. Expand any row to read the full note. The list refreshes when extraction finishes.
- Choose 1–20 notes in the panel or set the default with `recentMemoryCount` (initially 5). Open the project memory folder directly or copy its path when no file manager is available.

## 0.3.0 — 2026-12-19

- Automatically extract project preferences, decisions, commands and verified fixes after successful turns. This is enabled by default and uses up to one extra background request to the answering model per eligible turn. Set `autoExtract: false` to disable it.
- Merge new facts and corrections into a bounded `AUTO_MEMORY.md` in the existing private project directory. Preserve handwritten files and intervening edits. Skip cancelled or incomplete turns and turns with detected credentials.
- Add a [Chinese changelog](CHANGELOG.zh.md) covering the full release history.

## 0.2.1 — 2026-12-19

First npm release: `dsh-project-automemory` is published on the npm registry, so DSH can offer its native update button for the bundle. Git installs remain supported.

- Serialize plugin writes across local processes and publish edits atomically.
- Verify directory ownership at every fallback, reject linked parent directories and reuse the on-disk project path spelling on Windows.
- Refresh memory when the active project changes, a file is rewritten with its timestamp preserved or the last eligible file is deleted.
- Limit complete tool views to 65,536 UTF-8 bytes and align tool hints with the configured index and loading rules.
- Handle Windows short path aliases and transient lock acquisition failures.
- Run unit, concurrency and simulated host tests on Ubuntu and Windows.

## 0.2.0 — 2026-12-17

Verified compatibility with DSH 0.3.0-rc.3.

- No runtime or range changes beyond 0.1.1 were required: `engines.dsh` (`^0.2.1-rc.5 || ^0.3.0-rc.2`) already matches 0.3.0-rc.3. This release documents the verification and carries the version users pinned to v0.1.0 should move to.
- Verified on 0.3.0-rc.3: fresh conversations receive project memory (`agent/pre-step` now also carries `modelSelection`), the `memory` tool is registered under the root tool-registry model and works, and `workingDirectory.get(session)` plus `Session.eventAt`/`surface.nodes` are unchanged. The 38 unit tests pass.
- Upgrading from v0.1.0: `remove_bundle` then reinstall pinned to `#v0.2.0` (v0.1.0 is the only release whose `engines.dsh` rejects 0.3.0-rc.3).

## 0.1.1 — 2026-12-15

Compatibility with DSH 0.3.0-rc.2.

- Widen `engines.dsh` from `^0.2.1-rc.5` to `^0.2.1-rc.5 || ^0.3.0-rc.2`, so DSH 0.3.0-rc.2 no longer refuses to load the bundle. The `@deepseek-ai/*` peer ranges use the same union.
- No code changes were needed: the plugin surfaces it uses (`agent/pre-step`, `ctx.tools.register`, `ctx.workingDirectory.get`, the `Session` surface, `createUserMessage`) are unchanged in 0.3.0-rc.2.

## 0.1.0 — 2026-11-07

First public release.

Distributed through GitHub: install with `install_bundle target = https://github.com/ThereWasAYang/dsh-project-automemory.git` (optionally pinned with `#v0.1.0`). No npm package is published.

- Per-project private memory directories under `$DSH_HOME/projects/<project-slug>/memory/`,
  created automatically for every project a conversation runs in.
- Automatic loading at the first step of every turn: top-level `*.md` files
  (index file `MEMORY.md` first) are injected as a durable, sourced
  `user/message` within an explicit UTF-8 byte budget.
- Content-digest refresh: changed, removed, or compaction-dropped memory is
  re-injected on the next turn with explicit replacement wording.
- Model-facing `memory` tool with `view`, `create`, `str_replace`, `insert`,
  `delete`, and `rename` commands, with lexical path containment and
  symlink rejection.
- Project identity recorded in `.project.json`, with SHA-1 slug-collision
  fallback so distinct projects never share memory.
- 38 unit tests (`node --test`) covering path safety, snapshot loading,
  store operations, and rendering budget behavior.
- English and Chinese plugin display metadata; original SVG icon.
