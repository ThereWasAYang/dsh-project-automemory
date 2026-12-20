# Installation and updates

[Back to the overview](../README.en.md) · [中文](installation.zh.md) · [Configuration](configuration.md)

Use Node.js 24 or later and DSH `^0.3.0-rc.2`. Install the plugin in the profile you actually use. Version 0.7.0 was tested with DSH 0.3.0-rc.4.

## Install from npm

In **Plugins → Add plugin**, enter `dsh-project-automemory`. For the CLI, replace `<profile>` with your profile name.

```bash
dsh plugin --profile <profile> add dsh-project-automemory
```

You can also ask the assistant to call `plugin_manager` with `install_bundle` and the target `dsh-project-automemory`.

## Install from Git

Choose Git in the plugin installer and enter `https://github.com/ThereWasAYang/dsh-project-automemory.git`, or use the CLI.

```bash
dsh plugin --profile <profile> add https://github.com/ThereWasAYang/dsh-project-automemory.git
```

To pin a published release, append a tag such as `#v0.6.0` to the Git URL. This example pins the previous release. You can also pass the full Git URL to `plugin_manager` as the target.

## Install a local folder

The ES modules run directly. No build is required. Ask the assistant to run `plugin_manager` with the path to the plugin root containing `package.json` and `cordis.patch.yml`.

```text
install_bundle  target = /path/to/dsh-project-automemory
```

Reinstall the folder after editing the source. New conversations can use the plugin immediately. Existing conversations load project memory on the next turn. [Verify your first note](../README.en.md#verify-your-first-note) to check the source.

## Update and migrate

- **npm**. Open **Plugins → Installed → dsh-project-automemory** and use the update button when a release is available.
- **Git**. Update through the plugin index or use `plugin_manager` to remove and reinstall the Git target. Change the tag if you pinned a release.
- **From 0.6.0**. Existing Markdown and capacity overrides remain in place. Two empty model IDs follow each session. A complete pair appears in the picker. If only one ID was set, [choose both fields or turn off the dedicated model](configuration.md#model-selection) to resume auxiliary requests. Existing notes remain available.
