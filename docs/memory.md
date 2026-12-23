# Save and manage project memories

[Overview](../README.en.md) · [中文](memory.zh.md) · [Extraction](extraction.md) · [Configuration](configuration.md)

## Session panel

Open **Session panel → Project memory**. An amber card compares each pending proposal with the current fact. Expand **Review source** for details and the source session. A count remains on a collapsed section. If the panel is closed, open the session header button to decide there.

A short notice under **Auto-extract in this session** explains when oversized user input skips extraction or an oversized reply is omitted. It shows the current limit (4 KiB by default) and clears on the next turn without creating a pending decision or a retry prompt. [See input limits](extraction.md#what-gets-sent)

| Situation | Action |
| --- | --- |
| Proposed update | Choose **Update memory** or **Keep current**. Keeping the current value dismisses only this proposal |
| Several possible targets or incompatible proposals with no clear correction | The current memory stays in effect. The plugin withdraws ambiguous suggestions without prompting. |
| Deletion | Confirm to remove the note and its proposal. Deletion cannot be undone. Chat history and separate backups may still contain the original |
| No decision yet | Keep working. Pausing, closing the panel, changing sessions and restarting preserve the queue. Only the latest ten unresolved proposals across the project are retained |
| File, proposal or rules changed | Old buttons expire. Recheck the latest differences and confirm again, or discard the proposal |
| Missing target | Discard or recheck the update and save it with a new ID. A deletion proposal closes if the note is already gone |
| Review failed | Nothing new takes effect. Check the model and files, then retry. Provide the fact again if the original source is unavailable |

Offline, the plugin keeps your current note if a workspace rule may prevent the change. A verified proposal can be accepted as long as the rules and suggestion remain the same.

Filter saved notes by category and search their topics, descriptions and details. Expand a row for its path, source session, extraction and revision times and any confirmation time. Copy, edit or delete it directly. Owner edits clear proposals for that note. The editor shows UTF-8 byte counts. The plugin preserves annotated notes and withdraws proposals it cannot apply safely. The desktop host can open the directory. Other hosts offer a path to copy.

Up to **256 valid index entries** load in file order, each containing just a description and path. Headings, blank lines, comments, examples, broken links and repeated IDs do not consume extra slots. Adding or materially revising a fact moves it to the top. Reads and duplicates preserve order. A small known model window can reduce the estimated number of whole entries that fit. All saved notes remain searchable.

## Extraction usage

Expand **Extraction usage** for auxiliary calls, input, cache reads, hit rate and output in this session. The weighted rate includes calls reporting both input and cache data. Partial data is marked. Pausing applies to one session. Resuming starts with the next turn. Usage covers the latest 1,024 sessions with calls. Active requests are retained until completion. Clearing statistics leaves pause choices intact. Reloading the plugin clears in-memory statistics and undo history.

## Notices and undo

A short notice near the input lists topics after a successful save. Pending changes remain separate. Undo can restore the last eligible change and original position in the same host and session while the files still match. Snapshots are limited to 4 MiB per change, 16 MiB and 32 projects per host. Undo leaves resolved proposals closed.

## Memory directory

**One DSH workspace has one memory library.** Sessions grouped under the same workspace path in DSH share saved notes and pending decisions. Opening `/app`, `/app/web` and `/app/api` as separate workspaces gives you three libraries. Adding or removing `.git`, renaming a workspace or changing directory inside a command leaves the selection unchanged.

Command-line hosts without a workspace list use the explicit local session directory supplied by DSH. The plugin checks the real path and saved identity so equivalent spellings can reuse the same library. If ownership is unclear, the conversation continues without memory access. When the workspace changes, a new snapshot replaces the previous index. Earlier chat messages remain in the conversation.

```text
$DSH_HOME/projects/<slug>/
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

The first conflict creates the temporary tree. Clearing the last proposal removes its file and temporary index. The empty directories remain. Recovery state, backups and candidates stay outside agent access. Back up the entire project store before manual maintenance. [Migration](installation.md#update-and-migrate) happens automatically after verifying a ZIP of the originals. Only the owner may roll back or restart a rolled-back migration.

Experience uses `experience/`. Notes and pending changes from an earlier development build under `feedback/` appear under Experience. Reading or rebuilding the index preserves their paths. Editing or approving an update moves the formal note to `experience/` with the same ID. New notes and 0.7.0 imports use the new name directly.

### Topic details

One entry in `MEMORY.md` looks like `- [Customer A accepts batch one on Dec 25](project/example.md)`. Its file contains details and conditions. The header records a stable ID, description, category, topic, source session and extraction, revision and confirmation times. Dates are stored in UTC and displayed in local time. Unknown or unconfirmed values use `null`. Keep IDs unique and use the panel to approve proposals.

## Tool commands

```json
{"command":"save","type":"project","key":"acceptance","text":"Customer A will accept batch one on December 25, 2026.","detail":"Only the first batch is scheduled."}
```

| Command | Purpose |
| --- | --- |
| `save` | Propose one fact. Use a `key` of 1–48 letters, numbers, dots, underscores or hyphens starting with a letter or number. A single-line `text` allows 384 UTF-8 bytes and optional `detail` allows 4096. Supply `type` when possible, and `target_id` for an existing note |
| `view` | List formal directories, read the index or open a record. Only ID, type, description and body are returned for formal files. Continue long listings with `cursor` |
| `search` | Search the formal index and bodies. A category or file search includes the description even when the body contains more detail. Results include file, line number and matching text. Supports `path`, `regex` and `cursor`. Restart a search after changes |
| `delete` | Propose deletion by file or `target_id` for owner review. Handwritten drafts can be deleted directly |
| `create` | Create a standalone handwritten draft under `notes/*.md` |
| `str_replace` | Replace a unique match in a draft |
| `insert` | Insert text in a draft by zero-based line number |
| `rename` | Rename within the drafts folder without overwriting a file |

Drafts are readable by exact path and excluded from formal search and preloading. Drafts are limited to the smaller of 64 KiB and `maxSourceBytes`. Use portable names. The host rejects detected secrets and blocks draft edits during migration preview. Raw file commands cannot modify managed records, headers, indexes, proposals or backups. Regex searches run with a timeout.
