# Development and releases

[Back to the overview](../README.en.md) · [中文](development.zh.md) · [Local installation](installation.md#install-a-local-folder)

## Development and testing

The plugin runs ES modules directly. `index.js` registers the host services and `lib/client.js` registers the browser entry. Use Node.js 24 or later. The default tests supply host adapters and require no account, credentials or online model.

```bash
npm test
npm pack --dry-run
```

CI checks tests and package contents on Windows and Ubuntu. Filesystem tests use temporary directories, symlinks and concurrent writes. In an isolated copy with the matching DSH peer modules available, set `DSH_TEST_REAL_PEERS=1` and run `node --test test/plugin.test.mjs` to verify the real interfaces.

Check two sessions using different models, matching model IDs across providers, catalog failure and recovery, missing usage, explicit saves while paused, linked details and undo. For a cache experiment, vary the conversation and compare the actual request prefixes in UTF-8 bytes while keeping history fixed. Measure hit rate separately with host-reported token data.

## Documentation and publishing

Keep the Chinese and English README files at the repository root. Put public guides in `docs/` and use GitHub file links from the overview so npm readers can navigate them. Keep reviews, design drafts and test evidence in `loc_docs/`, outside the npm package.

1. Bump `version` in `package.json`, check the [English](CHANGELOG.md) and [Chinese](CHANGELOG.zh.md) changelogs and add the release date when publishing.
2. Run the test and packaging commands above. Check links, the browser entry, configuration and the archive manifest.
3. Once approved, commit the release files, tag the corresponding `vX.Y.Z` version and verify the target branch before pushing the commit and tag.
4. Verify the npm account, registry and version. Publish with `npm publish` and check installation.
5. Use the same tag on GitHub Releases and include the changes and upgrade notes.
