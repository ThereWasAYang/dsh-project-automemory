# Development and releases

[Back to the overview](../README.en.md) · [中文](development.zh.md) · [Local installation](installation.md#install-a-local-folder)

## Development and testing

The plugin runs ES modules directly. `index.js` registers the host services and `lib/client.js` registers the browser entry. Use Node.js 24 or later. The default tests supply host adapters and require no account, credentials or online model.

```bash
npm test
npm run check:pack
```

`check:pack` checks the npm file list against modules reachable from both entry points, the search worker, locales and public guides. The compatibility fixtures in `fixtures/v07/` and `fixtures/v08/` stay outside the package.

CI checks tests and package contents on Windows and Ubuntu. Filesystem tests use temporary directories, symlinks and concurrent writes. In an isolated copy with the matching DSH peer modules available, set `DSH_TEST_REAL_PEERS=1` and run `node --test test/plugin.test.mjs` to verify the real interfaces. If the copy includes the full DSH Desktop dependencies and `ws`, run `node --test test/client.test.mjs` in the same environment to exercise reconnection, hot reload and request draining through a temporary loopback gateway.

`lib/workspace.js` verifies unique membership through `sessionIds` in `workspaceRegistry.list()` and, where available, `resolveBySession`. Desktop (`desktop`) and Web (`web`) share a Web client but have distinct host profile names. Both use the full workspace `id` and defer memory access and unbound library upgrades until the registry is ready. DSH 0.3 exposes the main directory in `path`. DSH 0.4 selects it through `defaultEnvironmentId` and `environments`. CLI hosts without a registry use a verified local session path. Preloading waits at most 1.5 seconds. A late result must never start extraction or replace a subsequent snapshot.

`lib/identity.js` validates identity files and portable directory names. `lib/workspace-store.js` locates an ID’s library and binds a unique legacy match in place. Acquire the `projects` lock before the individual project lock and recheck ownership before atomic publication. Status reads and in-lock checks never allocate. Run `node --test test/workspace.test.mjs test/workspace-store.test.mjs test/plugin.test.mjs` for isolation with identical titles and folders, main-directory changes, legacy ownership, mid-turn session moves, ZIP rollback and concurrent allocation.

Use a separate temporary `DSH_HOME` and synthetic projects. Check file sizes at 65,536 and 65,537 bytes, the 256/257 preload boundary, large-library comparisons, independent undo, default acceptance, cross-session isolation, old proposals and crash recovery. Verify paging, settings, read-only profiles and non-blocking notices on narrow and wide screens. Measure real model recognition separately from deterministic host tests.

Verify quiet completion, bounded retries, retirement of old multi-choice cards and both ZIPs after interrupted rollback. Run `node --test test/upgrade.test.mjs` for isolated ZIP recovery, concurrency, disk failure and process interruption tests. The interoperability test uses `ditto` on macOS, PowerShell `Expand-Archive` on Windows and Python 3 `zipfile` on Linux. The plugin uses only Node built-ins to write and verify ZIPs.

For the optional storage boundary test, use a temporary volume with at least 3 GiB free. Run `DSH_TEST_LARGE_UPGRADE=1 node --test --test-name-pattern="full legacy byte budget" test/upgrade.test.mjs`. It creates 16,382 source entries totaling 512 MiB, upgrades, rolls back and migrates again, then checks all three ZIPs. Ordinary test runs omit this large fixture.

### Memory notifications and DSH updates

`lib/notifications.js` registers `projectMemoryNotifications/follow` in the parent plugin scope on Desktop and Web. Components in each visible window share a DSH Remote Stream over the existing `/api/remote.mux` connection. Only the owner can subscribe. Frames contain a random instance ID and separate memory and AutoDream revisions. Notify readers when a new write becomes visible. Reads alone should never trigger more notifications.

The client gets status through the existing short `recent?manage=1&updates=1` and `dream-status` requests. It reconciles on reconnect, visibility and focus. DSH reconnects the underlying socket. If a plugin reload ends a subscription, the client makes a bounded number of attempts to reopen it. Focus, actions and manual refresh still work without a stream. Direct file edits by another process may generate no Host event.

Run `node --test test/client.test.mjs test/plugin.test.mjs` to check subscriptions and reads. In an isolated Desktop profile, leave two windows idle for at least 11 seconds and verify that no periodic status requests occur. Disconnect one window, change synthetic memory in the other and check the restored state and deduplication on reconnect. Hot reload the plugin and check that each window has a single subscription. With subscriptions active, exercise the Desktop updater’s `inspect`, `lock` and `unlock` actions. New requests should be rejected while locked and succeed after unlocking.

### AutoDream and usage

Use an isolated temporary workspace. The records in `fixtures/v09/` are synthetic. These checks require no model, credentials or personal memory.

```bash
node --test test/dream*.test.mjs test/usage.test.mjs test/client.test.mjs
node scripts/evaluate-dream.mjs
DSH_TEST_DREAM_PRESSURE=1 node --test --test-name-pattern="foreground acceptance latency" test/plugin.test.mjs
```

Verify DSH Desktop with an isolated `DSH_HOME` and a test model. Complete a task that saves a note and check the next automatic run in the cleanup history. In **Usage**, switch between all workspaces, one with requests and one without. Check that the totals follow the selection. Leave the workspace idle for ten minutes and verify the automatic run in history. Turn cleanup off and check that the workspace picker still works.

The scheduler tests use a controlled clock for the ten-minute idle period, twelve-hour interval, changed memory and manual exemptions. Storage tests exercise interleaved restores and ordinary undo, pending decisions and the commit boundary. The latency diagnostic reports p50, p95 and worst-case input and next-step latency. It holds each simulated blocker until the foreground returns. Also set `DSH_TEST_DREAM_HOLD=1` to keep the first blocker of each kind pending for a further 60 seconds. This adds about five minutes.

`evaluate-dream.mjs` simulates a model that always agrees to archive. It tests local guards for five relations. Before release, measure real model behavior on positive and negative cases in both languages and an independent blind set. Report mistaken archives, missed cases, scope errors, lost qualifiers, calls and tokens. Keep user libraries out of those tests.

### Evaluate recognition separately

Run `node scripts/evaluate-memory.mjs tmp/semantic` to generate 33 Chinese examples, 3,000 synthetic records in memory and a separate answer key. The script runs offline. Submit only `cases.txt` and `long.txt` as independent tool-free requests. Save each result as JSON containing a `response` string in `cases.json` and `long.json`. Use `node scripts/evaluate-memory.mjs tmp/semantic --score` to check the inputs and score decisions and conflicts. Synthetic batch results do not predict accuracy for a particular project.

## Documentation and publishing

Keep the Chinese and English README files at the repository root. Put public guides in `docs/` and use GitHub file links from the overview so npm readers can navigate them. Keep reviews, design drafts and test evidence in `loc_docs/`, outside the npm package.

1. Bump `version` in `package.json`, check the [English](CHANGELOG.md) and [Chinese](CHANGELOG.zh.md) changelogs and add the release date when publishing.
2. Run the test and packaging commands above. Check links, the browser entry, configuration and the archive manifest.
3. Once approved, commit the release files, tag the corresponding `vX.Y.Z` version and verify the target branch before pushing the commit and tag.
4. Verify the npm account, registry and version. Publish with `npm publish` and check installation.
5. Use the same tag on GitHub Releases and include the changes and upgrade notes.
