# Automatic extraction and semantic review

[Back to the overview](../README.en.md) · [中文](extraction.zh.md) · [Usage](memory.md#extraction-usage) · [Model selection](configuration.md#model-selection)

## When the model runs

An ordinary completed turn normally triggers one background request. The model looks for adopted designs, conventions, verified commands and recurring pitfalls useful in future sessions. One-off tasks, tentative plans and chatter usually do not qualify. Extraction skips subagents, cancellations, failures, truncated replies, working directory changes, detected credentials and requests to avoid remembering a turn.

A `memory` write suppresses extraction from that turn’s conversation. A successful `save`, file creation, insertion, replacement or move into the explicit index may trigger its own semantic review if there are notes to compare. The write finishes first. Review compares notes only. Using `save` to update just the details of an unchanged topic and summary does not trigger a review on its own. Viewing or searching files does not suppress normal extraction.

Disabling automatic extraction and review or pausing the session stops both kinds of requests. `save` can still combine canonical copies with identical keys and text. Other semantic conflicts wait for review to avoid deleting independent facts based on a shared label.

## Priority

**Applicable workspace conventions (such as `AGENTS.md`) > explicit notes > automatic notes**. The newer version wins within one source. The model compares meaning and scope. The plugin validates the relationships and references before choosing the winner. “This repository uses npm” conflicts with “This repository moved to pnpm.” A pnpm frontend and a uv backend can coexist under the same topic.

| New fact | Conflicting history | Result |
| --- | --- | --- |
| Automatic | Explicit note or applicable workspace rule | Discard the proposal and keep the rule |
| Automatic | Automatic | Save the new version and retire the replaced fact |
| Explicit | Automatic | Keep the explicit note and remove the conflicting automatic one |
| Explicit | Explicit | Keep the newest explicit fact and protect complex Markdown. A completed turn also gets a replacement notice below the reply |

Equivalent facts follow the same priority without a conflict notice. Scoped workspace rules can veto proposals without permanently removing existing project notes. Explicit recency tracks edit positions, including corrections inserted at the top. Ambiguous historical order preserves existing explicit facts. Retiring an automatic fact with no replacement requires a verbatim quote from the current user message. Age alone never expires a note.

## What gets sent

Extra model calls may incur charges. Each request uses the session ID and sends a separate payload without replaying the entire conversation. [Model selection](configuration.md#model-selection) determines the recipient.

- User text and the final visible answer are each limited to 4,096 UTF-8 bytes, keeping both ends of long passages. Review also compares workspace conventions loaded by DSH, recognized paragraphs and list items in the explicit index, and automatic summaries. Suspected credentials in active workspace rules suppress conversation extraction.
- Reviews of explicit edits compare notes only, including the previous wording of directly replaced entries. Metadata, comments, fenced code and suspected credentials are filtered. Generated detail links become a presence flag. Requests omit topic bodies, raw tool output, attachments, reasoning blocks and callable tools.
- `extractToolTrace` is off by default. When enabled, conversation extraction may include up to 2 KiB of verification summaries. These can contain test, build or lint commands, package names, relative paths, environment variable names, outcomes and recognized error codes. Unknown arguments, emails, connection strings, suspected credentials and background tasks are skipped. Silent commands need an explicit successful exit code. Variable values are excluded. Explicit edit reviews omit these summaries.

Filters and model judgments have limits. Disable background calls before sensitive work and inspect stored notes. Removing a file leaves existing DSH conversation history intact.

## Caching and limits

Requests put workspace rules, explicit notes, automatic notes and previous wording before optional tool summaries and conversation text. Automatic entries go from oldest to newest in the request so adding a note preserves the existing prefix and IDs where possible. Changes, deletions and eviction can renumber entries. IDs apply to one request only. Files, the panel and eviction still prioritize newer automatic entries. A longer prefix does not guarantee cache hits. See [extraction usage](memory.md#extraction-usage) for reported figures.

- Request JSON is limited to 384 KiB. When the host provides a context window, the plugin reserves space for the system prompt, message framing and output, then budgets conservatively at one UTF-8 byte per remaining token.
- Oversized inputs lose optional verification summaries and previous wording first. If necessary, the plugin can review existing notes alone when all of them fit and there is useful work to do. This mode cannot add notes or infer expiry from the turn. Otherwise review is skipped with a notice.
- Standard models receive up to 2,048 output tokens. Reasoning models receive up to 4,096, favor `none`, `minimal` or `low` and get twice the timeout.
- Each turn can propose up to three notes. The plugin validates references by the original IDs and filters invalid entries. Equivalent proposals share vetoes from existing facts and rules. Suspected credentials exclude the equivalent group. Detected instruction injection or an invalid reference rejects the entire response.
- The plugin rechecks file versions under the project lock. Compatible concurrent additions permit one fresh request within the original deadline. Old responses cannot restore removed or rewritten facts. Model calls run outside the lock. Timeouts, invalid responses and plugin unloads discard stale work. An immediate next turn may still see the old snapshot.

## Capacity and recovery

`AUTO_MEMORY.md` defaults to 64 KiB including the header, summary formatting and detail links. Summaries are limited to 384 UTF-8 bytes each. Details live separately. The file keeps new and reaffirmed entries first and retains whole entries as space permits. At 85% capacity the reminder suggests moving core constraints to the explicit index or topic files. Promotion stays manual. Automatic eviction never touches explicit notes.

The automatic file starts with `<!-- dsh-project-automemory:v1 -->` and uses `- **topic**: summary`. Back up oversized or damaged files before fixing the format, shortening the contents or raising the limit. The plugin preserves an unrecognized file. To stop accumulation and clear automatic memory, disable extraction first, then use `memory` with `delete` on `AUTO_MEMORY.md`. Existing files continue to load while extraction is disabled.
