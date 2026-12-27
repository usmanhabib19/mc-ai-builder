import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';

const PUBLIC_DIR = path.resolve(process.cwd(), 'public');
const IMAGES_DIR = path.resolve(process.cwd(), 'images');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
};

const sseClients = new Set();

export function broadcastEvent(eventName, payload) {
  const data = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(data);
    } catch {
      sseClients.delete(res);
    }
  }
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(JSON.stringify(payload));
}

async function listAvailableImages() {
  try {
    const entries = await fs.readdir(IMAGES_DIR, { withFileTypes: true });
    return entries
      .filter((e) => e.isFile() && /\.(png|jpe?g|webp|gif)$/i.test(e.name))
      .map((e) => e.name);
  } catch {
    return [];
  }
}

/**
 * Starts the Multi-Bot Liquid Glass Web Dashboard HTTP + SSE server.
 * @param {{
 *   getBotsState: () => Array<object>,
 *   getBotLogs: (botId: string) => Array<object>,
 *   createBot: (options: object) => object,
 *   removeBot: (botId: string) => boolean,
 *   executeCommand: (botId: string, command: string, mode?: string) => Promise<object>,
 *   executeControl: (botId: string, action: string) => Promise<object>,
 * }} handlers
 */
export function startDashboardServer(handlers) {
  const port = config.dashboardPort || 3000;

  const server = http.createServer(async (req, res) => {
    const urlPath = (req.url || '/').split('?')[0];

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
      res.end();
      return;
    }

    try {
      if (req.method === 'GET' && urlPath === '/health') {
        sendJson(res, 200, { ok: true, status: 'running' });
        return;
      }

      if (req.method === 'GET' && urlPath === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
          'Access-Control-Allow-Origin': '*',
        });
        res.write(': connected\n\n');
        sseClients.add(res);

        res.write(`event: state\ndata: ${JSON.stringify({ bots: handlers.getBotsState() })}\n\n`);

        req.on('close', () => {
          sseClients.delete(res);
        });
        return;
      }

      if (req.method === 'GET' && urlPath === '/api/state') {
        const images = await listAvailableImages();
        sendJson(res, 200, {
          bots: handlers.getBotsState(),
          images,
        });
        return;
      }

      const logsMatch = urlPath.match(/^\/api\/bots\/([^/]+)\/logs$/);
      if (req.method === 'GET' && logsMatch) {
        const botId = decodeURIComponent(logsMatch[1]);
        sendJson(res, 200, { ok: true, logs: handlers.getBotLogs(botId) });
        return;
      }

      if (req.method === 'POST' && urlPath === '/api/bots') {
        const body = await readJsonBody(req);
        if (!body.username || !body.host) {
          sendJson(res, 400, { ok: false, error: 'Bot username and server IP/host are required.' });
          return;
        }
        const botState = handlers.createBot(body);
        broadcastEvent('state', { bots: handlers.getBotsState() });
        sendJson(res, 201, { ok: true, bot: botState });
        return;
      }

      const deleteMatch = urlPath.match(/^\/api\/bots\/([^/]+)$/);
      if (req.method === 'DELETE' && deleteMatch) {
        const botId = decodeURIComponent(deleteMatch[1]);
        const removed = handlers.removeBot(botId);
        broadcastEvent('state', { bots: handlers.getBotsState() });
        sendJson(res, removed ? 200 : 404, { ok: removed });
        return;
      }

      if (req.method === 'POST' && urlPath === '/api/command') {
        const body = await readJsonBody(req);
        const botId = String(body.botId || '').trim();
        const command = String(body.command || '').trim();
        const mode = body.mode === 'ai' ? 'ai' : 'command';

        if (!botId || !command) {
          sendJson(res, 400, { ok: false, error: 'botId and command are required.' });
          return;
        }

        const result = await handlers.executeCommand(botId, command, mode);
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (req.method === 'POST' && urlPath === '/api/control') {
        const body = await readJsonBody(req);
        const botId = String(body.botId || '').trim();
        const action = String(body.action || '').trim();

        if (!botId || !action) {
          sendJson(res, 400, { ok: false, error: 'botId and action are required.' });
          return;
        }

        const result = await handlers.executeControl(botId, action);
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      // Serve static files from public/
      const safeRelPath = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      const fullPath = path.resolve(PUBLIC_DIR, safeRelPath);

      if (!fullPath.startsWith(PUBLIC_DIR)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      const content = await fs.readFile(fullPath);
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      res.end(content);
    } catch (err) {
      if (err.code === 'ENOENT') {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      console.error('[Dashboard] Request error:', err.message);
      sendJson(res, 500, { ok: false, error: err.message });
    }
  });

  const stateInterval = setInterval(() => {
    if (sseClients.size > 0) {
      broadcastEvent('state', { bots: handlers.getBotsState() });
    }
  }, 1500);

  server.on('error', (err) => {
    console.warn(`[Dashboard] Could not start on port ${port}: ${err.message}`);
  });

  server.listen(port, '0.0.0.0', () => {
    console.log(`[Dashboard] Liquid Glass Multi-Bot Dashboard running at http://0.0.0.0:${port}`);
  });

  return () => {
    clearInterval(stateInterval);
    server.close();
  };
}
