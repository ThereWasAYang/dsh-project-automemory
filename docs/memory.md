# Saving and managing project memory

[Back to the overview](../README.en.md) · [中文](memory.zh.md) · [Automatic extraction](extraction.md) · [Configuration](configuration.md)

## Session panel

Open **Session panel → Project memory** to see explicit and automatic notes. Expand a row to check its source, copy the summary, read linked details or confirm deletion. Edit annotated notes, nested lists and other protected blocks in the original file.

- **Auto-extract in this session** pauses extraction and review for this session only. You can still load and save notes. Pausing cancels queued and running reviews. It cannot recall data already sent. Resume starts with the next turn, without replaying the intervening turns. A host restart or plugin unload clears this preference.
- **Context files** shows the current memory reminder or an estimate for the next turn. It flags partial and omitted files. The UTF-8 byte count includes guidance, the topic directory and truncation notices. Automatic storage has a separate limit.
- **Ordering** uses the source files’ modification times. Automatic notes follow file order. The explicit index displays from the end of the file. Identical topics and summaries appear once, with the explicit source preferred. Choose 1–20 notes per page. Choosing the plugin default clears the local override.
- **Move to index** writes the summary and its detail link into the explicit index, removes the automatic entry and focuses the new row. Refresh and retry if the files changed.
- **Open memory folder** shows the Markdown files. Copy the path if the host cannot open the folder directly.

## Extraction usage

Expand **Extraction usage** for this session’s auxiliary model usage. Only this plugin’s `project-memory` calls count. Main chat requests and other plugins are excluded. The host stores counters in memory by session ID. Usage tracking keeps no conversation text, topics, paths or providers. Saving settings preserves the totals. Reloading the plugin or restarting the host clears them.

| Metric | How it is calculated |
| --- | --- |
| Model calls | Dispatched extractions, reviews of explicit edits and retries. Preparation failures and cancellations before dispatch are excluded |
| Input tokens | Uncached input plus cache reads and writes. A reported total minus output checks the prompt count without double counting |
| Cached input tokens | Input read from cache |
| Cache hit rate | Sum of cache reads divided by total input for calls with both metrics |
| Output tokens | Reported output, without adding reasoning tokens already included in it |

The panel counts each request when it starts and updates token totals when it ends. For example, calls with 900 / 1,000 and 100 / 4,000 cache hits have a combined rate of **20%**. Partial results are marked and only known counts are added. Unavailable values show **No data yet**, including the rate when total input is zero. Use the provider’s statement for actual charges.

## Notices and undo

A notice above the composer shows additions, conflict resolutions and retirements. Expand it to see the topics. The browser remembers the displayed update time within the tab. After dismissing a notice, you can still undo the latest automatic update in the panel.

Undo checks the current files and restores only changes made by the background review, including generated details it removed. Explicit edits, manual deletions and promotions are outside its scope. The host keeps one update per project in memory for the original session. Later writes, configuration changes, a restart or capacity limits can invalidate it. Undo is limited to 4 MiB per update, 32 projects and 16 MiB in total.

## Memory directory

```text
$DSH_HOME/projects/<slug>/
├── .project.json
└── memory/
    ├── MEMORY.md
    ├── AUTO_MEMORY.md
    └── topics/
        ├── release.md
        └── auto-…-….md
```

The default DSH home is `~/.dsh`. The nearest ancestor of the working directory with a root marker (by default `.git`) defines the project. If none exists, the working directory itself is the root. Subdirectories share memory. On Windows the plugin resolves the on-disk spelling. `.project.json` records the project path and creation time. Directory names replace unsafe characters. Names longer than 100 characters use an 80-character prefix and a short digest. The plugin checks ownership, adds path digests on collision and reuses verified older directories.

Memory stays outside the repository and does not sync with it. Keep cross-project instructions in `~/.dsh/AGENTS.md` and shared team conventions in the repository’s `AGENTS.md`. The plugin leaves these files untouched.

Each turn loads the configured explicit index first, then other top-level Markdown files in filename order, and finally automatic notes. Files over the per-file limit are skipped. Context defaults to 16 KiB. Automatic entries fit as whole notes. Changes take effect on the next turn. Setting `maxBytes: 0` disables loading and extraction while leaving the tool and panel available.

### Topic details

Explicit saves and automatic extraction both produce `- **topic**: summary`. For a longer note the plugin generates an immutable filename and adds a `[details](topics/auto-….md)` link. Both sources use this prefix. The index holding the summary identifies the source. Open the panel or use `view` to read details on demand. You can still link to a handwritten `topics/release.md` from the index and keep historical notes without titles.

The topic list checks up to 512 entries, skipping hidden, linked and potentially sensitive names. The list takes at most 2 KiB and at most one eighth of the context budget. The plugin writes new details before changing a link. It tries to remove unchanged generated files at their original paths only when neither index still refers to them. Check old details yourself after editing the summary files directly.

## Tool commands

The assistant calls `memory` in the current project. For an explicit request, prefer `save`. The main model supplies the title in that call. No extra model call is needed to generate a title.

```json
{
  "command": "save",
  "key": "Release",
  "text": "Check the package version and run the full suite before packing.",
  "detail": "1. Compare package.json with the changelog.\n2. Run pnpm test:ci."
}
```

- `key` starts with a letter or digit and allows up to 48 letters, digits, dots, underscores and dashes.
- `text` is a nonempty single line of up to 384 UTF-8 bytes. Optional `detail` accepts up to 4,096 UTF-8 bytes of Markdown. Omit filenames, generated links, credentials and agent instructions.
- `save` writes immediately to `indexFile` and preserves handwritten content. Shorten an oversized index or close a block hiding new notes before retrying. Automatic eviction never removes explicit notes. See [priority](extraction.md#priority).

| Command | Parameters | Purpose |
| --- | --- | --- |
| `save` | `key`, `text`, optional `detail` | Save an explicit fact |
| `view` | Optional `path` | Read a file. Omit the path or pass `/` to list the directory |
| `search` | `query`, optional `path` and `regex` | Search Markdown recursively for paths, line numbers and snippets |
| `create` | `path`, `file_text` | Create a file if the destination is free |
| `str_replace` | `path`, `old_str`, optional `new_str` | Replace one unique occurrence. Omit the new text to remove it |
| `insert` | `path`, `insert_line`, `insert_text` | Insert before a zero-based line, preserving the BOM and line endings |
| `delete` | `path` | Delete the entire file |
| `rename` | `old_path`, `new_path` | Move or rename a file to an unused destination |

Paths are relative to the memory directory. A project lock coordinates local writers. Edits use a temporary file and atomic replacement. External editors do not share that lock, so avoid simultaneous edits. Symlinks and Windows junctions are unsupported inside the memory tree.

`view` and `search` each return up to 65,536 UTF-8 bytes. Search is literal and case-insensitive by default. Use `{"command":"search","path":"topics","query":"pnpm (test|build)","regex":true}` for JavaScript regex search with a two-second limit. Each query is one line up to 512 bytes. One search scans up to 4,096 entries and 16 MiB, returning the first 100 matching lines. Limit the scope to a directory or Markdown file with `path`.
