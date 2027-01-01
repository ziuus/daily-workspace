const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');

const db = require('../data/db.js');

const PORT = process.env.DAILY_PORT || 3456;
const WEB_DIST = path.join(__dirname, '..', 'web', 'dist');

const HOST = '127.0.0.1';

function localRequest(req, server) {
  // Loopback is a trusted-local boundary, not user authentication. Reject
  // browser cross-origin requests and rebinding hostnames before any DB IO.
  if (req.socket.remoteAddress !== HOST) return false;
  const address = server.address();
  if (!address || typeof address !== 'object') return false;
  const allowedHosts = [HOST + ':' + address.port, 'localhost:' + address.port];
  if (address.port === 80) allowedHosts.push(HOST, 'localhost');
  if (!allowedHosts.includes(req.headers.host)) return false;
  const origin = req.headers.origin;
  if (origin !== undefined && origin !== 'http://' + req.headers.host) return false;
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  return true;
}

function deny(res, message) {
  res.writeHead(403, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ error: message }));
}

function startServer(port = PORT) {
  if (!((typeof port === 'number' && Number.isInteger(port)) ||
        (typeof port === 'string' && /^[0-9]{1,5}$/.test(port))) ||
      Number(port) < 0 || Number(port) > 65535) throw new Error('DAILY_PORT must be an integer 0..65535.');
  // The local web portal is not an authorization surface for arbitrary
  // commands or automatic persisted jobs. Do not start the scheduler here.
  const server = http.createServer(async (req, res) => {
    if (!localRequest(req, server)) return deny(res, 'Local same-origin access required.');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.method === 'OPTIONS') {
      res.writeHead(405);
      return res.end();
    }

    try {
      // Only origin-form requests; no external absolute URL or ambiguous path.
      if (typeof req.url !== 'string' || !req.url.startsWith('/') || req.url.startsWith('//') ||
          req.url.includes('\\')) return deny(res, 'Invalid local request path.');
      const separator = req.url.indexOf('?');
      const pathname = separator === -1 ? req.url : req.url.slice(0, separator);
      const query = Object.fromEntries(new URLSearchParams(separator === -1 ? '' : req.url.slice(separator + 1)));
      if (pathname.startsWith('/api/')) {
        return await handleApiRequest(req, res, pathname, query);
      }
      serveStaticWeb(req, res, pathname);
    } catch (err) {
      console.error('[API SERVER ERROR]', err);
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Daily request failed.' }));
    }
  });

  server.listen(Number(port), HOST, () => {
    console.log(`[DAILY SERVER] Running at http://${HOST}:${server.address().port} (task execution disabled)`);
  });

  return server;
}

async function handleApiRequest(req, res, pathname, query) {
  res.setHeader('Content-Type', 'application/json');

  if ((pathname === '/api/tasks' || pathname.startsWith('/api/tasks/')) && req.method !== 'GET') {
    return deny(res, 'Local dashboard task execution and editing are disabled; use an explicitly trusted local workflow.');
  }
  // GET /api/stats
  if (req.method === 'GET' && pathname === '/api/stats') {
    const stats = db.getStats();
    stats.system = { ...(stats.system || {}), task_execution_enabled: false };
    res.writeHead(200);
    return res.end(JSON.stringify(stats));
  }

  // GET /api/updates
  if (req.method === 'GET' && pathname === '/api/updates') {
    const updates = db.getUpdates({
      since: query.since,
      category: query.category,
      search: query.search,
      limit: query.limit ? parseInt(query.limit, 10) : 50,
      offset: query.offset ? parseInt(query.offset, 10) : 0,
      tag: query.tag,
      read_status: query.read_status !== undefined ? parseInt(query.read_status, 10) : undefined
    });
    res.writeHead(200);
    return res.end(JSON.stringify(updates));
  }

  // GET /api/updates/:id
  const updateMatch = pathname.match(/^\/api\/updates\/(\d+)$/);
  if (req.method === 'GET' && updateMatch) {
    const item = db.getUpdateById(parseInt(updateMatch[1], 10));
    if (!item) {
      res.writeHead(404);
      return res.end(JSON.stringify({ error: 'Update not found' }));
    }
    res.writeHead(200);
    return res.end(JSON.stringify(item));
  }

  // POST /api/updates
  if (req.method === 'POST' && pathname === '/api/updates') {
    const body = await parseJsonBody(req);
    if (!body.title || !body.category || !body.markdown_content) {
      res.writeHead(400);
      return res.end(JSON.stringify({ error: 'Missing required fields: title, category, markdown_content' }));
    }
    const created = db.addUpdate(body);
    res.writeHead(201);
    return res.end(JSON.stringify(created));
  }

  // PATCH /api/updates/:id/read
  const readMatch = pathname.match(/^\/api\/updates\/(\d+)\/read$/);
  if (req.method === 'PATCH' && readMatch) {
    const body = await parseJsonBody(req);
    const readStatus = body.read_status !== undefined ? body.read_status : 1;
    const updated = db.markUpdateRead(parseInt(readMatch[1], 10), readStatus);
    res.writeHead(200);
    return res.end(JSON.stringify(updated));
  }

  // DELETE /api/updates/:id
  if (req.method === 'DELETE' && updateMatch) {
    const deleted = db.deleteUpdate(parseInt(updateMatch[1], 10));
    res.writeHead(200);
    return res.end(JSON.stringify({ success: deleted }));
  }

  // GET /api/tasks
  if (req.method === 'GET' && pathname === '/api/tasks') {
    const tasks = db.getTasks({ status: query.status });
    res.writeHead(200);
    return res.end(JSON.stringify(tasks));
  }

  // GET /api/tasks/:id
  const taskMatch = pathname.match(/^\/api\/tasks\/([a-zA-Z0-9_-]+)$/);
  if (req.method === 'GET' && taskMatch) {
    const task = db.getTaskById(taskMatch[1]);
    if (!task) {
      res.writeHead(404);
      return res.end(JSON.stringify({ error: 'Task not found' }));
    }
    res.writeHead(200);
    return res.end(JSON.stringify(task));
  }

  // GET /api/tasks/:id/logs
  const logsMatch = pathname.match(/^\/api\/tasks\/([a-zA-Z0-9_-]+)\/logs$/);
  if (req.method === 'GET' && logsMatch) {
    const logs = db.getTaskLogs(logsMatch[1], query.limit ? parseInt(query.limit, 10) : 20);
    res.writeHead(200);
    return res.end(JSON.stringify(logs));
  }

  res.writeHead(404);
  res.end(JSON.stringify({ error: 'Endpoint not found' }));
}

function serveStaticWeb(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405);
    return res.end();
  }
  let filePath = path.resolve(WEB_DIST, '.' + (pathname === '/' ? '/index.html' : pathname));
  if (!filePath.startsWith(WEB_DIST + path.sep)) return deny(res, 'Invalid static path.');

  // Fallback to index.html for SPA client-side routing if file doesn't exist
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(WEB_DIST, 'index.html');
  }

  if (!fs.existsSync(filePath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('Daily Web Interface not built yet. Run build step or start dev server.');
  }

  const realRoot = fs.realpathSync(WEB_DIST);
  filePath = fs.realpathSync(filePath);
  if (!filePath.startsWith(realRoot + path.sep)) return deny(res, 'Invalid static path.');
  const ext = path.extname(filePath).toLowerCase();
  const mimeTypes = {
    '.html': 'text/html',
    '.js': 'application/javascript',
    '.css': 'text/css',
    '.json': 'application/json',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2'
  };

  const contentType = mimeTypes[ext] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': contentType });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(filePath).pipe(res);
}

function parseJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (err) {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

if (require.main === module) {
  startServer();
}

module.exports = { startServer };
