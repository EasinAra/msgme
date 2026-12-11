'use strict';

/*
 * msgme — a tiny "message me from anywhere" site.
 * Public page: anyone can start a conversation.
 * /admin:     you sign in with a passcode and reply.
 *
 * Storage: DATABASE_URL (Postgres) for hosted use, otherwise local SQLite.
 * Dependency-free apart from `pg`, which is only loaded when DATABASE_URL is set.
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// ---------------------------------------------------------------- config ---
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const SECRET_FILE = path.join(DATA_DIR, 'session-secret');
const PASS_FILE = path.join(DATA_DIR, 'owner-pass.txt');

const OWNER_NAME = process.env.OWNER_NAME || 'Easin';
const OWNER_TAGLINE = process.env.OWNER_TAGLINE || 'Send me anything — I read everything and I always reply.';
const OWNER_AVATAR = process.env.OWNER_AVATAR || '💬';
const SITE_TITLE = process.env.SITE_TITLE || `Message ${OWNER_NAME}`;

fs.mkdirSync(DATA_DIR, { recursive: true });

function secret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  try {
    return fs.readFileSync(SECRET_FILE, 'utf8').trim();
  } catch {
    const s = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(SECRET_FILE, s, { mode: 0o600 });
    return s;
  }
}
const SECRET = secret();

let ADMIN_PASS = process.env.ADMIN_PASS || '';
if (!ADMIN_PASS) {
  try {
    ADMIN_PASS = fs.readFileSync(PASS_FILE, 'utf8').trim();
  } catch {
    ADMIN_PASS = crypto.randomBytes(5).toString('hex');
    fs.writeFileSync(PASS_FILE, ADMIN_PASS + '\n', { mode: 0o600 });
  }
}
if (ADMIN_PASS.length < 4) {
  console.error('ADMIN_PASS must be at least 4 characters.');
  process.exit(1);
}

const now = () => Date.now();
const clip = (s, n) => (typeof s === 'string' ? s.replace(/\r\n/g, '\n').trim().slice(0, n) : '');

// ----------------------------------------------------------------- store ---
async function createStore() {
  if (process.env.DATABASE_URL) {
    const { Pool } = require('pg');
    const pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: /sslmode=disable/.test(process.env.DATABASE_URL) || process.env.PGSSL === 'off'
        ? false
        : { rejectUnauthorized: false },
      max: Number(process.env.PG_POOL_MAX || 5),
    });
    await pool.query(`
      CREATE TABLE IF NOT EXISTS threads (
        id         TEXT PRIMARY KEY,
        name       TEXT NOT NULL,
        created_at BIGINT NOT NULL,
        last_at    BIGINT NOT NULL,
        unread     INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS messages (
        id         BIGSERIAL PRIMARY KEY,
        thread_id  TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        sender     TEXT NOT NULL CHECK (sender IN ('guest','owner')),
        body       TEXT NOT NULL,
        created_at BIGINT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(thread_id, id);
    `);
    console.log('store: postgres');
    return {
      kind: 'postgres',
      async addThread(id, name, t) {
        await pool.query('INSERT INTO threads (id, name, created_at, last_at, unread) VALUES ($1,$2,$3,$4,0)', [id, name, t, t]);
      },
      async getThread(id) {
        const r = await pool.query('SELECT * FROM threads WHERE id = $1', [id]);
        return r.rows[0] || null;
      },
      async listThreads() {
        const r = await pool.query(`
          SELECT t.*,
            (SELECT COUNT(*)::int FROM messages m WHERE m.thread_id = t.id) AS count,
            (SELECT body   FROM messages m WHERE m.thread_id = t.id ORDER BY m.id DESC LIMIT 1) AS preview,
            (SELECT sender FROM messages m WHERE m.thread_id = t.id ORDER BY m.id DESC LIMIT 1) AS preview_sender
          FROM threads t ORDER BY t.last_at DESC`);
        return r.rows;
      },
      async addMessage(threadId, sender, body, t) {
        await pool.query('INSERT INTO messages (thread_id, sender, body, created_at) VALUES ($1,$2,$3,$4)', [threadId, sender, body, t]);
      },
      async listMessages(threadId) {
        const r = await pool.query('SELECT id, sender, body, created_at FROM messages WHERE thread_id = $1 ORDER BY id ASC', [threadId]);
        return r.rows;
      },
      async touch(threadId, t, unreadInc) {
        await pool.query('UPDATE threads SET last_at = $1, unread = unread + $2 WHERE id = $3', [t, unreadInc, threadId]);
      },
      async markRead(id) {
        await pool.query('UPDATE threads SET unread = 0 WHERE id = $1', [id]);
      },
      async deleteThread(id) {
        await pool.query('DELETE FROM messages WHERE thread_id = $1', [id]);
        await pool.query('DELETE FROM threads WHERE id = $1', [id]);
      },
      async unreadTotal() {
        const r = await pool.query('SELECT COALESCE(SUM(unread),0)::int AS n FROM threads');
        return r.rows[0].n;
      },
      async close() {
        await pool.end();
      },
    };
  }

  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(DATA_DIR, 'messages.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS threads (
      id         TEXT PRIMARY KEY,
      name       TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_at    INTEGER NOT NULL,
      unread     INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS messages (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      thread_id  TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      sender     TEXT NOT NULL CHECK (sender IN ('guest','owner')),
      body       TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(thread_id, id);
  `);
  const s = {
    addThread: db.prepare('INSERT INTO threads (id, name, created_at, last_at, unread) VALUES (?, ?, ?, ?, 0)'),
    getThread: db.prepare('SELECT * FROM threads WHERE id = ?'),
    listThreads: db.prepare(`
      SELECT t.*,
        (SELECT COUNT(*) FROM messages m WHERE m.thread_id = t.id) AS count,
        (SELECT body   FROM messages m WHERE m.thread_id = t.id ORDER BY m.id DESC LIMIT 1) AS preview,
        (SELECT sender FROM messages m WHERE m.thread_id = t.id ORDER BY m.id DESC LIMIT 1) AS preview_sender
      FROM threads t ORDER BY t.last_at DESC`),
    addMessage: db.prepare('INSERT INTO messages (thread_id, sender, body, created_at) VALUES (?, ?, ?, ?)'),
    listMessages: db.prepare('SELECT id, sender, body, created_at FROM messages WHERE thread_id = ? ORDER BY id ASC'),
    touch: db.prepare('UPDATE threads SET last_at = ?, unread = unread + ? WHERE id = ?'),
    markRead: db.prepare('UPDATE threads SET unread = 0 WHERE id = ?'),
    deleteThread: db.prepare('DELETE FROM threads WHERE id = ?'),
    unreadTotal: db.prepare('SELECT COALESCE(SUM(unread),0) AS n FROM threads'),
  };
  db.exec('PRAGMA foreign_keys = ON');
  console.log('store: sqlite ' + path.join(DATA_DIR, 'messages.db'));
  return {
    kind: 'sqlite',
    async addThread(id, name, t) { s.addThread.run(id, name, t, t); },
    async getThread(id) { return s.getThread.get(id) || null; },
    async listThreads() { return s.listThreads.all(); },
    async addMessage(id, sender, body, t) { s.addMessage.run(id, sender, body, t); },
    async listMessages(id) { return s.listMessages.all(id); },
    async touch(id, t, inc) { s.touch.run(t, inc, id); },
    async markRead(id) { s.markRead.run(id); },
    async deleteThread(id) { s.deleteThread.run(id); },
    async unreadTotal() { return s.unreadTotal.get().n; },
    async close() { db.close(); },
  };
}

// ------------------------------------------------------------------- sse ---
/** @type {Set<{res: http.ServerResponse, thread?: string, admin: boolean}>} */
const clients = new Set();

function sseSend(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function broadcast(event, data, match = () => true) {
  for (const c of clients) {
    if (!match(c)) continue;
    try {
      sseSend(c.res, event, data);
    } catch {
      clients.delete(c);
    }
  }
}

setInterval(() => {
  for (const c of clients) {
    try {
      c.res.write(': ping\n\n');
    } catch {
      clients.delete(c);
    }
  }
}, 25000).unref();

// ---------------------------------------------------------------- helpers ---
function send(res, status, body, headers = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  res.writeHead(status, {
    'Content-Length': buf.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(buf);
}

function json(res, status, data) {
  send(res, status, JSON.stringify(data), { 'Content-Type': 'application/json; charset=utf-8' });
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie;
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

const adminToken = () => crypto.createHmac('sha256', SECRET).update('admin-v1').digest('hex');

function isAdmin(req) {
  const c = parseCookies(req).admin;
  if (!c) return false;
  const a = Buffer.from(c);
  const b = Buffer.from(adminToken());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (ch) => {
      size += ch.length;
      if (size > limit) {
        reject(new Error('too large'));
        req.destroy();
        return;
      }
      chunks.push(ch);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('bad json'));
      }
    });
    req.on('error', reject);
  });
}

const buckets = new Map();
function limited(ip, key, max, windowMs) {
  const id = ip + '|' + key;
  const t = now();
  const arr = (buckets.get(id) || []).filter((x) => t - x < windowMs);
  if (arr.length >= max) {
    buckets.set(id, arr);
    return true;
  }
  arr.push(t);
  buckets.set(id, arr);
  return false;
}
setInterval(() => {
  const t = now();
  for (const [k, arr] of buckets) {
    const keep = arr.filter((x) => t - x < 3600_000);
    if (keep.length) buckets.set(k, keep);
    else buckets.delete(k);
  }
}, 10 * 60_000).unref();

const clientIp = (req) =>
  String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.socket.remoteAddress || '')
    .split(',')[0]
    .trim();

// ---------------------------------------------------------------- statics ---
const PUBLIC_DIR = path.join(__dirname, 'public');
const INDEX_TMPL = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const renderIndex = () =>
  INDEX_TMPL.replaceAll('%%TITLE%%', escHtml(SITE_TITLE)).replaceAll('%%DESC%%', escHtml(OWNER_TAGLINE));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
};

function serveStatic(res, urlPath) {
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  if (rel === 'index.html') {
    return send(res, 200, renderIndex(), { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  }
  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, 'Forbidden');
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
    const ext = path.extname(file).toLowerCase();
    const cache = ext === '.html' ? 'no-store' : 'public, max-age=300';
    send(res, 200, buf, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': cache });
  });
}

// ------------------------------------------------------------------- main ---
async function main() {
  const store = await createStore();

  async function threadPayload(id) {
    const t = await store.getThread(id);
    if (!t) return null;
    const msgs = await store.listMessages(id);
    return {
      id: t.id,
      name: t.name,
      created_at: Number(t.created_at),
      last_at: Number(t.last_at),
      messages: msgs.map((m) => ({ id: Number(m.id), sender: m.sender, body: m.body, at: Number(m.created_at) })),
    };
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    const ip = clientIp(req);

    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');

    try {
      if (p.startsWith('/api/')) return await api(req, res, url, ip);
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
      if (p === '/admin') return serveStatic(res, '/index.html');
      return serveStatic(res, p);
    } catch (err) {
      if (err && err.message === 'too large') return send(res, 413, 'Too large');
      if (err && err.message === 'bad json') return json(res, 400, { error: 'Bad request' });
      console.error(err);
      if (!res.headersSent) send(res, 500, 'Something went wrong');
      else res.end();
    }
  });

  async function api(req, res, url, ip) {
    const p = url.pathname;
    const m = req.method;

    if (p === '/api/config' && m === 'GET') {
      return json(res, 200, {
        ownerName: OWNER_NAME,
        tagline: OWNER_TAGLINE,
        avatar: OWNER_AVATAR,
        title: SITE_TITLE,
        admin: isAdmin(req),
      });
    }

    if (p === '/api/health' && m === 'GET') {
      return json(res, 200, { ok: true, store: store.kind });
    }

    // ---- guest: start a conversation
    if (p === '/api/threads' && m === 'POST') {
      if (limited(ip, 'new-thread', 8, 10 * 60_000)) return json(res, 429, { error: 'Too many messages. Take a breath and try again in a few minutes.' });
      const body = await readBody(req);
      if (body.hp) return json(res, 200, { id: crypto.randomBytes(16).toString('hex'), spam: true }); // honeypot
      const name = clip(body.name, 60) || 'Anonymous';
      const text = clip(body.body, 4000);
      if (!text) return json(res, 400, { error: 'Write a message first.' });
      const id = crypto.randomBytes(16).toString('hex');
      const t = now();
      await store.addThread(id, name, t);
      await store.addMessage(id, 'guest', text, t);
      await store.touch(id, t, 1);
      broadcast('threads', { id }, (c) => c.admin);
      return json(res, 201, { id, thread: await threadPayload(id) });
    }

    // ---- thread read (guest with id, or admin)
    const threadMatch = p.match(/^\/api\/threads\/([a-f0-9]{32})$/);
    if (threadMatch) {
      if (m === 'GET') {
        const payload = await threadPayload(threadMatch[1]);
        if (!payload) return json(res, 404, { error: 'Conversation not found.' });
        return json(res, 200, payload);
      }
      if (m === 'DELETE' && isAdmin(req)) {
        await store.deleteThread(threadMatch[1]);
        broadcast('threads', { id: threadMatch[1], deleted: true }, (c) => c.admin);
        return json(res, 200, { ok: true });
      }
    }

    // ---- thread post
    const postMatch = p.match(/^\/api\/threads\/([a-f0-9]{32})\/messages$/);
    if (postMatch && m === 'POST') {
      const id = postMatch[1];
      const thread = await store.getThread(id);
      if (!thread) return json(res, 404, { error: 'Conversation not found.' });
      const admin = isAdmin(req);
      if (limited(ip, 'send-' + id, admin ? 60 : 20, 60_000)) return json(res, 429, { error: 'Slow down a little.' });
      const body = await readBody(req);
      const text = clip(body.body, 4000);
      if (!text) return json(res, 400, { error: 'Write something first.' });
      const sender = admin ? 'owner' : 'guest';
      const t = now();
      await store.addMessage(id, sender, text, t);
      await store.touch(id, t, sender === 'guest' ? 1 : 0);
      if (sender === 'owner') await store.markRead(id);
      broadcast('message', { thread: id }, (c) => c.admin || c.thread === id);
      return json(res, 201, { ok: true });
    }

    // ---- live updates (SSE)
    if (p === '/api/stream' && m === 'GET') {
      const admin = isAdmin(req);
      const thread = url.searchParams.get('thread');
      if (!admin && !(thread && /^[a-f0-9]{32}$/.test(thread))) return send(res, 403, 'Forbidden');
      const t = await store.getThread(thread || '');
      if (!admin && !t) return send(res, 404, 'Not found');
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write('retry: 3000\n\n');
      const client = { res, thread: admin ? undefined : thread, admin };
      clients.add(client);
      sseSend(res, 'hello', { ok: true });
      req.on('close', () => clients.delete(client));
      return undefined;
    }

    // ---- admin: login / logout
    if (p === '/api/admin/login' && m === 'POST') {
      if (limited(ip, 'login', 10, 10 * 60_000)) return json(res, 429, { error: 'Too many attempts. Try again later.' });
      const body = await readBody(req);
      const pass = typeof body.pass === 'string' ? body.pass : '';
      const a = crypto.createHash('sha256').update(pass).digest();
      const b = crypto.createHash('sha256').update(ADMIN_PASS).digest();
      if (!crypto.timingSafeEqual(a, b)) return json(res, 401, { error: 'Wrong passcode.' });
      res.setHeader(
        'Set-Cookie',
        `admin=${adminToken()}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}${url.protocol === 'https:' ? '; Secure' : ''}`
      );
      return json(res, 200, { ok: true });
    }
    if (p === '/api/admin/logout' && m === 'POST') {
      res.setHeader('Set-Cookie', 'admin=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
      return json(res, 200, { ok: true });
    }

    // ---- everything below needs the owner
    if (p.startsWith('/api/admin/')) {
      if (!isAdmin(req)) return json(res, 401, { error: 'Sign in first.' });

      if (p === '/api/admin/threads' && m === 'GET') {
        const rows = await store.listThreads();
        return json(res, 200, {
          threads: rows.map((t) => ({
            id: t.id,
            name: t.name,
            created_at: Number(t.created_at),
            last_at: Number(t.last_at),
            unread: Number(t.unread),
            count: Number(t.count),
            preview: t.preview,
            preview_sender: t.preview_sender,
          })),
          unread: await store.unreadTotal(),
          passcode: !process.env.ADMIN_PASS,
        });
      }

      const sid = p.match(/^\/api\/admin\/threads\/([a-f0-9]{32})\/?([a-z]*)$/);
      if (sid) {
        const id = sid[1];
        if (sid[2] === 'read' && m === 'POST') {
          await store.markRead(id);
          broadcast('read', { id }, (c) => c.admin);
          return json(res, 200, { ok: true });
        }
        if (!sid[2] && m === 'DELETE') {
          await store.deleteThread(id);
          broadcast('threads', { id, deleted: true }, (c) => c.admin);
          return json(res, 200, { ok: true });
        }
        if (!sid[2] && m === 'GET') {
          const payload = await threadPayload(id);
          if (!payload) return json(res, 404, { error: 'Conversation not found.' });
          await store.markRead(id);
          return json(res, 200, payload);
        }
      }
      return json(res, 404, { error: 'Not found' });
    }

    return json(res, 404, { error: 'Not found' });
  }

  server.listen(PORT, HOST, () => {
    console.log(`\n  msgme is running`);
    console.log(`  public page : http://localhost:${PORT}/`);
    console.log(`  your inbox  : http://localhost:${PORT}/admin`);
    console.log(`  passcode    : ${process.env.ADMIN_PASS ? '(from ADMIN_PASS)' : ADMIN_PASS}`);
    if (!process.env.ADMIN_PASS) console.log(`                (saved in ${PASS_FILE})`);
    console.log('');
  });

  const shutdown = async () => {
    server.close();
    try {
      await store.close();
    } catch {}
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err) => {
  console.error('Failed to start:', err);
  process.exit(1);
});
