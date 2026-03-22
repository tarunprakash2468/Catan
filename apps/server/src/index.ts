import { createServer as createHttpServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server as SocketIOServer } from 'socket.io';
import type { PlayerIntent, RuleError } from '@catan/game-core';
import { projectGameView } from '@catan/game-core';
import { RoomRepository } from './storage.js';
import { RoomService } from './room-service.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '../../..');
const clientDir = resolve(rootDir, 'apps/client');
const clientDistDir = join(clientDir, 'dist');
const port = Number(process.env.PORT ?? 3000);
const publicBaseUrl = process.env.PUBLIC_BASE_URL ?? `http://localhost:${port}`;
const sqlitePath = process.env.SQLITE_PATH ?? join(rootDir, 'data/catan.sqlite');
const isDevelopment = process.env.NODE_ENV !== 'production';

const app = express();
const httpServer = createHttpServer(app);
const io = new SocketIOServer(httpServer, {
  cors: {
    origin: '*'
  }
});

const repository = new RoomRepository(sqlitePath);
const roomService = new RoomService(repository, publicBaseUrl);

app.use(express.json());

app.get('/api/health', (_request, response) => {
  response.json({ ok: true });
});

app.get('/api/rooms/:roomId', (request, response) => {
  const summary = roomService.getRoomSummary(request.params.roomId);
  if (!summary) {
    response.status(404).json({ message: 'Room not found.' });
    return;
  }
  response.json(summary);
});

app.post('/api/rooms', (request, response) => {
  const displayName = String(request.body?.displayName ?? '').trim();
  const seatCount = Number(request.body?.seatCount ?? 4) as 3 | 4;
  const setupMode = request.body?.setupMode === 'fixedTutorial' ? 'fixedTutorial' : 'variable';
  const requestedSeed = process.env.CATAN_TEST_SEED ? String(request.body?.seed ?? process.env.CATAN_TEST_SEED) : undefined;

  if (!displayName) {
    response.status(400).json({ message: 'Display name is required.' });
    return;
  }
  if (![3, 4].includes(seatCount)) {
    response.status(400).json({ message: 'Seat count must be 3 or 4.' });
    return;
  }
  if (setupMode === 'fixedTutorial' && seatCount !== 4) {
    response.status(400).json({ message: 'The fixed tutorial preset is available only for 4-player rooms.' });
    return;
  }

  const created = roomService.createRoom({
    displayName,
    seatCount,
    setupMode,
    seed: requestedSeed
  });
  response.status(201).json({
    roomId: created.session.roomId,
    playerId: created.session.playerId,
    secret: created.session.secret,
    inviteUrl: created.inviteUrl,
    view: projectGameView(created.state, created.session.playerId)
  });
});

app.post('/api/rooms/:roomId/join', (request, response) => {
  const displayName = String(request.body?.displayName ?? '').trim();
  if (!displayName) {
    response.status(400).json({ message: 'Display name is required.' });
    return;
  }

  try {
    const joined = roomService.joinRoom(request.params.roomId, displayName);
    response.status(201).json({
      roomId: joined.session.roomId,
      playerId: joined.session.playerId,
      secret: joined.session.secret,
      view: projectGameView(joined.state, joined.session.playerId)
    });
  } catch (error) {
    response.status(400).json({ message: error instanceof Error ? error.message : 'Unable to join room.' });
  }
});

const socketSessions = new Map<string, { roomId: string; playerId: string }>();

io.on('connection', (socket) => {
  socket.on('identify', (payload: { roomId: string; playerId: string; secret: string }, callback?: (result: { ok: boolean; message?: string; view?: unknown }) => void) => {
    try {
      const state = roomService.identify(payload.roomId, payload.playerId, payload.secret);
      socket.join(payload.roomId);
      socketSessions.set(socket.id, {
        roomId: payload.roomId,
        playerId: payload.playerId
      });
      callback?.({
        ok: true,
        view: projectGameView(state, payload.playerId)
      });
      void broadcastRoom(payload.roomId);
    } catch (error) {
      callback?.({
        ok: false,
        message: error instanceof Error ? error.message : 'Failed to reconnect.'
      });
    }
  });

  socket.on('intent', (payload: { roomId: string; playerId: string; intent: PlayerIntent }, callback?: (result: { ok: boolean; error?: RuleError }) => void) => {
    const result = roomService.handleIntent(payload.roomId, payload.playerId, payload.intent);
    if ('code' in result) {
      callback?.({
        ok: false,
        error: result
      });
      socket.emit('room:error', result);
      return;
    }
    callback?.({ ok: true });
    void broadcastRoom(payload.roomId, result.events);
  });

  socket.on('disconnect', () => {
    const session = socketSessions.get(socket.id);
    if (!session) {
      return;
    }
    socketSessions.delete(socket.id);
    const state = roomService.disconnect(session.roomId, session.playerId);
    if (state) {
      void broadcastRoom(session.roomId);
    }
  });
});

async function configureClientServing(): Promise<void> {
  if (isDevelopment) {
    const { createServer } = await import('vite');
    const vite = await createServer({
      root: clientDir,
      server: {
        middlewareMode: true
      },
      appType: 'spa'
    });
    app.use(vite.middlewares);
    app.use(async (request, response, next) => {
      try {
        const template = await vite.transformIndexHtml(request.originalUrl, `
          <!doctype html>
          <html lang="en">
            <head>
              <meta charset="UTF-8" />
              <meta name="viewport" content="width=device-width, initial-scale=1.0" />
              <title>Catan Local</title>
            </head>
            <body>
              <div id="root"></div>
              <script type="module" src="/src/main.tsx"></script>
            </body>
          </html>
        `);
        response.status(200).set({ 'Content-Type': 'text/html' }).end(template);
      } catch (error) {
        next(error);
      }
    });
    return;
  }

  app.use(express.static(clientDistDir));
  app.use((_request, response) => {
    response.sendFile(join(clientDistDir, 'index.html'));
  });
}

async function broadcastRoom(roomId: string, events: unknown[] = []): Promise<void> {
  const sockets = await io.in(roomId).fetchSockets();
  for (const roomSocket of sockets) {
    const session = socketSessions.get(roomSocket.id);
    if (!session) {
      continue;
    }
    const view = roomService.getRoomView(roomId, session.playerId);
    if (!view) {
      continue;
    }
    roomSocket.emit('room:update', {
      events,
      view
    });
  }
}

await configureClientServing();

httpServer.listen(port, '0.0.0.0', () => {
  console.log(`Catan Local listening on 0.0.0.0:${port}`);
});
