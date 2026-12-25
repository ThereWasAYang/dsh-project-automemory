# Save and manage project memories

[Overview](../README.en.md) · [中文](memory.zh.md) · [Extraction](extraction.md) · [Configuration](configuration.md)

## Session panel

Open **Session panel → Project memory**. By default you can browse the 10 most recent saved notes, five per page. Category filters narrow this list. Searching checks topics, descriptions and details across the whole library, then shows the latest matches for the selected category. Clear the search to return to recent notes. The page size is shared with [Configuration](configuration.md#recent-notes-and-file-sizes).

A short notice under **Auto-extract in this session** explains when oversized user input skips extraction or an oversized reply is omitted. It shows the current limit (4 KiB by default) and clears on the next turn without creating a pending decision or a retry prompt. [See input limits](extraction.md#what-gets-sent)

| Situation | Action |
| --- | --- |
| New note refined during the same turn | The panel shows one addition at the end of the turn. No confirmation is needed |
| Clear correction to an existing memory | The notice beside the input shows the original and the active update. Choose **Undo** or **Accept** |
| Update pending from an older version | Choose **Update memory** or **Keep current**. Expand **Review source** to inspect details |
| Several possible targets or incompatible proposals with no clear correction | The current memory stays in effect. The plugin withdraws ambiguous suggestions without prompting. |
| Deletion | Confirm to remove the note and its proposal. Deletion cannot be undone. Chat history and separate backups may still contain the original |
| No decision yet | A new correction is accepted on the next turn in this session or when the host closes. Up to ten unresolved deletions and legacy proposals are retained per project |
| File, proposal or rules changed | Old buttons expire. Recheck the latest differences and confirm again, or discard the proposal |
| Missing target | Discard or recheck the update and save it with a new ID. A deletion proposal closes if the note is already gone |
| Review failed | Nothing new takes effect. Check the model and files, then retry. Provide the fact again if the original source is unavailable |

The plugin preserves the original if it cannot identify the right target or verify the applicable rules. Matching titles alone cannot authorize a replacement. Older proposals remain subject to their original review checks.

Filter saved notes by category and search their topics, descriptions and details. Expand a row for its path, source session, extraction and revision times and any confirmation time. Copy, edit or delete it directly. Owner edits clear proposals for that note. The editor shows UTF-8 byte counts. The plugin preserves annotated notes and withdraws proposals it cannot apply safely. The desktop host can open the directory. Other hosts offer a path to copy.

Up to **256 valid index entries** load in file order, each containing just a description and path. Headings, blank lines, comments, examples, broken links and repeated IDs do not consume extra slots. Adding or materially revising a fact moves it to the top. Reads and duplicates preserve order. A small known model window can reduce the estimated number of whole entries that fit. All saved notes remain searchable.

## Extraction usage

Expand **Extraction usage** for auxiliary calls, input, cache reads, hit rate and output in this session. The weighted rate includes calls reporting both input and cache data. Partial data is marked. Pausing applies to one session. Resuming starts with the next turn. Usage covers the latest 1,024 sessions with calls. Active requests are retained until completion. Clearing statistics leaves pause choices intact. Reloading the plugin clears in-memory statistics and undo history.

## Dream history

Select **Dream history** under **Project memory** in the Session panel. Choose a group to inspect the original, reason and expiry. **Restore original** gives you a choice to cancel or restore just that group. Restoration protects the recovered version. You have 30 days, even after new turns, Host restarts or disabling AutoDream. Deletion, changes to the retained version, pending conflicts, an occupied path, an oversized result or a failed integrity check can prevent restoration.

Archived originals live under `backups/dsh-project-automemory/<library>/dream/` in the DSH home. Schedules and usage are stored separately in `.project-memory/`. Usage logs contain opaque identifiers and metering fields such as purpose, times and counts. See [eligibility and usage filters](configuration.md#autodream).

## Notices and undo

**New notes saved during a turn** appear in the panel when the turn ends. If the assistant revises a new note several times, the panel shows only the last version that passed validation. While that addition is the latest reversible update, **Undo** removes the entire new note. Intermediate versions cannot be restored.

Suppose you say “Zhang San likes fish” and later correct it to “I was mistaken. Zhang San actually likes lamb.” Once the correction is identified, the saved note changes to lamb immediately. A non-blocking notice remains beside the input even if you close the panel, reload the page, switch sessions or pause extraction. Choose **Compare details** to see the original and updated bodies.

- **Undo** restores the original file, category and index position for that note alone. The plugin refuses to overwrite a later change to the target.
- **Accept** keeps the current value, closes the notice and deletes the temporary backup. Starting another turn in the same session or closing the host also accepts it. A background correction completed after the next turn starts remains reversible until the following turn.

Temporary originals live in `$DSH_HOME/backups/dsh-project-automemory/<project-backup-key>/replacements/`. Only the originating session on that host has the controls. Temporary copies stay out of model requests and search. A normal shutdown removes them. After a crash, the next startup or project access cleans up verifiable copies from terminated processes. The plugin preserves externally modified copies and refuses to restore from them. Migration ZIPs remain separate.

Ordinary additions and manual edits still show a brief notice. Changes without automatic replacements can use **Undo latest update** in the same session and host while the files still match. These snapshots are limited to 4 MiB per change, 16 MiB and 32 projects per host.

## Memory directory

**One DSH workspace has one memory library.** For example, group the backend and docs folders into a single workspace to share saved notes and pending decisions across sessions. Reorder, add or remove folders, change the main directory or rename the workspace and the library stays with it. A separate workspace has its own notes even if it uses exactly the same name and folders.

Desktop and Web sessions use the workspace ID assigned by DSH. The plugin creates a new library on first write or when you open its folder. The folder name combines the original workspace title with a short digest of its ID, for example `Story-Studio--b82ee794`. A collision extends the suffix. The folder name stays fixed. Existing libraries keep their original paths. Removing a workspace leaves its files intact. A recreated workspace gets a new ID and a separate library. **Open memory folder** takes you to the current session’s library.

Command-line hosts without a workspace registry use the explicit local session directory supplied by DSH. Equivalent spellings of a real path can reuse the same path library. A new CLI path library is separate from a registered workspace. When the desktop or Web host cannot confirm membership, the conversation continues without memory access. When you switch workspaces, a new snapshot replaces the previous index. Earlier chat messages remain in the conversation.

```text
$DSH_HOME/projects/<slug>/
├── .project.json
├── memory/
│   ├── MEMORY.md
│   ├── Character/
│   ├── experience/
│   ├── project/
│   └── reference/
├── TEMP_MEMORY/
│   ├── TEMP_MEMORY.md
│   ├── Character/
│   ├── experience/
│   ├── project/
│   └── reference/
└── .memory-state/
    ├── state.json
    ├── transactions/
    └── migration/
```

The temporary tree holds deletion requests and legacy proposals. Clearing the last proposal removes its file and temporary index. Empty directories remain. Recovery state, backups and proposals stay outside agent access. Back up the entire store before manual maintenance. [Migration](installation.md#update-and-migrate) verifies a ZIP of the originals before making changes. Only the owner may roll back or restart a rolled-back migration.

Experience uses `experience/`. Notes and pending changes from an earlier development build under `feedback/` appear under Experience. Reading or rebuilding the index preserves their paths. Editing or approving an update moves the formal note to `experience/` with the same ID. New notes and 0.7.0 imports use the new name directly.

### Topic details

One entry in `MEMORY.md` looks like `- [Customer A accepts batch one on Dec 25](project/example.md)`. Its file contains details and conditions. The header records a stable ID, description, category, topic, source session and extraction, revision and confirmation times. Dates are stored in UTC and displayed in local time. Unknown or unconfirmed values use `null`. Keep IDs unique and use the panel to approve proposals.

## Tool commands

```json
{"command":"save","type":"project","key":"acceptance","text":"Customer A will accept batch one on December 25, 2026.","detail":"Only the first batch is scheduled."}
```

| Command | Purpose |
| --- | --- |
| `save` | Propose one fact. Use a `key` of 1–48 letters, numbers, dots, underscores or hyphens starting with a letter or number. A single-line `text` allows 384 UTF-8 bytes and optional `detail` allows 4096. Supply `type` when possible, and `target_id` for an existing note. To clear only its details, include the ID, the unchanged summary and `"detail": ""` |
| `view` | List formal directories, read the index or open a record. Only ID, type, description and body are returned for formal files. Continue long listings with `cursor` |
| `search` | Search the formal index and bodies. A category or file search includes the description even when the body contains more detail. Results include file, line number and matching text. Supports `path`, `regex` and `cursor`. Restart a search after changes |
| `delete` | Propose deletion by file or `target_id` for owner review. Handwritten drafts can be deleted directly |
| `create` | Create a standalone handwritten draft under `notes/*.md` |
| `str_replace` | Replace a unique match in a draft |
| `insert` | Insert text in a draft by zero-based line number |
| `rename` | Rename within the drafts folder without overwriting a file |

Drafts are readable by exact path and excluded from formal search and preloading. Each memory file and index is limited to 64 KiB. Use portable names. The host rejects detected secrets and blocks draft edits during migration preview. Raw file commands cannot modify managed records, headers, indexes, proposals or backups. Regex searches have an independent timeout.
