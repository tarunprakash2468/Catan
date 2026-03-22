# Catan Local

Browser-based local multiplayer CATAN for 3-4 human players, built with React, TypeScript, Express, Socket.IO, and a shared deterministic game engine.

## Stack

- `apps/client`: React + TypeScript + Vite UI with SVG board rendering
- `apps/server`: Express + Socket.IO authoritative server
- `packages/game-core`: shared pure rules engine, shared types, deterministic RNG, board graph logic
- SQLite snapshot/session persistence for room recovery and reconnect tokens

## Local Run

1. Install dependencies:

```bash
npm install
```

2. Start the app:

```bash
npm run dev
```

3. Open:

```text
http://localhost:3000
```

The server binds to `0.0.0.0` and room URLs look like `/room/:roomId`.

## Useful Commands

```bash
npm run build
npm run test
npm run smoke
npm run typecheck
```

## Docker Compose

Build and run the production container:

```bash
docker compose up --build
```

That starts the server on port `3000` and persists SQLite data in `./data`.

## Sharing With Friends

Set `PUBLIC_BASE_URL` to the URL your friends can actually reach. Invite links are generated from this value.

### Same Wi-Fi / Same LAN

1. Find your LAN IP.

On macOS:

```bash
ipconfig getifaddr en0 || ipconfig getifaddr en1
```

On this machine when this README was updated, that returned:

```text
192.168.0.94
```

2. Start the server with that IP as `PUBLIC_BASE_URL`.

```bash
PUBLIC_BASE_URL=http://192.168.0.94:3000 npm run dev
```

3. Open `http://192.168.0.94:3000` yourself, create a room, then send your friends the full room URL:

```text
http://192.168.0.94:3000/room/<roomId>
```

4. Your friends must be on the same local network and able to reach your machine on port `3000`.

If your LAN IP changes later, rerun the `ipconfig` command and replace `192.168.0.94` with the new one.

### Over The Internet

The simplest path is a tunnel or reverse proxy. Example with `cloudflared`:

1. Start the app locally:

```bash
npm run dev
```

2. In another terminal, expose port `3000`:

```bash
cloudflared tunnel --url http://localhost:3000
```

3. Copy the public HTTPS URL that `cloudflared` prints, then restart the app with that URL as `PUBLIC_BASE_URL`.

Example:

```bash
PUBLIC_BASE_URL=https://random-name.trycloudflare.com npm run dev
```

4. Create a room and send your friends:

```text
https://random-name.trycloudflare.com/room/<roomId>
```

### Important

- `PUBLIC_BASE_URL` must match the origin your friends open in their browser.
- If you start with `localhost`, invite links will be wrong for anyone except you.
- Room links are always `/room/:roomId`, so the only moving part is the base origin.
- If you run behind a reverse proxy, custom domain, Tailscale funnel, ngrok, or Cloudflare Tunnel, use that public origin as `PUBLIC_BASE_URL`.

## Environment Variables

- `PORT`: HTTP port, defaults to `3000`
- `PUBLIC_BASE_URL`: origin used for invite links, defaults to `http://localhost:$PORT`
- `SQLITE_PATH`: snapshot/session database path, defaults to `data/catan.sqlite`
- `NODE_ENV`: `development` or `production`

## Project Layout

```text
.
├── apps
│   ├── client
│   │   └── src
│   └── server
│       └── src
├── packages
│   └── game-core
│       └── src
├── tests
│   └── e2e
├── ASSUMPTIONS.md
├── Dockerfile
├── docker-compose.yml
└── package.json
```

## Notes

- Reconnect uses a per-player secret token stored in `localStorage`.
- The event log and deterministic room snapshots are persisted in SQLite.
- Hidden information is projected server-side so clients only receive their own hand and unrevealed development cards.
- See `ASSUMPTIONS.md` for rulebook interpretation notes and current preset/setup caveats.
