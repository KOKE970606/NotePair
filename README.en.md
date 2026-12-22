[简体中文](README.md) · **English**　｜　**[Download for Windows](https://github.com/BearDouDou/NotePair/releases/latest/download/DouBear-Solo-win-x64.exe)** · [Install](#install-and-verify) · [Connect your AI](#connect-your-ai) · [Self-host](#self-host)

![NotePair · You jot it down. YouBear sorts it out.](docs/showcase/notepair/cover-en.webp)

**NotePair turns your Windows journal into a personal knowledge base.** Write sticky notes, add photos, or let your own AI read and write journal entries.

## Let your own AI read and write in your journal

If your AI agent can run local commands, it can use the [NotePair CLI](desktop/cli/guide.en.md). Ask it to jot down tasks, find past entries, or draw a flowchart from your discussion.

![An AI agent turns meeting notes into a handoff flowchart on a sketchboard](docs/showcase/notepair/ai-en.webp)

## Build a knowledge base from your journal

Star the notes you want to keep. Once you set up a model, AI summarizes them by topic. Follow any source back to the original entry.

![A topic summary and links to the original notes](docs/showcase/notepair/kb-en.webp)

## Jot things down on your desktop

Click YouBear, then drag the slip peeking out of the pocket onto your desktop to capture an idea or make a checklist. Click YouBear in the top right of the note to tuck it back into today’s journal.

![A sticky note from YouBear’s pocket and a desktop checklist](docs/showcase/notepair/desktop-en.webp)

## Arrange notes, sketches, and photos your way

Choose the **Journal** template on a sketchboard, edit the text, move things around, and add photos alongside it. Browse Photo Wall by date or tag to find the originals.

![The Journal template on a sketchboard with seaside prints](docs/showcase/notepair/layout-en.webp)

## Review your day and pick up unfinished tasks

Pick a past day on the calendar and open its daily digest. On the yellow **Still open** note, choose **⋯** then **Bring to today** to copy the entire checklist to a new note for today.

![A daily digest with notes and unfinished tasks](docs/showcase/notepair/daily-en.webp)

## Choose where your data lives and which model to use

Keep your journal on one PC with the standalone app, or connect several PCs to a host you run. You can write offline in the standalone app and choose a local or cloud model whenever you want AI summaries.

![Local notes or self-hosted sync, with a choice of model for optional AI summaries](docs/showcase/notepair/data-en.webp)

## Install and verify

[Standalone for Windows x64](https://github.com/BearDouDou/NotePair/releases/latest/download/DouBear-Solo-win-x64.exe) · [SHA-256 checksums](https://github.com/BearDouDou/NotePair/releases/latest/download/SHA256SUMS.txt) · [All downloads and release notes](https://github.com/BearDouDou/NotePair/releases/latest)

**This page and its images show the `main` branch.** The public v0.6.0 release includes the CLI under the earlier name 手账熊 / DouBear. Check the release notes for your download. Languages, templates, and commands may differ. File names, data folders, and commands retain the DouBear name for compatibility.

1. The public Windows installers are unsigned. In your download folder, open PowerShell and run `Get-FileHash .\DouBear-Solo-win-x64.exe -Algorithm SHA256`. Compare the result with the matching line in `SHA256SUMS.txt` from the same release. Stop if they differ.
2. Install the standalone app. It needs no account or separate Node.js installation. Double-click YouBear to open the Board. Use **Set up AI** at the top right to enter an endpoint, API key, and model name. Return to **My AI** to change or disable it.
3. Before upgrading, quit the app and back up the entire `%LOCALAPPDATA%\DouBearSolo` folder. Install the new standalone version in the same location. Keep backups private as they contain your journal and model settings.

The daily digest and knowledge base share a model. **If you choose a cloud model, NotePair sends the material being organized to that provider.** Desktop boxes work with real files, so check your selection before deleting anything.

## Connect your AI

[NotePair white paper and layout examples](desktop/cli/guide.en.md) · [Command reference](desktop/cli/reference.en.md)

Your journal and knowledge base can travel with you from one AI agent to another. Ask an agent to find an exact quote and date, write a new note, or pin a local reference image. The CLI works without setting up a model in NotePair.

Open a release that includes the CLI. Give a trusted agent `resources/app/cli/guide.en.md` from the installation folder, or `resources/app/cli/guide.md` on older releases. Start with a request like this.

> Use only the NotePair CLI to connect to the running app. Run status once to check the connection. Don’t read notes or write a test entry. If several editions are running, ask me which one to use first.

To check the connection yourself, open PowerShell in the standalone installation folder and run this read-only command. Look for `ok: true`. With the self-hosted client, keep the host running, sign in, and replace `.\resources\node.exe` with `node` from a local Node.js 24 installation.

```powershell
.\resources\node.exe .\resources\app\cli\doubear.cjs status
```

Once you confirm the target, run the following only if you want to **create a real sticky note** in today’s journal.

```powershell
.\resources\node.exe .\resources\app\cli\doubear.cjs jot 'Review the checklist tomorrow morning.'
```

Programs running under your Windows account with access to the app’s data folder can use the CLI. Anything your AI reads enters its conversation context. Give access only to trusted agents and have them use the CLI for both actions and verification.

### Optional local commands

For a source checkout, use Node.js 24 and npm with the global command directory on PATH. Check for conflicts with `Get-Command doubear,notepair -ErrorAction SilentlyContinue`. If both names are free, run `npm install -g --offline --ignore-scripts --install-links .\desktop\cli` from the repository root. Then use `doubear status` or `notepair status` anywhere. Reinstall this local copy after source updates. Remove it with `npm uninstall -g notepair-local-cli`.

## Self-host

1. Download the [host ZIP](https://github.com/BearDouDou/NotePair/releases/latest/download/DouBear-Host-win-x64.zip) and [self-hosted client](https://github.com/BearDouDou/NotePair/releases/latest/download/DouBear-Client-win-x64.exe). Verify both checksums. Extract the entire ZIP, run `Start.bat`, and leave the window open.
2. On the host PC, open the [admin page](http://127.0.0.1:16831/admin) and set an admin password. The administrator configures the model. Install the client, use the default address on the same PC, and register a separate journal account.
3. To connect other PCs, stop the host with Ctrl+C, run `Start-LAN.bat`, and enter the displayed address in each client. Admin access stays local to the host. HTTP is unencrypted and registration is open. Use a trusted LAN and keep the host off the public internet.

The host stores data in `%LOCALAPPDATA%\DouBearHost\journal` by default, separate from the standalone app. Before upgrading, make a backup in the admin page, stop the host, replace the host package, and update the matching client. [Host instructions in Chinese](scripts/public-host/使用说明.md)

## Feedback and contributions

[Report an issue or suggest a feature](https://github.com/BearDouDou/NotePair/issues) · [Build from source](docs/开发与打包.md) · [Contributing](CONTRIBUTING.md)

Include the version, steps to reproduce, and screenshots with fictional data. Keep keys, private entries, photos, and data folders out of public reports.

### Attribution

- **Code** uses [Apache-2.0](LICENSE). Private changes can stay private. When distributing source or binaries, include the license, retain applicable copyright and [attribution notices](NOTICE), and mark modified files.
- **Branding, characters, and original artwork** follow the [artwork terms](ARTWORK.md). Credit the source when sharing builds, screenshots, or demos with original art for noncommercial purposes. Modified builds must retain the terms, identify themselves as unofficial, and describe the changes. Commercial use of the artwork requires separate written permission.
- **Third-party materials** follow [their respective licenses](THIRD_PARTY_NOTICES.md). The code license does not automatically cover design files, reference images, or internal documents.
