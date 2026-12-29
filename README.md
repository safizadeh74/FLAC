# FlacDownloader for Eclipse Music

Unofficial HTTP addon adapter for Eclipse Music. It searches FlacDownloader's Qobuz endpoint and resolves a selected result through its temporary queue API.

## No Mac required: deploy it to Render

After the one-time deployment, Render keeps the addon online and Eclipse on your iPhone connects directly to its HTTPS URL. Your Mac does not need to be on or connected.

### 1. Put this folder in a GitHub repository

1. Sign in to GitHub and create a **new empty repository** named `flacdownloader-eclipse-addon`.
2. Upload the contents of this folder to the repository root (not the enclosing folder).
3. Commit the files to the `main` branch.

### 2. Deploy on Render

1. Open https://render.com/ and sign in (you can use GitHub sign-in).
2. Choose **New → Blueprint**.
3. Connect the repository you just created.
4. Render detects `render.yaml`. Choose **Apply** to create the web service.
5. Wait for the deployment to finish. Open the service's **Events/Logs** and confirm it is live.
6. Copy the service URL, for example `https://flacdownloader-eclipse-addon.onrender.com`.
7. Check `https://YOUR-SERVICE.onrender.com/health`. It should return `{"ok":true,...}`.

### 3. Add it to Eclipse on iPhone

In Eclipse, open **Settings → Connections → Add Connection → Addon** and paste the HTTPS service URL. Install/enable FlacDownloader as a search or playback source if Eclipse presents those choices.

### Render free-tier note

The free web service may spin down after inactivity. The first request after a quiet period can take longer while it wakes up. This is a hosting limitation, not a Mac requirement. A paid always-on instance avoids the sleep delay. Keep the service URL private if you do not want others using your instance; this basic build does not include user authentication or request quotas.

## Run locally (optional)

Requires Node.js 20.19.0 or newer:

```bash
npm install
npm test
npm start
```

Configuration uses `FLACDOWNLOADER_BASE_URL` (default
`https://flacdownloader.com`), `POLL_INTERVAL_MS` (default `1000`),
`MAX_POLLS` (default `120`), and `PORT` (default `3000`).

## API

- `GET /manifest.json`
- `GET /search?q=...`
- `GET /stream/{trackId}?quality=flac_192` (also `flac_96`, `flac_44`, `mp3_320`)
- `GET /health`

Search results use the Eclipse `tracks` response format. Their IDs carry the
upstream Qobuz URL and track metadata so `/stream/{trackId}` can request a
FlacDownloader download job without relying on process-local search state.
Stream resolution returns Eclipse's `{ "url", "format", "quality" }` object;
the URL points to the completed file reported by FlacDownloader.

## Quality presets

- `flac_192`: request FLAC, 24-bit / 192 kHz (format ID 27)
- `flac_96`: request FLAC, 24-bit / 96 kHz (format ID 7)
- `flac_44`: request FLAC, 16-bit / 44.1 kHz (format ID 6)
- `mp3_320`: request MP3, 320 kbps (format ID 5)

These are requested output presets, not independent verification of the source recording's provenance or quality.

## Important limitations

- This adapter relies on FlacDownloader's undocumented Qobuz search and queue endpoints and can break if that service changes.
- Use only where you have the right to access and download the audio. Respect applicable copyright and service terms.
- The service currently has no authentication, per-user quotas, or abuse protection. Do not treat its public URL as a private service.
