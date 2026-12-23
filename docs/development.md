# Development and releases

[Back to the overview](../README.en.md) · [中文](development.zh.md) · [Local installation](installation.md#install-a-local-folder)

## Development and testing

The plugin runs ES modules directly. `index.js` registers the host services and `lib/client.js` registers the browser entry. Use Node.js 24 or later. The default tests supply host adapters and require no account, credentials or online model.

```bash
npm test
npm run check:pack
```

`check:pack` checks the npm file list against modules reachable from both entry points, the search worker, locales and public guides. The compatibility fixtures in `fixtures/v07/` stay outside the package.

CI checks tests and package contents on Windows, macOS and Ubuntu. Filesystem tests use temporary directories, symlinks and concurrent writes. In an isolated copy with the matching DSH peer modules available, set `DSH_TEST_REAL_PEERS=1` and run `node --test test/plugin.test.mjs` to verify the real interfaces.

`lib/workspace.js` resolves workspace identity. Web looks up the session in `workspaceRegistry.list()` by `sessionIds` and uses its group's `path`. Command-line hosts without a workspace list use their explicit local session path. Test a parent and two child workspaces in one repository. Cover different execution and group paths, multiple sessions, inactive panels, switches during initial extraction and independent rollbacks. Preloading waits at most 1.5 seconds. A late result must never start extraction or replace a subsequent snapshot.

Use a separate temporary `DSH_HOME` and synthetic projects for migration, rollback and crash recovery. Check the 256/257 boundary, 3,000 Chinese entries, ten shared review slots, stale controls, narrow layouts, collapsed panels, pause, offline behavior, upgrades, statistics, configuration and undo. Measure model recognition separately from deterministic host tests.

Verify quiet completion, bounded retries, retirement of old multi-choice cards and both ZIPs after interrupted rollback. Run `node --test test/upgrade.test.mjs` for isolated ZIP recovery, concurrency, disk failure and process interruption tests. The interoperability test uses `ditto` on macOS, PowerShell `Expand-Archive` on Windows and Python 3 `zipfile` on Linux. The plugin uses only Node built-ins to write and verify ZIPs.

For the optional storage boundary test, use a temporary volume with at least 3 GiB free. Run `DSH_TEST_LARGE_UPGRADE=1 node --test --test-name-pattern="full legacy byte budget" test/upgrade.test.mjs`. It creates 16,382 source entries totaling 512 MiB, upgrades, rolls back and migrates again, then checks all three ZIPs. Ordinary test runs omit this large fixture.

### Evaluate recognition separately

Run `node scripts/evaluate-memory.mjs tmp/semantic` to generate 30 Chinese examples, a 3,000-entry index and a separate answer key. The script runs offline. Submit only `cases.txt` and `long.txt` as independent tool-free requests. Save each result as JSON containing a `response` string in `cases.json` and `long.json`. Use `node scripts/evaluate-memory.mjs tmp/semantic --score` to check the inputs and score decisions and conflicts. Synthetic batch results do not predict accuracy for a particular project.

## Documentation and publishing

Keep the Chinese and English README files at the repository root. Put public guides in `docs/` and use GitHub file links from the overview so npm readers can navigate them. Keep reviews, design drafts and test evidence in `loc_docs/`, outside the npm package.

1. Bump `version` in `package.json`, check the [English](CHANGELOG.md) and [Chinese](CHANGELOG.zh.md) changelogs and add the release date when publishing.
2. Run the test and packaging commands above. Check links, the browser entry, configuration and the archive manifest.
3. Once approved, commit the release files, tag the corresponding `vX.Y.Z` version and verify the target branch before pushing the commit and tag.
4. Verify the npm account, registry and version. Publish with `npm publish` and check installation.
5. Use the same tag on GitHub Releases and include the changes and upgrade notes.
