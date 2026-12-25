# Installation and updates

[Back to the overview](../README.en.md) · [中文](installation.zh.md) · [Configuration](configuration.md)

**0.9.1** requires Node.js 24 or later and supports DSH `^0.3.0-rc.2 || ^0.4.0-alpha.1`, including multi-directory workspaces in 0.4. Install it in the profile you actually use.

> **0.8.0 has been withdrawn.** If you installed 0.8.0 from npm, check for updates in the DSH plugin manager and upgrade directly to [0.9.1](CHANGELOG.md#091--2026-12-25). Keep your library and migration backups. Avoid writing to a migrated library with 0.7.0.

## Install from npm

In **Plugins → Add plugin**, select npm, enter `dsh-project-automemory` and check that the version is 0.9.1 or later. For the CLI, replace `<profile>` with your profile name.

```bash
dsh plugin --profile <profile> add dsh-project-automemory
```

You can also ask the assistant to call `plugin_manager` with `install_bundle` and the target `dsh-project-automemory`.

## Install from Git

Choose Git in the plugin installer and enter `https://github.com/ThereWasAYang/dsh-project-automemory.git#v0.9.1`, or use the CLI to install the same tag.

```bash
dsh plugin --profile <profile> add "https://github.com/ThereWasAYang/dsh-project-automemory.git#v0.9.1"
```

You can also pass the full Git URL to `plugin_manager` as the target. To see available npm releases in DSH, [install from npm](installation.md#install-from-npm).

## Install a local folder

The ES modules run directly. No build is required. Ask the assistant to run `plugin_manager` with the path to the plugin root containing `package.json` and `cordis.patch.yml`.

```text
install_bundle  target = /path/to/dsh-project-automemory
```

Reinstall the folder after editing the source. New conversations can use the plugin immediately. Existing conversations load project memory on the next turn. [Verify your first note](../README.en.md#verify-your-first-note) to check the source.

## Update and migrate

**Check idle cleanup settings.** [AutoDream](configuration.md#autodream) is on by default in desktop and Web profiles. It may send saved notes from different sessions in the same workspace and applicable rules or declarations to the cleanup model. This can use extra tokens. To keep extraction on and stop cleanup, turn off **Organize memory when idle** under **Configuration → AutoDream** and save. An existing `autoDream: false` is preserved.

**Before upgrading to 0.9.1**, back up any existing memory files larger than 64 KiB. This applies to each topic and the shared `MEMORY.md` index. An oversized index pauses normal reads and writes. The plugin leaves the original intact. Shorten it only after making a copy, and keep each complete Markdown link together. Migration also pauses if the new index would exceed 64 KiB. An owner-requested rollback restores verified originals byte for byte. Shorten any oversized originals before migrating again.

**To update the plugin**, finish any active turns and close other DSH processes using the old plugin. Update all profiles that write to the same library. Quit DSH completely, including the system tray app if present, then restart and check the loaded version in the plugin manager.

DSH cannot list npm updates for a local folder or `.tgz` installation. If the update check reports an unsupported source, install the npm package by name in the same profile and keep your existing `DSH_HOME`.

For eligible npm installations, opening Project memory can query the host plugin manager for a compatible stable update. Successful results are cached per profile in this browser for up to 24 hours. Only the highest newer compatible stable version is offered. Skipping it or opening the native manager dismisses that version. Closing the panel keeps the reminder. Reconnecting allows another check. Git pins and local folders are excluded. The plugin never installs updates. Offline or unsupported hosts retain memory features.

### Keep an existing workspace library

Keep the same `DSH_HOME` and DSH workspace registry. Upgrade the plugin or DSH first, in either order. When the registry becomes available, the plugin matches the stored project path to a workspace’s main directory. It checks again on first access. A unique match in both directions lets it record the workspace ID in the original `.project.json`, preserving the previous path record. Registering ownership leaves notes, pending items and existing backups in place. It runs locally without a model request or confirmation.

When several workspaces share the old main directory, multiple libraries claim a path, or the main directory changed before the first match, the plugin preserves the originals and skips uncertain assignments. It never merges stores or infers ownership from a secondary directory. After assignment, you can change any directory in that workspace.

### From 0.7.0

**After upgrading, keep chatting.** Keep the same `DSH_HOME` and `indexFile`. Stop older processes that could still write to the project and start DSH with the new plugin. Backup and migration run locally with no model requests. A normal upgrade shows no notification, adds no review tasks and requires no input.

**If multiple directories shared a library**, its saved `.project.json` path determines where it is upgraded in place. For example, if sessions in `/app/web` and `/app/api` wrote into the shared `/app` library, open `/app` as a DSH workspace to find those notes. Each child workspace keeps its existing library or starts empty. The plugin never guesses how to split or copy the shared notes.

- The plugin prioritizes current workspaces, then checks other verified project stores under the same home one at a time. Newly available stores are also checked on first use. Local migration runs even when preloading or extraction is off and leaves these settings unchanged. Installation scripts never read memories. A one-shot CLI session waits for the current project and any accessed projects on exit. Unfinished background work on other stores resumes on the next start.
- For each project, the host archives `memory/` and reopens the ZIP to verify paths, sizes, CRC-32 and SHA-256. It checks the source again before switching. **Backup failure leaves the old index untouched.** A safe preview can remain available in read-only mode.
- Saved notes and managed `AUTO_MEMORY.md` entries move into four categories under `MEMORY.md`. Duplicates merge. A single reliable explicit fact takes precedence over a conflicting managed value in the same scope when the latter has no extra conditions. For example, an explicit acceptance date of the 25th wins over an automatically recorded 29th. A later change in conversation can trigger the [usual two choices](memory.md#session-panel).
- Unclear subjects, unresolved conflicts, oversized notes and missing links stay in the backup, outside model context and the review queue. Handwritten material, old topics and custom indexes may also remain on disk. For optional tracing, open **Project memory → Backup and recovery → View migration report**. The read-only report lists source files, line numbers, dispositions and existing destinations.

**If migration pauses**, expand **Memory temporarily read-only** at the bottom of Project memory. For temporary failures such as lock contention or a full disk, the next real project use can retry after successive waits of 30 seconds, 2 minutes and 10 minutes. Panel refreshes never trigger retries. The plugin stops after three retries. For ownership, permission, layout or integrity issues, preserve your files and address the cause before choosing **Retry migration** or restarting. Retry any explicitly unsaved work once writing is available.

**Large projects**　The ZIP uses standard STORE entries without compression. Automatic migration allows up to 512 MiB of source bytes, 16,384 files and folders, 16 MiB of parsed indexes and topics, and 10,000 source items per project. ZIP paths can contain up to 230 UTF-16 code units. The separate pre-rollback snapshot allows 576 MiB and 32,768 entries to accommodate generated notes, indexes and state. On re-migration, only the four category directories themselves are exempt from the original count. Their contents still count. Exceeding a limit pauses migration and preserves originals. Stop older writers and make a copy before moving large attachments or shortening paths. Host logs may be hidden in CLI sessions. The `headless --json` conversation stream excludes migration reports.

#### Retrieve the original files

Choose **Project memory → Backup and recovery → Open backup folder**. If a file manager is unavailable, copy the folder path on the DSH host. You can also open this location directly. Long project identifiers are shortened with a digest suffix.

```text
$DSH_HOME/backups/dsh-project-automemory/<project-id>/memory-v0.7.0-<UTC-time>-<id>.zip
```

Extract into a **new, empty folder**. On Windows a short destination such as `C:\mem` helps. See `README.txt` for recovery and `manifest.json` for the index name, paths and checksums. `memory/` includes original indexes, shared details, drafts, unindexed files and attachments. Empty folders are rebuilt as needed. Plugin locks, staging files, `.DS_Store`, `Thumbs.db` and `desktop.ini` are omitted. On macOS the plugin also ignores paired `._` metadata when it recognizes the AppleDouble header and layout. Ordinary hidden files and unpaired originals are retained. ZIPs are unencrypted and retained. Use a private home directory and check inherited Windows permissions on custom paths. Copy a backup to another disk for protection against disk failure.

**To restore the whole library**, choose **Roll back** in **Backup and recovery**. The confirmation offers **Roll back** and **Cancel** with focus on Cancel. The plugin creates a separate `memory-v0.8.0-rollback-<UTC-time>-<id>.zip` in the same folder for your current notes, drafts, attachments, proposals and state. Both generations must pass verification before restoration. Drafts and attachments stay in place. Keep `.memory-state/migration/` and the independent ZIPs. The installed plugin version stays the same. Memory remains read-only across restarts until you choose **Back up and migrate again**. Previous ZIPs are retained.

**Interrupted recovery**　If the internal migration history is damaged, saved notes and everyday decisions remain available. Use the independent ZIP to inspect the originals. Automatic rollback requires intact history. On volumes without hard links, the plugin creates new files exclusively. A power failure or forced process exit during a write may leave a partial file that cannot be matched to the journal. Recovery stops to protect later edits. Keep separate copies of the active folder and ZIP, then inspect the originals in an empty directory.

**Usage changes**　A positive `maxBytes` preloads up to 256 entries regardless of the old byte count. Review can include saved details. Long histories can require multiple batches. Separate facts in a turn that used save can still be extracted. See [what gets sent](extraction.md#what-gets-sent).
