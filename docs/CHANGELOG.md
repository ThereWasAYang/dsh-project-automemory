# Changelog

[中文更新日志](CHANGELOG.zh.md) · [Overview](../README.en.md)

## 1.0.0 — Unreleased

- **Memory updates and AutoDream progress now use DSH Remote Stream.** The sidebar, composer and memory panel share one subscription per window. Idle windows no longer poll for status. Each window refreshes on reconnect, plugin reload and return to visibility. Memory notices still work when AutoDream is off. [Issue #2](https://github.com/ThereWasAYang/dsh-project-automemory/issues/2)

## 0.9.3 — 2026-12-27

- **Fixed AutoDream blocking DSH Desktop updates.** On DSH `0.3.0-rc.5`, clicking **Install and Restart** could result in `desktop update: task inspection timed out` even with no tasks running. The sidebar and composer now share short status requests, so idle cleanup can stay on during updates. If you still use plugin 0.9.2, you can temporarily turn off **Organize memory when idle**, save, then restore the setting after updating DSH. Automatic extraction can stay on throughout. [Issue #1](https://github.com/ThereWasAYang/dsh-project-automemory/issues/1)

## 0.9.2 — 2026-12-26

- **Fixed update notices on desktop and Web.** For npm installations, the memory panel now offers to open plugin management or ignore a compatible new stable version. Updates are never installed automatically. Memory features remain available when the plugin manager is unavailable.
- **Fixed desktop usage and workspace filtering.** Versions 0.9.0 and 0.9.1 recorded desktop usage but could leave the page unavailable and the workspace picker disabled. Existing records within the retention window are visible after upgrading. Click the folder icon, text or arrow to switch workspaces. Usage stays available when idle cleanup is off.
- **Fixed AutoDream startup on desktop.** Desktop now schedules cleanup according to your saved settings. Cleanup is on by default and can send saved notes from other sessions in the same workspace to the cleanup model, using extra tokens. After upgrading, complete an eligible task before the [idle and memory conditions](configuration.md#autodream) apply. An explicit off setting is preserved. When workspace ownership is uncertain, the plugin skips memory access and leaves unbound libraries untouched.
- **Fixed a misleading correction notice for new notes.** If the assistant saves a preference and then fixes the wording in the same turn, the workspace panel shows one addition when the turn ends. Intermediate wording stays out of the original-versus-current comparison and no **Undo / Accept** card appears.
- **Undo removes the entire addition.** Using **Undo latest update** on that addition removes the new note, even if the assistant changed its topic, category or details. Other notes stay intact. Corrections to existing memories still get a backup and their own controls.
- **Checks and usage counts still apply.** A shared topic alone cannot merge independent facts. Each changed proposal still goes through validation. Retrying a failed check cannot overwrite a later refinement. Extraction statistics count actual model requests, so a single addition may involve multiple checks.

[Notices and undo](memory.md#notices-and-undo) · [When the model runs](extraction.md#when-the-model-runs)

## 0.9.1 — 2026-12-25

**Seeing full paragraphs in Recent memories after upgrading from 0.7.0 to 0.9.0?** Update directly to 0.9.1. Existing notes return to two-line previews as soon as the new interface loads. You can keep your library and index as they are.

- **Fixed sidebar previews after a live update.** An open DSH window could reuse an old stylesheet, leaving long descriptions visible in collapsed rows. The plugin now refreshes changed styles and shares identical styles across panels. Expand a row to read its full description, then collapse it to see at most two lines. The original text, language and hyphenated topic names stay unchanged.
- **Fixed migration of DSH event names.** Technical notes about `user/message` alone go under **Project**. The word `user` inside the event name no longer triggers **Character**. Separate mentions of people, experience and reference links still follow their existing rules. The update preserves classifications and file locations for previously saved notes.
- **Improved Windows test compatibility.** On systems without symbolic link privileges, the tests can use directory junctions and hard links to check that AutoDream rejects linked files and drops stale observations. Runtime permissions and safeguards stay the same.

[Install or upgrade](installation.md#update-and-migrate) · [View and edit notes](memory.md#session-panel)

## 0.9.0 — 2026-12-25

**All directories in one DSH workspace now share a memory library.** Clear corrections take effect immediately and can be undone. While a workspace is idle, AutoDream checks saved notes. You can inspect each change, restore originals by group and compare model usage across workspaces.

> **Before upgrading**　Web profiles enable **Organize memory when idle** by default. This can send saved notes from other sessions in the same workspace, applicable instructions and selected project declarations to the chosen model. Additional charges may apply. To keep extraction on and disable cleanup, open **Plugins → Installed → Project memory → Configuration → AutoDream**, turn off **Organize memory when idle** and save. An explicit `autoDream: false` is preserved.

### When AutoDream runs

The running Web host schedules checks separately for each workspace. After an eligible main task completes, all three conditions must hold.

| Condition | How it works |
| --- | --- |
| Idle for 10 minutes | Time starts when the last activity ends, including other sessions, queued input, approvals, subagents, jobs and memory writes |
| At least 12 hours since the previous run ended | Manual and automatic runs count, including failures, interruptions and runs with no edits. Both waiting periods can overlap |
| Saved memory changed | A nonempty library qualifies on first use. Later checks compare the index and note contents with the last successful result. Timestamps, code, `AGENTS.md`, pending proposals and usage logs alone do not qualify |

If the previous run ended at 10:00 and extraction finished at 21:55, the earliest automatic run is **22:05**, provided memory changed. Leaving the workspace idle overnight does not repeat the run. An unchanged check makes no model calls, adds no history and leaves the interval intact.

- **Manual cleanup.** Open **Session panel → Project memory → Dream history → ··· → Organize this workspace now**. This skips the wait times and the change check. Cleanup must still be enabled. A busy workspace shows the reason and queues nothing. Finishing a manual run restarts the automatic interval.
- **Progress and interruptions.** The sidebar footer shows the workspace name and `dreaming`, or a moon icon when collapsed. The matching button in the workspace's chat footer shows the stage, calls and reported usage. Reading history, switching pages and typing drafts do not interrupt cleanup. Sending a message, starting work or writing memory invalidates pending changes. Dispatched requests still count toward usage.

### What can change and how to restore it

- **Duplicates and corrections.** Two identical eligible copies in the same scope can be deduplicated locally. A difference in sentence-ending periods, extra detail in one copy or an explicit correction requires further review. Different locations, actions or negations in the note text rule out deduplication. The plugin retains an existing note without rewriting its contents. A later timestamp, old age or infrequent use alone cannot remove a note.
- **Expired instructions and conflicts.** A temporary action needs an explicit date and time zone and must have ended at least 24 hours ago. Rule checks require a verifiable mandatory instruction in the root `AGENTS.md` adopted by DSH. Project checks use only the package manager in `package.json`, a single version in `.python-version` or the `go` directive in `go.mod`. Two readings at least 12 hours apart must agree. These rule and declaration checks require a single verified local workspace root.
- **Safeguards.** Confirmed, detectably edited, restored, untraceable and pending versions are protected, as are targets still eligible for undo. Except for exact local duplicates, a proposed retirement needs a second independent check with reordered material. Any doubt keeps the note. Invalid replies, intervening changes or failed backup verification prevent the batch from being applied. [What Dream checks](extraction.md#autodream)
- **Restoration by group.** Archived notes leave preload and search. Open [Dream history](memory.md#dream-history) to compare the original, retained note, evidence and expiry. Restore one group within 30 days without rolling back other changes. The restored version is protected. Restoration works with cleanup disabled. Deletion of a related note, a changed survivor, an occupied path or failed integrity checks can prevent restoration.

### Models, costs and usage

- **Model selection.** Dream follows automatic memory by default. In session mode, automatic runs use the latest eligible main task's model. Manual runs use the initiating session's model. **Use a dedicated Dream model** lists only saved DSH provider and model pairs. An unavailable pair pauses cleanup without rerouting. Turning off extraction or preloading also pauses cleanup. Restoring defaults enables cleanup and clears dedicated model selections.
- **Reasoning effort.** Extraction, save checks and Dream ignore temporary chat overrides. The plugin tries supported levels in the order `none`, `minimal`, `low`, then the first declared level. If none are listed the provider decides. [Model settings](configuration.md#reasoning-effort)
- **Limits.** Each run checks up to three groups in at most six sequential calls and lasts up to 180 seconds. Estimated input and reserved output share a 24,000-token limit. All workspaces for the same owner share a limit of 12 automatic runs requiring a model in a rolling 24-hour period. Manual runs are outside that shared limit. Their tokens still count.
- **Usage page.** In **Plugin configuration → Usage**, choose the last hour, 24 hours, seven days or 30 days. Filter by the whole plugin, automatic memory or Dream. Compare workspaces and select a name for its trend. Unassigned calls appear separately. Opening usage from progress or history starts with Dream in that workspace.
- **Accounting.** Totals start with this version, use request start times and persist across restarts. Input already includes cache reads and writes. Output includes reasoning. Main chat, preload and local search are excluded. Batches, supplements, retries and second checks count separately. The page identifies total-only, partial and missing reports. The session card's extraction counter overlaps these totals and should not be added to them. [Usage details](configuration.md#usage)

### Workspaces, corrections and upgrades

- **One library per workspace.** Requires Node.js 24+ and DSH `^0.3.0-rc.2 || ^0.4.0-alpha.1`. Web profiles use the full workspace ID. Renaming a workspace, adding or removing folders or changing its main directory preserves its library. Two workspaces remain separate even with identical names and paths. Standalone CLI path libraries stay separate.
- **Clear corrections take effect after backup.** If you move a customer's first acceptance date from the 25th to the 29th, the 29th applies immediately. Choose **Undo** or **Accept** beside the composer. The next turn in that session or closing the host accepts the change. This window is separate from the 30-day Dream recovery period. An ambiguous target keeps its original value. Deletion still requires approval. Existing review proposals remain available. [Notices and undo](memory.md#notices-and-undo)
- **Recent notes.** The card defaults to 10 results, five per page. Configure `recentMemoryLimit` and `recentMemoryCount` separately. The card and configuration page share the page size. Display limits leave the full library searchable.
- **File limits.** Each `MEMORY.md` index, topic file, pending note and handwritten draft is limited to 64 KiB. Legacy `maxSourceBytes` and `maxAutoMemoryBytes` settings no longer change this limit. Oversized originals remain intact. Back them up before shortening them and keep complete index links together.
- **Upgrade steps.** Keep `DSH_HOME` and the workspace registry. Stop other writers, update all profiles sharing the directory and restart DSH. An unambiguous legacy library is registered in place. Ambiguous originals are left alone. Upgrade directly from 0.7.0 with automatic local backup before migration. Users of the withdrawn 0.8.0 should update directly. [Installation, migration and recovery](installation.md#update-and-migrate)

## 0.8.1 — 2026-12-24

- Clarified the review prompt so explicit saves no longer ask the reviewer to generate notes. If validation fails, the assistant gets a short reason and skips that fact. Renaming it in the same turn does not trigger the same failed check. Independent facts can still be saved, and invalid results never authorize a write.
- The panel distinguishes a failed check from a pending decision. A later success in the same turn or a delayed background job no longer clears the retry for that failure. Two panels cannot start the same retry concurrently.
- Ordinary statements can wait for background extraction. The reminder omits the storage directory and the tool hides raw filesystem errors. See [when the model runs](extraction.md#when-the-model-runs).
- A preload timeout no longer drops the review model. Each comparison batch gets a fresh DSH call. Known library damage stops unnecessary checks. Windows file operations tolerate temporary locks with bounded waits and content verification.

## 0.8.0 — 2026-12-23

> **Withdrawn.** This version can trigger repeated save attempts. Avoid writing to a migrated library with 0.7.0.

**Each DSH workspace now has its own memory library.** Explicit saves and background extraction share one index. You decide whether to update an existing fact when a new one conflicts with it. Backups and migration run locally.

### Before upgrading from 0.7.0

1. **Keep your existing `DSH_HOME` and `indexFile`.** Stop any DSH processes that could still write to the old library. Update the plugin and restart DSH. You can continue chatting without moving files, sorting notes or approving imports. Migration makes no model calls and runs even when automatic extraction is off.
2. **If a subfolder looks empty, open the original parent workspace.** Suppose sessions under `/app/web` and `/app/api` used to share the `/app` library. Open `/app` in DSH to find those notes. The child workspaces keep independent libraries. The plugin never splits or copies shared notes into them.
3. **Find originals under Project memory → Backup and recovery.** The plugin creates a ZIP for each old library, reopens it and verifies each file. A failed backup leaves the old index intact. The migration report identifies material kept only in the backup, including unresolved conflicts and notes that could not be reliably classified. Keep the unencrypted ZIP private. [Upgrade and recovery guide](installation.md#update-and-migrate)

### Workspaces and files

- Memory follows the path of the workspace that contains the session in the DSH sidebar. Sessions in that workspace share notes. Changing the execution directory temporarily or adding or removing `.git` leaves the library unchanged. Command-line hosts without a workspace list use the explicit local session path supplied by DSH. If ownership is unclear, the conversation continues without memory access.
- Migration combines the old explicit index and managed `AUTO_MEMORY.md` entries in `MEMORY.md`. It merges duplicates and keeps a single reliable explicit fact over a conflicting automatic note in the same scope. After migration, both entry points use the same checks and the separate automatic index is retired.
- Each `MEMORY.md` entry has a short description and a file path. Details live in `Character`, `experience`, `project` or `reference`. Each note can show its source session, extraction time and last edit. Unknown historical sources stay unset. [Directory structure](memory.md#memory-directory)
- Up to **256 valid index entries** load per turn. Headings and blank lines do not count. The assistant can still search the entire saved library and read details on demand. Pending proposals, raw headers and backups stay out of preloading and formal search.

### Reviewing changes during a conversation

- If an acceptance date changes from the 25th to the 29th, the [Session panel](memory.md#session-panel) shows the saved date alongside the proposed change. Choose **Update memory** or **Keep current**. The 25th stays in effect until you decide. Ambiguous changes leave the original untouched.
- Proposals live in `TEMP_MEMORY/` and survive closing the panel, further turns and restarts. Each workspace keeps its **10 most recent** pending decisions across sessions. Older proposals drop out. You can also review them from the session header. Assistant requests to delete saved notes require confirmation. Deletion cannot be undone.
- Filter by category, search summaries and details, inspect sources, edit notes or undo the latest eligible update. You can also rebuild the index. Rolling back a library verifies a separate ZIP of the current version first. The restored library stays read-only until you migrate it again. Rollback does not change the installed plugin version.

### Extraction, privacy and settings

- The main model is prompted to save a problem and its verified solution together under [Experience](extraction.md#how-experience-is-recorded) when the same problem takes at least three attempts in one task. Corrections and methods you explicitly endorse also qualify. Diagnostics and repeated checks do not count as new attempts.
- Automatic extraction uses the current turn’s user messages and eligible final answer. Tool execution summaries have been removed. Each input defaults to **4 KiB** of UTF-8 text. Oversized user input skips extraction for that turn. If only the answer is too long, it is omitted in full. A brief explanation in the panel clears next turn. The original conversation is unchanged.
- [Semantic checks](extraction.md#what-gets-sent) can send saved summaries, details and applicable workspace instructions to the selected model. Large libraries may require multiple requests. Raising the limits may increase token usage and latency. Turn off **Automatic extraction and review** to stop auxiliary calls while keeping explicit saves available.
- [Restore defaults](configuration.md#save-and-reset) saves immediately, enables preloading and automatic extraction, and follows the session model. Saved notes, pending decisions and backups are preserved. Eligible npm installations can display a compatible stable update. You decide when to install it.

| Previous setting or workflow | Behavior in 0.8.0 |
| --- | --- |
| Project root markers and `extractToolTrace` | Removed from settings. Existing values are ignored |
| `maxBytes` | Zero disables preloading and background extraction. Positive values enable entry-based preloading and no longer truncate the index at a byte count |
| `maxAutoMemoryBytes` and `indexFile` | The former remains for compatibility. The latter identifies the legacy index during migration. The old automatic file limit no longer evicts saved notes |
| Custom scripts and instructions | Use `memory save` to propose a fact. Direct file edits are limited to handwritten `notes/*.md` drafts. [Tool commands](memory.md#tool-commands) |

### Reliability fixes

- Switching workspaces cancels obsolete work. The plugin rechecks ownership before saving, approving, undoing or rolling back changes. Preloading yields after 1.5 seconds if storage is slow or busy. One-shot headless sessions wait for active reviews to finish or time out.
- Fix split libraries caused by macOS path aliases, case-sensitive external volumes and exFAT metadata interfering with locks. Damage to an unrelated library no longer blocks new workspaces.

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
