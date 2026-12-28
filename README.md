# BlackOps Center sync

Keeps your [BlackOps Center](https://www.blackopscenter.com) brains in a folder of your vault, both ways. Edit a note here and it is saved in BlackOps; change it in BlackOps and it shows up here. Works on desktop, iPhone and iPad.

This is a third-party plugin made by BlackOps Center. It is not made or endorsed by Obsidian.

**Requires a paid BlackOps Center account.**

## What it does

- Each brain gets its own folder inside one BlackOps folder (default `BlackOps`).
- Changes come down when the app opens, when you come back to it, every minute while it is in front, and when you run **Sync now** (command or ribbon button).
- Your edits go up about 5 seconds after you stop typing, and when the app closes.
- A new note you make inside a brain folder becomes a new note in that brain.
- Renaming a file renames the note. Deleting a file asks first (you can turn that off), then archives the note in BlackOps. BlackOps never hard-deletes.
- If a note changed here and in BlackOps at the same time, the plugin merges the two when the edits don't overlap. When they do, the BlackOps version keeps the file name and your text is saved next to it as `<name> (conflict, <device>, <date>).md`. Nothing is overwritten silently.
- If BlackOps refuses a change (for example, it looks like it contains an API key, token or private key), your text stays here and you get a message.

## What it touches

Only files inside the BlackOps folder. It never reads, changes or deletes anything else in your vault.

Brains you sync with GitHub are shown as "Synced by GitHub" and left alone. You can list the folders you sync with GitHub in the settings; the BlackOps folder can't overlap them.

If your vault is a git repository, the plugin adds the BlackOps folder and its own settings folder to `.gitignore` before you first sign in (only lines that aren't there yet), and tells you it did.

## Network use

The plugin talks only to `www.blackopscenter.com` (or the server you set), over HTTPS, to read and save your brain notes. It sends:

- your device's sign-in token, with every request;
- the device name you choose, once, when you sign in;
- the text and file name of notes in the BlackOps folder that you create, edit, rename or delete.

No analytics, no tracking, no other servers.

## Where the sign-in is kept

Signing in creates a random secret on this device. It is kept in the app's local storage for this vault, never in your notes and never in the plugin's `data.json`, so it does not travel with vault sync or git. The sign-in page in your browser only gets a hash of it; after you approve the device, the plugin sends the secret itself with each request. **Sign out** forgets it on this device.

## Install

In Obsidian, open **Settings → Community plugins → Browse**, search for **BlackOps Center**, then install and enable it. You can also find it at https://community.obsidian.md/plugins/blackops-center

### Install by hand

1. Download `main.js`, `manifest.json` and `styles.css` from the latest release.
2. Put them in `<your vault>/.obsidian/plugins/blackops-center/`.
3. Reload the app, then turn on **BlackOps Center** under Community plugins.
4. Open its settings and choose **Sign in with BlackOps**.

## Privacy

See https://www.blackopscenter.com/privacy

## Development

```
npm install
npm test        # unit tests
npm run build   # type check + bundle to main.js
npm run lint
```

MIT license.
