# Extraction and semantic review

[Overview](../README.en.md) · [中文](extraction.zh.md) · [Session panel](memory.md#session-panel) · [Model selection](configuration.md#model-selection)

## When the model runs

**During the conversation**, the main model can call `memory save` on its own. With automatic extraction enabled, the plugin encourages it to leave ordinary statements for review after the reply. It can still save explicit requests and verified lessons immediately. Saves start with local validation and may call a reviewer to compare existing facts or workspace rules.

**Refining a new note in the same turn.** The assistant can read back each successful save immediately. The plugin groups successive saves into one addition only when it can verify the exact version of a note created in the same session, workspace and turn. Existing notes, manual edits and deletion requests keep their usual safeguards.

**How many extra API requests does a save make?** Semantic review counts as a separate request even when it uses the conversation model. Two checks on one new note count as two requests. Extraction statistics count these requests separately from the main conversation.

| Situation | Extra model requests by the plugin |
| --- | --- |
| Empty library with no workspace rules, or a local duplicate or exclusion | None |
| An explicit ID identifies the only saved note and there are no workspace rules | None |
| Other notes or rules require a semantic comparison | Usually one per save. Two separate saves may each trigger a check |
| The comparison exceeds a single request | One per batch. A concurrent change can trigger one more comparison pass |
| Automatic extraction and review is disabled or the session is paused | None. The plugin uses local checks and can skip uncertain saves |

**A failed check skips just that fact.** For example, a classmate relationship and a food preference are separate facts. The preference can still be saved if the relationship check fails. The assistant receives a short reason and a request to skip that fact. In the same turn, another attempt with the same target, normalized text and details does not repeat the failed check, even under a new key. Substantially reworded text can count as a new proposal.

During an explicit save, the main model already supplied the fact. The reviewer only checks for duplicates, conflicts and exclusions. If it generates notes again, the plugin rejects that result and keeps existing notes intact. **Retry review** applies to the most recent retained failure. It does not replay the whole turn. You can bring the fact up again in a new turn. The assistant does not need to inspect permissions or edit files.

**After a completed turn**, background extraction is on by default. A separate call uses the real user message and final response in the main conversation to propose up to three facts. It normally follows the session model. You can select a separate route. A one-shot headless host waits for submitted checks to finish or time out before exit.

The plugin distinguishes `memory` reads from writes to avoid duplicate extraction. Reads still allow extraction. After a save, supplementary extraction is limited to independent, unprocessed lines. It always omits the reply, including on retry. Deletions, forget requests, opt-outs and pausing suppress it. Supplements, comparison batches and retries can increase model use. Turning off automatic extraction or pausing a session stops auxiliary requests. The main model can still save with local checks, which have limited paraphrase detection.

## How experience is recorded

The main model judges attempts within one task. If two attempts at the same problem fail and the third succeeds, it should verify the result and call `memory save` with `type="experience"`. The same applies to later successes. **Keep the problem and its solution in one note.** The one-line description covers both so that the index alone offers a useful answer. Details may include conditions, steps, verification and relevant failed approaches.

| Field | Example |
| --- | --- |
| Topic `key` | Device-disconnects |
| Description `text` | When the device keeps disconnecting, wait for clock synchronization before the handshake to restore stable transfers. |
| Body `detail` | The handshake began before the clock synchronized. Packet size and retry interval changes were ineffective. Waiting for clock sync before the handshake worked for three consecutive cycles. |

Diagnostic steps, repeated checks and attempts on unrelated problems do not add up. Skip unresolved issues, uncertain counts and opt-outs. User corrections and explicitly confirmed approaches have no attempt threshold. A person's skill level belongs to Character.

This behavior depends on the main model's available context and instruction following. It needs no retry counter or separate extraction call. Background extraction handles corrections and user-confirmed approaches without guessing attempt counts from the final answer.

## Priority

Workspace instructions take precedence. Both in-turn saves and background extraction should use one short sentence per fact and omit unnecessary details. Repeats leave timestamps unchanged. A new independent fact can be saved immediately. A clear correction to an existing note with one verified target takes effect after backup. The owner can undo it before the next turn. Deletion requests still require approval. Different customers, modules or people can have different rules.

| Category | What belongs here | Example |
| --- | --- | --- |
| `Character` | People, relationships, skill levels and preferences | “My wife likes purple” belongs to the wife. Unknown project relevance is sufficient. Skip on relevance grounds only when explicitly unrelated |
| `experience` | Corrections, confirmed approaches and verified lessons from repeated attempts | “Leading with the risks worked well. Keep doing that in reviews” |
| `project` | Work, deadlines and rationale absent from the repository | “The old endpoint must stay until the customer completes certification” |
| `reference` | Stable pointers outside the project | Customer acceptance guide or external work board |

Exclude opt-outs, hypothetical examples, guesses, credentials and sensitive identity or medical data. Skip facts recoverable from the workspace, Git or applicable `AGENTS.md`, including directory structure, ordinary file paths and committed fixes. Keep extra rationale. The plugin uses the current exchange, host-provided rules and model judgment. Recognition of every paraphrase or private detail cannot be guaranteed.

## What gets sent

Background extraction measures the user’s messages and the final assistant reply separately. The [two limits are configurable](configuration.md#extraction-limits) and default to **4 KiB (4,096 UTF-8 bytes)** each, inclusive. Newlines joining visible text blocks and multiple user messages in one turn count toward this limit. Cutting out a qualification or negation could reverse the meaning, so long fields are never spliced together.

| Completed turn | What happens |
| --- | --- |
| User input exceeds its limit | Skip background extraction, including supplements. Show one notice even when the reply is also over the limit |
| User input fits and the final reply exceeds its limit | Omit the entire reply, including on retry. Extract only explicit facts from the user, without guessing missing context |
| Both fields fit | Normal extraction rules apply. There is no mandatory second step |

Length notices apply only when a limit affects extraction. There is no notice for an already handled single line, deletion or read-only migration preview. Supplementary extraction always omits replies, so a long reply triggers no notice there. A short notice appears beneath the automatic extraction switch in the right-hand Project memory panel until the next turn. No action is needed. The original conversation and earlier saves through `memory save` are unchanged. Existing protections for pauses, opt-outs, sensitive information and incomplete turns take priority.

- Explicit review uses the proposed fact. Both review and extraction can include applicable workspace instructions and saved topics, categories, descriptions and details. The session route is the default. A dedicated model may change the recipient.
- The plugin does not collect command arguments or tool results for background extraction. Commands or logs quoted in an included message can still appear as part of its text. The plugin does not scan the entire repository or upload Git history. Searches and proposal decisions run locally.
- The plugin excludes the temporary index, proposals, original migration archive and raw headers from model requests. The user's own messages can remain in DSH history. The plugin's controls govern its context and tools. Other local file access depends on host permissions.

## Caching and limits

Automatic loading covers up to 256 formal index entries. The old `maxBytes: 16384` default simply enables loading. Records past 256 remain searchable and participate in review. Stable history precedes the exchange. For large libraries the plugin extracts proposals first, ranks records by keywords and Chinese character pairs, and compares the full library in batches. Each request uses a token estimate and a separate 384 KiB data cap. Comparison stops when all proposals are excluded. A failed required batch prevents a partial verdict from being treated as a safe addition. Check the panel for errors and retry options. Diagnostics exclude note contents.

## Capacity and recovery

Only explicit targets or a unique, verified semantic conflict can authorize replacement. Titles alone cannot. The host keeps the current version when targets are ambiguous, proposals compete, a protected link is involved or a decision is already pending. Old results cannot overwrite a newer correction. Deletion requests and legacy proposals share ten pending slots. The recent list limit does not evict saved notes. Each file, including the shared index, has a fixed 64 KiB limit.

Model requests run outside the project lock. The host rechecks the project, files, proposals and applicable rules before publication. If a process stops after commit, the next access finishes the changes. Recovery stops on an unexpected third version. Keep a copy of the project store before investigating. **Rebuild index** uses saved files, backs up the prior index and preserves handwritten blocks. Invalid or oversized files remain on disk. Fix them and rebuild again. Saved notes remain readable if the temporary index is damaged. Inspect conflicting IDs or complex Markdown before editing. If workspace rules cannot be restored in a saved conversation, approve edits in an active session.
## AutoDream

When enabled, Dream checks saved notes in an already bound workspace. A run checks up to three groups in at most six sequential requests and lasts up to 180 seconds. Estimated input and reserved output share a 24,000-token budget. Automatic runs requiring a model share a limit of 12 runs per rolling 24 hours. Manual runs do not use that shared quota. Both count toward [usage](configuration.md#usage).

- Two identical notes in the same scope can be deduplicated locally. Other candidates are checked in small groups. A proposed retirement prompts an independent check with reordered materials. Both checks and the local evidence must agree. The model has no tools and can only select an existing note.
- Duplicate review requires matching text apart from a possible final period. Details must match or be absent from one note. Other candidates include explicit corrections identifying an old value and temporary instructions at least a day past a stated end date and time zone. Age or infrequent use alone cannot retire a note. Character and experience notes require exact duplication. Confirmed notes, pending decisions, undo targets and protected restorations stay intact.
- Rule and declaration checks require one verified local workspace root. Only an adopted, verifiable root `AGENTS.md` can provide a directly applicable mandatory rule. Current-state checks read only the package manager declared in `package.json`, a single version in `.python-version` or the `go` directive in `go.mod`. Two matching observations at least 12 hours apart are required. Changes to these files alone cannot trigger cleanup. Dream neither scans source trees nor runs commands.
- A request may contain summaries and details from one group, a relevant rule or a declaration. Chat history, pending proposals, backup packages and full manifests are excluded. Uncertain authorization, ambiguous evidence, invalid output or new work stops unsafe changes. Check possible mistakes in [Dream history](memory.md#dream-history).
