# CloudBrain Sync

Push your Obsidian notes to **[CloudBrain](https://cloudbrain.it)** so your "second
brain" becomes searchable from **WhatsApp, Telegram and the web** through
retrieval-augmented chat. This is the *bring-your-own-brain* (BYOB) mode: your notes
stay on your device, and every change is pushed to CloudBrain in real time.

## What it does

- **Full sync** on demand: hashes every Markdown note and uploads only what changed.
- **Incremental**: on create / modify / rename / delete it pushes just that note
  (modify is debounced ~1.5s).
- **Idempotent**: re-syncing without changes uploads nothing (server-side dedup by hash).
- Local `.md` only; the `.obsidian/`, `.trash/` and `Templates/` folders are ignored by default.

## Requirements

- An active CloudBrain subscription (the trial works too).
- An **API key**, generated from your CloudBrain dashboard:
  **https://cloudbrain.it/app → Sync → “Connetti Obsidian (push diretto)” → Genera chiave**.
  The key is shown once — copy it.

## Installation

### Manual
1. Download `manifest.json` and `main.js` from the latest
   [release](https://github.com/ferrantealberto69/obsidian-cloudbrain-sync/releases).
2. Put them in `<your-vault>/.obsidian/plugins/cloudbrain-sync/`.
3. In Obsidian → **Settings → Community plugins** → reload → enable **CloudBrain Sync**.

### From the community store
Once approved, install it directly from **Settings → Community plugins → Browse**.

## Configuration

Open **Settings → CloudBrain Sync** and set:

| Field | Value |
|-------|-------|
| CloudBrain endpoint | `https://cloudbrain.it` |
| API key | the `cbk_…` key from the dashboard |
| Ignore | glob list, default `.obsidian/, .trash/, Templates/` |

Then press **“Sincronizza tutto adesso”** for the first full sync. After that, changes
sync automatically.

## Privacy & isolation

Your key only ever accesses **your own** space on CloudBrain; it can never touch another
user's data. Notes are transmitted over HTTPS.

## License

[MIT](LICENSE) © WeblabFactory
