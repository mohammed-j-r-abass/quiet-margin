# Quiet Margin

Keep a thought connected to the passage that inspired it. Select sentences in a PDF, write or record your idea, and return later through search and source-linked page references.

This version adds Google sign-in, automatic Google Drive sync, and owner-funded AI. Readers never enter a model name or an API key. The existing continuous reader, passage selection, voice notes, MLA citations, and exports remain available.

## Run the full app

1. Install **Node.js 24** (minimum 22.13).
2. Copy `.env.example` to `.env` and fill in the Google credentials. AI and transcription fields can stay empty until you choose your models.
3. Run `npm ci`, then `npm run build`, then `npm run serve`.
4. Open **http://localhost:4317**. Use this exact hostname because it must match `APP_ORIGIN` and Google's redirect URI.

`npm start` builds and starts the server in one command. On Windows, `Start Quiet Margin.cmd` installs dependencies if needed, builds, and starts the app. Leave the server terminal open.

Without Google or AI configuration, the app still supports a separate local guest library and keyword search. Signing in opens the selected Google account's library; it does not copy the guest library. No migration of previous storage formats is included.

## Configure Google sign-in and Drive

1. Create a Google Cloud project and **enable the Google Drive API**.
2. Set up the OAuth consent screen in Google Auth Platform. During testing, add yourself and intended readers as test users. Request `openid`, `email`, `profile`, and `https://www.googleapis.com/auth/drive.file`.
3. Create an OAuth client of type **Web application**. Add `http://localhost:4317` as an authorized JavaScript origin and **http://localhost:4317/auth/google/callback** as an authorized redirect URI.
4. Put that client's ID and secret in `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env`. Restart the server.
5. In Quiet Margin, open **Settings & backup**, choose **Sign in with Google**, and allow Drive access. The app creates a visible **Quiet Margin** folder. It requests access to files it creates or that the user explicitly shares with it, rather than every file in Drive.

For deployment, add your HTTPS domain and its `/auth/google/callback` redirect URI to Google, and set `APP_ORIGIN` to that same HTTPS origin with no trailing slash. Publishing your Google OAuth app may require additional consent-screen information or review under Google's policies. Test-mode grants can expire and require reconnection.

Google references: [OAuth web-server flow](https://developers.google.com/identity/protocols/oauth2/web-server), [Drive scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth), [uploads](https://developers.google.com/workspace/drive/api/guides/manage-uploads).

## Choose the shared AI and transcription models

Fill in the owner-only environment fields, then restart the server:

| Field | Purpose |
| --- | --- |
| `AI_BASE_URL` | Provider's OpenAI-compatible API base URL |
| `AI_API_KEY` | Your provider key; all users spend your credits |
| `AI_CHAT_MODEL` | Exact chat model ID supporting JSON instructions |
| `AI_EMBEDDING_MODEL` | Optional embedding model for semantic ranking |
| `TRANSCRIPTION_BASE_URL` | Optional separate audio API base URL |
| `TRANSCRIPTION_API_KEY` | Optional separate audio key |
| `TRANSCRIPTION_MODEL` | Audio transcription model; blank disables transcription |

The service supports the OpenAI-compatible `/chat/completions`, `/embeddings`, and `/audio/transcriptions` protocols. A provider using a different native protocol needs an adapter. No model or provider is preselected.

Owner secrets stay on the server. Do not place them in React code, `VITE_*` variables, GitHub, or a static deployment. Users consent before sending selected library text for AI search, and confirm before sending a recording for transcription. Original PDFs are not sent to AI search; full extracted paper text is included only when the user enables that option. Original recordings and previous transcript versions remain saved.

AI is available only after Google sign-in. Per-account hourly limits, one active AI request per account, global concurrency limits, and input-size limits protect the shared service. Narrow the document scope for large searches. Set `ALLOWED_EMAILS` to your address and invited testers during a private pilot. A request allowance is not a dollar spending cap; set a provider-side spending limit as well.

## Storage and automatic sync

- **IndexedDB** stores the working library. Saves do not wait for Drive.
- Each Google account and the guest library use separate browser databases. The server verifies the expected Google account on every library or AI request.
- While the app is open and online, changes trigger sync after about two seconds. Sync also runs on reconnect, when returning to the tab, and approximately every 30 seconds.
- The Drive folder contains immutable PDF/audio files and a `library.json` index containing metadata, passages, thoughts, transcripts, page text/labels, and reading workspace. Editing a note updates the index without re-uploading its PDF. Files larger than 5 MB use resumable, chunked uploads.
- Opening the same Google account on a new device downloads that library. Wait for **Drive synced** before moving to another device. The account panel shows pending, offline, syncing, error, and completed states.
- Offline reading and edits work in an already-open app with cached files. Reopening the entire app offline is not guaranteed; no service worker is included.
- Three-way merging propagates normal deletions and combines independent edits. Simultaneous thought edits are kept as separate, marked thoughts. Edits made during sync are preserved. A thought edited alongside a paper deletion keeps its source paper. Conflicting document metadata versions can be downloaded from the account panel's conflict report.
- Deleting a paper removes it from the synced index. Old binary files are intentionally retained in the Drive folder for offline-conflict recovery and continue to use Drive storage. Permanently remove obsolete files manually only after all devices have synced and you have a backup.
- Signing out leaves the account cache on that browser's disk. Use your own browser profile. Clearing site data or losing the device can destroy **unsynced** work. Drive sync is not a substitute for versioned backups.
- ZIP backups and Markdown exports remain available. Restoring a ZIP replaces the account's library and syncs that replacement. A previous-library recovery copy is kept locally when space permits.

Limits: 100 MB per PDF, 3,000 pages per PDF, 25 MB per recording, 20 MB for the synced index, and 256 MB for a complete browser ZIP backup or restore. Drive capacity and browser quotas also apply.

## Deploy

This upgrade needs a **Node backend**. GitHub Pages can host only the optional local-only static build; it cannot provide Google sign-in, Drive sync, or shared secret-funded AI.

Use a service supporting Node 24, HTTPS, a persistent disk, and **one application process / one replica**. Build with `npm ci && npm run build`; start with `npm run serve`. Set `NODE_ENV=production`, `HOST=0.0.0.0`, the platform's `PORT`, an HTTPS `APP_ORIGIN`, and selected credentials. Configure the reverse proxy to preserve the public Host header and permit uploads up to 100 MB. Persistent storage must be writable by the app user.

Set `SESSION_SECRET` to a permanent random value of at least 32 characters:

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Keep `DATA_DIR` on the persistent disk and back it up with `SESSION_SECRET`. It contains SQLite account/session records, encrypted Google tokens, Drive folder IDs, and AI usage counters. It is not the PDF library database. Losing the secret makes existing Google tokens unreadable; users will need to reconnect. Never commit the data directory.

The Dockerfile bundles the frontend and runs a minimal backend using Node built-ins. Mount a persistent volume at `/app/data` and provide environment variables at runtime. Terminate HTTPS at your hosting platform's proxy. **Do not run multiple replicas**: Drive index updates currently rely on a per-account in-process lock. Multiple replicas require a distributed lock or transactional revision service.

`npm run build:web` creates a local-only static build in `dist-web`; the account panel explains its hosted-feature limitation. Google/AI secrets are never embedded in that build.

## Development and checks

Run `npm run serve` for the backend and `npm run dev` in a second terminal for Vite. Set `APP_ORIGIN=http://localhost:5173`, register the matching Google callback URL, and browse the Vite address. Vite proxies `/api` and `/auth` to the backend at port 4317.

`npm test` runs self-contained Node tests with synthetic fixtures and mocked Google/AI services, covering OAuth state/PKCE/session rotation, encrypted tokens, refresh handling, account isolation, CSRF, shared-provider isolation and quotas, Drive uploads and failures, merging, source/page preservation, annotation behavior, and static-build policy.

The optional `npm run test:browser-storage` suite uses Playwright and a mocked cloud server to exercise native IndexedDB and multi-device sync. Install Playwright separately and its browser, or set `PLAYWRIGHT_MODULE` and `BROWSER_EXECUTABLE` to existing installations. See `IMPLEMENTATION_NOTES.md` for checks actually run and remaining live-integration verification.
