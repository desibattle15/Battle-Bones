import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer } from 'ws';
import { RoomManager } from './rooms.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function createServer({ port = process.env.PORT || 3000 } = {}) {
  const app = express();
  const server = http.createServer(app);
  const wss = new WebSocketServer({ server });
  const rooms = new RoomManager();

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, activeRooms: rooms.rooms.size });
  });

  app.use(express.static(path.join(__dirname, '..', 'public')));

  // SPA fallback for direct room links like /?room=ABCD
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
  });

  wss.on('connection', (ws) => {
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (data) => {
      rooms.handleMessage(ws, data);
    });

    ws.on('close', () => {
      rooms.detachSocket(ws);
    });

    ws.on('error', () => {
      rooms.detachSocket(ws);
    });
  });

  // Heartbeat to prune dead sockets cleanly
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, 30000);
  if (heartbeat.unref) heartbeat.unref();

  wss.on('close', () => clearInterval(heartbeat));

  return { app, server, wss, rooms, port };
}

// Start when run directly
const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isDirectRun) {
  const { server, port } = createServer();
  server.listen(port, '0.0.0.0', () => {
    console.log(`All Fives Dominoes server listening on http://localhost:${port}`);
  });
}
