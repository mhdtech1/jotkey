# Jotkey: snippets and a text expander for Chrome

Type a shortcut like `/sig` in any text box and it expands into a snippet. Snippets can contain fill-in forms, dates, formulas, conditionals, your clipboard, page info and keyboard automation.

## Install
1. Download `jotkey.zip` from the [latest release](https://github.com/mhdtech1/jotkey/releases/latest) and unzip it somewhere permanent, such as `C:\Users\you` or your home folder. It contains a `jotkey` folder. On a Mac, avoid Desktop, Documents and Downloads.
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick that `jotkey` folder (the one containing `manifest.json`).

**Updating by hand:** on Jotkey's card in `chrome://extensions`, click **Details** and note the **Loaded from** folder. Copy the new files into that exact folder, replacing the old ones, then click the reload icon on the card. Don't click Remove: removing the extension deletes your snippets.

## Automatic updates (free)
Chrome only auto-updates extensions from the Chrome Web Store. For this free, self-hosted copy, there's a one-time, 30-second setup:

1. Open Jotkey's **Settings → Automatic updates** (or click **Set up** in the popup) and click **Copy command**.
2. Open **PowerShell** (Windows: press the Windows key, type PowerShell, press Enter) or **Terminal** (Mac: ⌘ Space, type Terminal, press Enter).
3. Paste and press Enter. The command finds your Jotkey folder by itself. Settings switches to **On ✓** within a few seconds.

From then on, updates happen on their own:
- Jotkey checks GitHub **when Chrome starts and every hour**, through a small helper that Chrome runs in the background (no windows pop up).
- New versions download in the background. Jotkey switches over **while you're away from the keyboard** (a minute with no typing or mouse), so it never restarts mid-sentence. At Chrome startup, it switches right away.
- The popup shows **"✓ Jotkey updated to …"** once after each update.

**Update now** in Settings installs a release immediately. To undo the setup, run the installer in the `updater` folder with `-Remove` (Windows) or `--remove` (Mac/Linux).

Without the setup, Jotkey still checks for new releases and shows a download link in the popup.

## Stuck on an old version? Force an update
This works from any version, including ones from before automatic updates existed. It finds every Jotkey folder loaded in Chrome, installs the latest release into it (your snippets are kept), and turns on automatic updates.

- **Windows:** press the Windows key, type **PowerShell**, press Enter, then paste:
  ```powershell
  irm https://raw.githubusercontent.com/mhdtech1/jotkey/main/updater/force-update.ps1 | iex
  ```
- **Mac / Linux:** open Terminal and paste:
  ```bash
  curl -fsSL https://raw.githubusercontent.com/mhdtech1/jotkey/main/updater/force-update.sh | bash
  ```

Jotkey switches to the new version within a minute, or click reload on its card in `chrome://extensions`.

## Releasing a new version
1. Bump `"version"` in `manifest.json` (for example `1.0.7`) and commit.
2. Push to `main`.
3. GitHub Actions runs the tests, builds `jotkey.zip`, and creates the `v1.0.7` tag and release. Every install picks it up from there. You can also start it by hand from the **Actions** tab (**Release → Run workflow**).

## Moving from Text Blaze
1. In Text Blaze, export your folders as JSON (or as a CSV with `shortcut, snippet, name` columns).
2. In the Jotkey dashboard, open **Import / Export** and drop the file in.
3. Check the preview, then import. Formatting, folders, forms, formulas and dates carry over. Text Blaze-only commands such as `{urlload}` or `{button}` are listed before you import, so you know which snippets need a tweak. Identical snippets are skipped on re-import, and you choose what happens when a shortcut is already taken.

## Features
- **Shortcut expansion** in inputs, textareas and rich editors (Gmail, Outlook, Salesforce, LinkedIn, Notion, Slack web, Zendesk…), including iframe editors like CKEditor/TinyMCE and Lightning-style components with closed shadow roots.
- **Rich text or plain text** snippets, with bold, italic, colors, lists, links and images.
- **Fill-in forms**: text, paragraph, dropdown, multi-select, toggle sections and date pickers, shown in a popup next to your cursor.
- **Dynamic content**: `{time}` with formats and date shifts (including business days), `{clipboard}`, `{cursor}`, `{site: title|url|selection|text}`, `{user: name}`, `{random}`.
- **Formulas and logic**: `{=hours*rate}`, variables, `{if}/{elseif}/{else}`, `{repeat}`, and 60+ functions (text, math, lists, dates, currency, regex).
- **Salesforce case numbers**: a built-in `/case` snippet types `Case #00012345`, a blank line, and leaves the cursor ready for your message. It's built on `{site: casenumber; ask=yes}`, which inserts the number of the case you're on, or of your most recently viewed Salesforce case tab, and asks for one if none is found. The number format can be changed in Settings.
- **RMA tracker**: a dashboard tab for return shipments. Add a tracking number from a Salesforce case with the toolbar popup (it lists the tracking numbers it finds on the case), by right-clicking a selected number, or by hand. Jotkey recognises FedEx, UPS, USPS, DHL, Amazon, OnTrac and Canada Post, links each number to the carrier's tracking page, and tracks status (awaiting shipment → in transit → delivered → received → closed), notes and days open. `{rma: tracking}`, `{rma: carrier}` and `{rma: link}` put the case's tracking details in a snippet. Live carrier status isn't fetched (that needs each carrier's API keys); the tracking link shows it.
- **Snippet imports**: `{import: /other}` reuses snippets inside other snippets.
- **Automation**: `{key: tab}`, `{key: enter}`, `{wait: 1s}`, `{click: selector}` to fill multi-field forms.
- **Quick search** (`Ctrl+Shift+Space`), a toolbar popup (`Alt+Shift+J`) and a right-click menu.
- **Dashboard**: folders, drag-and-drop, live form preview and output, a "Try it" box, shortcut-conflict warnings and a command reference.
- **Settings**: expand immediately or after a space/punctuation, case sensitivity, word boundaries, blocked sites, per-folder enable/disable and themes.
- **Chrome sync** across devices (up to about 95 KB), plus JSON/CSV import and export.
- **Stats**: expansions, characters and time saved, a 30-day chart and your most-used snippets.

## Limitations
- Google Docs, Sheets and Slides draw text on a canvas, so shortcuts don't expand there. Use quick search, which copies the snippet so you can paste it.
- Chrome blocks extensions on `chrome://` pages and the Web Store.
- No cloud team sharing. Share folders by exporting and importing JSON.

## Development
`node test/engine.test.js` and `node test/importer.test.js` run the tests. `scripts/build.sh` builds the release zip into `dist/`.
