# Upgrade handoff

## Implemented

- Google OAuth authorization-code flow with PKCE and session-bound state; identity comes from Google's authenticated userinfo endpoint.
- Secure production cookies, CSRF/origin checks, session rotation, encrypted Google credentials, automatic refresh, and expected-account verification.
- Separate browser libraries for Google accounts and guests; automatic Drive sync and local-first saves.
- Incremental file uploads, resumable large-file uploads, metadata merging, conflict preservation, sync/reconnect controls, and status indicators.
- Owner-configured shared AI/transcription; visitor endpoint/model/key forms removed.
- Input bounds, authenticated AI, persisted per-user request allowances, and concurrency limits.
- Account/storage UI, deployment instructions, .env template, and Dockerfile.

## Removed or replaced

Removed the old visitor API-key UI and browser key store (AIConnection, connection.mjs), the old device-only panel, and the single-user SQLite PDF library backend. The backend now stores accounts/sessions/tokens and usage. Removed unused Express, Multer, dotenv, and adm-zip dependencies and outdated tests/download scripts for the superseded backend. Kept reading components, annotation helpers, CSL data, notices, backups, and static-build helpers because they remain functional dependencies.

## Verification in this workspace

- `npm test`: **34 tests passed** using synthetic fixtures and mocked Google/AI services.
- All JSX files parsed successfully with Babel's JSX parser.
- Node module syntax checked with `node --check`.
- Package-lock metadata updated successfully using npm's offline lockfile operation.
- Full dependency installation / frontend build **could not be completed**: the workspace's network proxy returned HTTP 403 for npm package downloads.
- The native-browser suite is included but **was not run successfully**: the installed Chromium launcher points to an absent browser binary. No visual or end-to-end browser pass is claimed.
- Google OAuth, real Drive, and real AI/transcription services **have not been live-tested** because owner credentials have not been supplied.

## Before publishing

On a machine with npm access, run `npm ci`, `npm test`, and `npm run build`. Configure Google and chosen AI/transcription credentials using the README, then verify sign-in, PDF + written/audio note sync between two profiles, reconnect after revoked Google access, two-device conflicts, one AI search with a page-linked result, and transcription. Exercise the browser suite with a working Playwright browser. These are outstanding integration checks, not completed validations.

Deploy one backend process on HTTPS with persistent account storage. Read the single-replica, size, offline-reload, retained-binary, and browser-cache limitations in the README before opening a public service.

## Repository access

No changes were pushed, merged, or deployed to GitHub. This updated source archive is the handoff; the existing live site remains unchanged. Owner credentials and generated account data are excluded.
