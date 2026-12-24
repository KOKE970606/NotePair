<a name="top"></a>

[简体中文](README.md) · **English**　｜　[How to connect your AI](#agent) · [Downloads](#start) · [Updates](#updates) · [Contribute](#develop)

<img src="docs/showcase/notepair/banner-en.webp" width="100%" alt="NotePair · YouBear. Just chat. Your journal takes shape.">

<h2 align="center">Switch AI assistants and pick up where you left off yesterday.</h2>

<picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/showcase/notepair/still-en.webp"><img src="docs/showcase/notepair/travel-en.gif" width="100%" alt="Codex puts the itinerary and lighthouse illustration into NotePair and pins a packing list to the desktop."></picture>

<p align="center"><strong>AI changes. Tools change. What you’ve built stays yours.</strong></p>

<p align="center"><strong><a href="https://github.com/BearDouDou/NotePair/releases/download/v0.7.2/NotePair-0.7.2-Setup.exe">Free standalone download</a></strong> · <a href="https://cnb.cool/BearDouDou/NotePair/-/releases/download/v0.7.2/NotePair-0.7.2-Setup.exe">China mirror</a> · <a href="#host">Self-hosted edition</a> · <a href="#agent">Connect your AI</a></p>

<p align="center"><sub>0.7.2 · Windows x64 · Open source · Local storage · Works offline</sub></p>

**NotePair is a journal your own AI can read and write in.**

Talk about a trip and your AI sketches out an itinerary and pins a packing list to your desktop.<br>
Talk about work and it organizes your tasks and draws a flowchart.<br>
Switch to another AI and it can look back through your notes and pick up where you left off.

<sub>These simulations use sample data. Your agent needs to be able to run local commands. See the <a href="https://github.com/BearDouDou/NotePair/releases/latest">release notes</a> for available features.</sub>

<a name="sea"></a>

## Before the trip, a plan. Afterward, a story.

> I found mint-green sea glass. Draw a page and pin the photos beside it.

<picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/showcase/notepair/sea-en.webp"><img src="docs/showcase/notepair/sea-en.gif" width="100%" alt="Codex draws the lighthouse at sunset, then pins two separate photos beside the sketchboard on the Board."></picture>

The drawing stays on the sketchboard. The lighthouse and sailboat are separate prints on the Board. Move either one whenever you like.

<a name="wall"></a>

## Let your AI tag your photos

> Suggest tags for these four photos. Show me before you change anything.

<picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/showcase/notepair/wall-en.webp"><img src="docs/showcase/notepair/wall-en.gif" width="100%" alt="Your AI suggests Seaside and YouBear for four photos. After approval, it adds the tags. Selecting Seaside brings back the lighthouse and sailboat."></picture>

Your AI suggests Seaside for the lighthouse and sailboat, and YouBear for the two bear pictures. It waits for your approval before tagging them and keeps your captions. Tap Seaside to see the sailboat again.

<a name="pocket"></a>

## Pull a sticky note from YouBear’s pocket

Click YouBear and drag out the slip of paper. Check things off on your desktop. Fold a note into a translucent strip and hover to read it. Click the little bear in the corner to tuck the note into today’s journal.

<picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/showcase/notepair/pocket-en.webp"><img src="docs/showcase/notepair/pocket-en.gif" width="100%" alt="The blue note folds into a translucent strip, turns opaque on hover and reopens. On the right, a yellow checklist comes out of YouBear’s pocket and the first item is checked off."></picture>

<a name="tomorrow"></a>

## Carry a task into tomorrow

> Make a separate note to send the final poster to the printer. Carry it forward every day.

<img src="docs/showcase/notepair/carry-en.webp" width="100%" alt="An April 18 sticky note about the printer carries over to April 19.">

You can also choose ⋯ → Carry over tomorrow. The whole note carries forward each day. To stop, choose Stop carrying over on today’s copy.

<a name="kb"></a>

## A new chat can pick up an old idea

> Can you find that story in my journal about waiting for the last bus?

<picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/showcase/notepair/kb-en.webp"><img src="docs/showcase/notepair/kb-en.gif" width="100%" alt="An agent finds Last Bus Stop in the knowledge base and turns the December 18 entry into a New Year poster."></picture>

“Which bus are you waiting for?” “I’m waiting for you.” Two lines from December 18 turn into a New Year poster three days later. Star what you want to keep. With a model set up, NotePair groups those entries by topic so another agent can trace an idea back to your words.

<a name="agent"></a>

## How to connect your AI

Open NotePair. Give your trusted AI agent the file `resources/app/cli/guide.en.md` from your installation folder. Older builds may only include guide.md. Paste the prompt below. Your agent can use the CLI without a model configured in NotePair.

```text
Read the NotePair guide. Use only the NotePair CLI to connect to the running app.
Run status first. Don’t read or write any entries. If several copies are running, ask me which one to use.
```

When you see `ok: true`, try “Save the trip we just planned in today’s journal.” This will create a real entry.

[Agent guide](desktop/cli/guide.en.md) · [CLI reference](desktop/cli/reference.en.md) · [User guide](#handbook)

<details>
<summary>Install a Skill (planned)</summary>

A Skill for connecting to NotePair and using common commands is planned. For now, use the prompt and agent guide above.

</details>

<sub>Programs with access to the data folder under your Windows account can use the CLI. Only allow trusted agents. What they read enters their chat context.</sub>

<details>
<summary>Check the connection, create a note or set up CLI shortcuts in PowerShell</summary>

Open PowerShell in the installation folder of the standalone app or self-hosted client. If you self-host, start the host and sign in first. Run this read-only command and look for `ok: true`. If `resources\node.exe` is missing, replace `.\resources\node.exe` with `node` from a local Node.js 24 installation.

```powershell
.\resources\node.exe .\resources\app\cli\doubear.cjs status
```

Once you confirm the target, run the following only if you want to **create a real sticky note** in today’s journal.

```powershell
.\resources\node.exe .\resources\app\cli\doubear.cjs jot 'Review the checklist tomorrow morning.'
```

### Optional local commands

For a source checkout, use Node.js 24 and npm with the global command directory on PATH. Check for conflicts with `Get-Command doubear,notepair -ErrorAction SilentlyContinue`. If both names are free, run `npm install -g --offline --ignore-scripts --install-links .\desktop\cli` from the repository root. Then use `doubear status` or `notepair status` anywhere. Reinstall this local copy after source updates. Remove it with `npm uninstall -g notepair-local-cli`.

</details>

<details>
<summary>Set up daily digests and the knowledge base</summary>

In the standalone app, select Set up AI on the Board. Enter the endpoint, API key and model name. The daily digest and knowledge base share this model. Change it or turn it off in My AI.

</details>

<a name="handbook"></a>

## Follow along in NotePair

Double-click YouBear to open the Board and choose **User guide** at the top right. Under **With AI**, choose **Revisit an idea** to follow the bus stop story. To try it yourself, switch to **By hand** and click any step on the right to replay that action.

<a name="start"></a>

## Your journal lives on your own devices

**Your journal, photos and knowledge base stay on your PC with the standalone app, or on your own host if you self-host.**

The standalone app works offline without an account. You can use a local model to organize your journal. If you choose a cloud model, its provider receives the material being organized. When you give an AI agent access, what it reads enters the chat context.

<img src="docs/showcase/notepair/data-en.webp" width="100%" alt="Local notes or self-hosted sync, with a model of your choice.">

| Choose | Official standalone | Official self-hosted |
| --- | --- | --- |
| Best for | One PC, ready to use | One journal across PCs |
| Storage | This PC | Your host |
| GitHub · 0.7.2 | [Standalone installer](https://github.com/BearDouDou/NotePair/releases/download/v0.7.2/NotePair-0.7.2-Setup.exe) | [Host ZIP](https://github.com/BearDouDou/NotePair/releases/download/v0.7.2/NotePair-0.7.2-Host.zip) and [client](https://github.com/BearDouDou/NotePair/releases/download/v0.7.2/NotePair-0.7.2-Client.exe) |
| CNB · China mirror | [Standalone installer](https://cnb.cool/BearDouDou/NotePair/-/releases/download/v0.7.2/NotePair-0.7.2-Setup.exe) | [Host ZIP](https://cnb.cool/BearDouDou/NotePair/-/releases/download/v0.7.2/NotePair-0.7.2-Host.zip) and [client](https://cnb.cool/BearDouDou/NotePair/-/releases/download/v0.7.2/NotePair-0.7.2-Client.exe) |
| Updates | Click the parcel or let the app update when idle | An admin approves each host update. Clients follow automatically. |

[Release notes](https://github.com/BearDouDou/NotePair/releases/latest) · SHA-256 checksums for 0.7.2 ([GitHub](https://github.com/BearDouDou/NotePair/releases/download/v0.7.2/SHA256SUMS.txt) · [CNB](https://cnb.cool/BearDouDou/NotePair/-/releases/download/v0.7.2/SHA256SUMS.txt)) · [Upgrading](#updates)

**On one PC, you only need the standalone installer.** Verify the checksum, then double-click the installer. Node.js is included. Open NotePair and double-click YouBear on your desktop to write your first note.

<details>
<summary>How do I verify a download?</summary>

The Windows installers have no publisher signature. Open PowerShell in your download folder and run this command.

```powershell
Get-FileHash .\NotePair-0.7.2-Setup.exe -Algorithm SHA256
```

For self-hosting, repeat with `NotePair-0.7.2-Host.zip` and `NotePair-0.7.2-Client.exe`. Compare each result with the matching line in `SHA256SUMS.txt` from the same release. Stop if they differ. NotePair reads the signed update manifest `NotePair-update.json` automatically. You can skip that file.

</details>

<a name="host"></a>

## Official self-hosted edition

Choose one PC to host your journal. Download the [host ZIP](https://github.com/BearDouDou/NotePair/releases/download/v0.7.2/NotePair-0.7.2-Host.zip) and [client](https://github.com/BearDouDou/NotePair/releases/download/v0.7.2/NotePair-0.7.2-Client.exe) from the same release and verify both checksums. You can also [download both from CNB](#start). No compilation needed.

1. On the host PC, extract the entire ZIP, run `Start.bat` and leave the window open. Open the [admin page](http://127.0.0.1:16831/admin) on that PC and set an admin password. The administrator can configure a model for AI features.
2. Install the client on the same PC and connect using the default address. Choose **Sign up** to create a journal account. Its password is separate from the admin password.
3. To connect other PCs, press Ctrl+C to stop the host, then run `Start-LAN.bat`. Install the client on each PC and enter the displayed LAN address. Admin access stays local to the host. HTTP is unencrypted and registration is open. Use a trusted LAN and keep the host off the public internet.

The host stores journals in `%LOCALAPPDATA%\DouBearHost\journal` by default. Clients keep a local cache and unsynced drafts. Standalone and self-hosted data stay separate. Switching editions does not move your journal. [Full host instructions](scripts/public-host/使用说明.md)

<a name="updates"></a>

## How do updates work?

**Already using 0.7.1?** You can skip the manual download. Keep Standalone running. For a self-hosted setup, ask the administrator to approve the host update first. The update to 0.7.2 downloads in the background. After installation, open **Letters** on the Board to see your desktop version at the top right.

**If you use v0.6.0 or another version without automatic updates, back up your data and upgrade manually once.**

<details>
<summary>First upgrade from an older version</summary>

- **Standalone** · Quit the app from the system tray and back up the entire `%LOCALAPPDATA%\DouBearSolo` folder. Run the new installer over the existing copy without uninstalling. Keep the backup private because it contains your journal and model settings.
- **Self-hosted** · Let all clients finish syncing. Make a backup on the admin page. Once it finishes, press Ctrl+C to stop the host. Extract the new host ZIP to a new folder and start it under the same Windows account. Check your journal, then install the matching client manually on each PC.

</details>

**0.7 · Delivered to You**

- **Standalone** · While running, the app checks online, downloads and verifies updates in the background, then saves your work, backs it up and installs when idle. Write offline as usual. Checks resume when you reconnect. To opt out, right-click the tray icon and uncheck **Automatically install official updates**.
- **Self-hosted** · When the host finds a new version, an administrator clicks **Update to…** once on the host’s local admin page. After the host backs up, upgrades and passes its startup checks, clients update when idle. Offline PCs catch up when they reconnect.

**Your first parcel arrives with the next update after 0.7.2.** Look beside YouBear or at the top of the Board. The pencil line shows download progress. When the parcel lights up, click to install or let the app update when idle.

<sub>Standalone and the host launcher in 0.7.1 and later check GitHub and Tencent CNB. The 0.7.0 launcher still checks GitHub only, even after the host service updates. To use both sources, follow the [host instructions](scripts/public-host/使用说明.md) to replace the launcher.</sub>

<sub>Desktop boxes work with real files. Check your selection before deleting anything.</sub>

<a name="develop"></a>

## Contribute to NotePair

Build your own copy or share a fix. Source builds skip official updates by default. You can set up a custom standalone build to follow your own local releases. When reporting a problem, include the version and steps to reproduce it. Use sample data in screenshots and leave out private details and keys.

[Build from source (中文)](docs/开发与打包.md) · [Report an issue](https://github.com/BearDouDou/NotePair/issues) · [Contribute (中文)](CONTRIBUTING.md)

### Attribution

Code is licensed under [Apache-2.0](LICENSE). When redistributing, keep the applicable licenses and [notices](NOTICE), and mark modified files. See separate terms for [NotePair, YouBear and original artwork](ARTWORK.md), and the [third-party notices](THIRD_PARTY_NOTICES.md).

<p align="center"><strong><a href="https://github.com/BearDouDou/NotePair/releases/download/v0.7.2/NotePair-0.7.2-Setup.exe">Free standalone download</a></strong> · <a href="https://cnb.cool/BearDouDou/NotePair/-/releases/download/v0.7.2/NotePair-0.7.2-Setup.exe">China mirror</a> · <a href="#top">Back to top</a></p>
