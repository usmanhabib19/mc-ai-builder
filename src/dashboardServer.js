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
  '.svg': 'image/svg+xml',
};

const MAX_LOGS = 150;
const logBuffer = [];
const sseClients = new Set();

export function pushDashboardLog(level, message) {
  const entry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    time: new Date().toLocaleTimeString('en-US', { hour12: false }),
    level,
    message: String(message),
  };

  logBuffer.push(entry);
  if (logBuffer.length > MAX_LOGS) {
    logBuffer.shift();
  }

  broadcastEvent('log', entry);
}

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
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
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
 * Starts the Liquid Glass Web Dashboard HTTP + SSE server.
 * @param {{
 *   getState: () => object,
 *   executeCommand: (command: string, mode?: string) => Promise<object>,
 *   executeControl: (action: string, payload?: object) => Promise<object>,
 * }} handlers
 */
export function startDashboardServer(handlers) {
  const port = config.dashboardPort || 3000;

  const server = http.createServer(async (req, res) => {
    const urlPath = (req.url || '/').split('?')[0];

    try {
      if (req.method === 'GET' && urlPath === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        res.write(': connected\n\n');
        sseClients.add(res);

        // Send initial state and log snapshot immediately
        res.write(`event: state\ndata: ${JSON.stringify(handlers.getState())}\n\n`);
        res.write(`event: logs\ndata: ${JSON.stringify(logBuffer)}\n\n`);

        req.on('close', () => {
          sseClients.delete(res);
        });
        return;
      }

      if (req.method === 'GET' && urlPath === '/api/state') {
        const images = await listAvailableImages();
        sendJson(res, 200, {
          ...handlers.getState(),
          images,
          logs: logBuffer,
        });
        return;
      }

      if (req.method === 'POST' && urlPath === '/api/command') {
        const body = await readJsonBody(req);
        const command = String(body.command || '').trim();
        const mode = body.mode === 'ai' ? 'ai' : 'command';

        if (!command) {
          sendJson(res, 400, { ok: false, error: 'Command cannot be empty.' });
          return;
        }

        const result = await handlers.executeCommand(command, mode);
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (req.method === 'POST' && urlPath === '/api/control') {
        const body = await readJsonBody(req);
        const action = String(body.action || '').trim();

        if (!action) {
          sendJson(res, 400, { ok: false, error: 'Control action is required.' });
          return;
        }

        const result = await handlers.executeControl(action, body);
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

  // Broadcast telemetry every 1.5 seconds to connected SSE clients
  const stateInterval = setInterval(() => {
    if (sseClients.size > 0) {
      broadcastEvent('state', handlers.getState());
    }
  }, 1500);

  server.on('error', (err) => {
    console.warn(`[Dashboard] Could not start on port ${port}: ${err.message}`);
  });

  server.listen(port, () => {
    const msg = `Liquid Glass Dashboard running at http://localhost:${port}`;
    console.log(`[Dashboard] ${msg}`);
    pushDashboardLog('SYSTEM', msg);
  });

  return () => {
    clearInterval(stateInterval);
    server.close();
  };
}
