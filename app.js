const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');

const app = express();

const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days
const LOG_DIR = path.join(__dirname, 'logs');
const ERROR_LOG = path.join(LOG_DIR, 'pluto-errors.log');
const LOG_LINES_TO_RETURN = 200;

try {
  fs.mkdirSync(LOG_DIR, { recursive: true });
} catch (err) {
  console.error('[log] unable to ensure log directory', err);
}

function writeErrorLog(message) {
  fs.appendFile(ERROR_LOG, `${message}\n`, (err) => {
    if (err) console.error('[log] unable to write error log', err);
  });
}

function logError(err, req) {
  const timestamp = new Date().toISOString();
  const summary = [
    `[${timestamp}] ${req?.method || 'SYS'} ${req?.originalUrl || ''}`.trim(),
    err && err.stack ? err.stack : String(err),
    req && req.body ? `payload: ${JSON.stringify(req.body).slice(0, 2000)}` : '',
  ].filter(Boolean).join('\n');
  writeErrorLog(summary);
}

const DB_NAME = process.env.DB_NAME || 'pluto';
const DB_CONFIG = {
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER || 'pluto',
  password: process.env.DB_PASSWORD || '@l8^LJ#p6!j1',
};

const pool = mysql.createPool({
  ...DB_CONFIG,
  database: DB_NAME,
  waitForConnections: true,
  connectionLimit: 5,
  connectTimeout: 5000,
  timezone: 'Z',
});

let schemaReady = false;
let schemaPromise = null;

async function ensureDatabase() {
  const connection = await mysql.createConnection(DB_CONFIG);
  try {
    await connection.query(
      `CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`,
    );
  } finally {
    await connection.end();
  }
}

async function ensureSchema() {
  if (schemaReady) return;
  if (schemaPromise) return schemaPromise;

  schemaPromise = (async () => {
    try {
      const start = Date.now();
      await ensureDatabase();

      const statements = [
        `CREATE TABLE IF NOT EXISTS users (
          id INT AUTO_INCREMENT PRIMARY KEY,
          username VARCHAR(191) NOT NULL UNIQUE,
          passwordHash VARCHAR(191) NOT NULL,
          createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;`,
        `CREATE TABLE IF NOT EXISTS sessions (
          id INT AUTO_INCREMENT PRIMARY KEY,
          userId INT NOT NULL,
          tokenHash CHAR(64) NOT NULL UNIQUE,
          expiresAt DATETIME NOT NULL,
          createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          INDEX idx_user (userId),
          FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;`,
        `CREATE TABLE IF NOT EXISTS tasks (
          id INT AUTO_INCREMENT PRIMARY KEY,
          ownerId INT NOT NULL,
          title VARCHAR(255) NOT NULL,
          description TEXT NULL,
          status ENUM('UPCOMING','COMPLETED','CANCELED') NOT NULL DEFAULT 'UPCOMING',
          dueAt DATETIME NULL,
          createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          INDEX idx_owner (ownerId),
          INDEX idx_due (dueAt),
          INDEX idx_status (status),
          FOREIGN KEY (ownerId) REFERENCES users(id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;`,
        `CREATE TABLE IF NOT EXISTS task_collaborators (
          id INT AUTO_INCREMENT PRIMARY KEY,
          taskId INT NOT NULL,
          userId INT NOT NULL,
          role ENUM('EDITOR','VIEWER') NOT NULL DEFAULT 'EDITOR',
          createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          UNIQUE KEY uniq_task_user (taskId, userId),
          INDEX idx_user (userId),
          FOREIGN KEY (taskId) REFERENCES tasks(id) ON DELETE CASCADE,
          FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;`,
        `CREATE TABLE IF NOT EXISTS task_notes (
          id INT AUTO_INCREMENT PRIMARY KEY,
          taskId INT NOT NULL,
          authorId INT NOT NULL,
          body TEXT NOT NULL,
          createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          INDEX idx_task (taskId),
          INDEX idx_author (authorId),
          FOREIGN KEY (taskId) REFERENCES tasks(id) ON DELETE CASCADE,
          FOREIGN KEY (authorId) REFERENCES users(id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;`,
      ];

      for (const statement of statements) {
        await pool.query(statement);
      }

      await pool.query('DELETE FROM sessions WHERE expiresAt < UTC_TIMESTAMP()');
      schemaReady = true;
      console.log(`[schema] ready in ${Date.now() - start}ms`);
    } catch (err) {
      schemaReady = false;
      throw err;
    } finally {
      schemaPromise = null;
    }
  })();

  return schemaPromise;
}

app.use(express.json({ limit: '1mb' }));

app.use(async (req, res, next) => {
  try {
    await ensureSchema();
    next();
  } catch (err) {
    next(err);
  }
});
app.use('/assets', express.static(path.join(__dirname, 'assets'), {
  fallthrough: false,
  setHeaders(res) {
    res.setHeader('Cache-Control', 'public, max-age=60');
  },
}));

const listeners = new Map();

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function readCookie(req, name) {
  const cookie = req.headers.cookie;
  if (!cookie) return null;
  const parts = cookie.split(';');
  for (const part of parts) {
    const [k, v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v || '');
  }
  return null;
}

function sessionCookie(token, maxAgeSeconds = SESSION_TTL_SECONDS) {
  const attrs = [
    `session=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
  ];
  if (maxAgeSeconds > 0) attrs.push(`Max-Age=${maxAgeSeconds}`);
  else attrs.push('Max-Age=0');
  return attrs.join('; ');
}

async function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(token);
  const [result] = await pool.execute(
    'INSERT INTO sessions (userId, tokenHash, expiresAt) VALUES (?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? SECOND))',
    [userId, tokenHash, SESSION_TTL_SECONDS],
  );
  return { token, sessionId: result.insertId };
}

async function deleteSessionByToken(token) {
  if (!token) return;
  const tokenHash = hashToken(token);
  await pool.execute('DELETE FROM sessions WHERE tokenHash=?', [tokenHash]);
}

async function attachUser(req, res, next) {
  try {
    const token = readCookie(req, 'session');
    if (!token) return next();
    const tokenHash = hashToken(token);
    const [rows] = await pool.execute(
      `SELECT s.id AS sessionId, s.userId, s.expiresAt, u.username
       FROM sessions s
       JOIN users u ON u.id = s.userId
       WHERE s.tokenHash=? AND s.expiresAt > UTC_TIMESTAMP()
       LIMIT 1`,
      [tokenHash],
    );
    if (rows.length) {
      req.session = { id: rows[0].sessionId, token };
      req.user = { id: rows[0].userId, username: rows[0].username };
    } else {
      res.setHeader('Set-Cookie', sessionCookie('', 0));
    }
    next();
  } catch (err) {
    next(err);
  }
}
app.use(attachUser);

function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Authentication required.' });
  next();
}

function decorateDate(value) {
  if (!value) return null;
  const date = new Date(value + 'Z');
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function normalizeDateInput(value) {
  if (!value) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  const date = new Date(`${trimmed}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return null;
  return `${trimmed} 00:00:00`;
}

async function fetchTasksForUser(userId) {
  const [taskRows] = await pool.execute(
    `SELECT DISTINCT t.*, u.username AS ownerName
     FROM tasks t
     JOIN users u ON u.id = t.ownerId
     LEFT JOIN task_collaborators c ON c.taskId = t.id
     WHERE t.ownerId=? OR c.userId=?
     ORDER BY (t.dueAt IS NULL), t.dueAt ASC, t.createdAt DESC`,
    [userId, userId],
  );

  if (!taskRows.length) return [];

  const taskIds = taskRows.map((row) => row.id);

  const [collaboratorRows] = await pool.query(
    `SELECT c.taskId, u.id, u.username, c.role
     FROM task_collaborators c
     JOIN users u ON u.id = c.userId
     WHERE c.taskId IN (?)
     ORDER BY u.username ASC`,
    [taskIds],
  );

  const [noteRows] = await pool.query(
    `SELECT n.id, n.taskId, n.body, n.createdAt, u.username AS authorName, u.id AS authorId
     FROM task_notes n
     JOIN users u ON u.id = n.authorId
     WHERE n.taskId IN (?)
     ORDER BY n.createdAt ASC`,
    [taskIds],
  );

  const collaboratorsByTask = new Map();
  for (const row of collaboratorRows) {
    if (!collaboratorsByTask.has(row.taskId)) collaboratorsByTask.set(row.taskId, []);
    collaboratorsByTask.get(row.taskId).push({
      id: row.id,
      username: row.username,
      role: row.role,
    });
  }

  const notesByTask = new Map();
  for (const row of noteRows) {
    if (!notesByTask.has(row.taskId)) notesByTask.set(row.taskId, []);
    notesByTask.get(row.taskId).push({
      id: row.id,
      body: row.body,
      author: { id: row.authorId, username: row.authorName },
      createdAt: decorateDate(row.createdAt),
    });
  }

  return taskRows.map((row) => {
    const dueAt = decorateDate(row.dueAt);
    const createdAt = decorateDate(row.createdAt);
    const updatedAt = decorateDate(row.updatedAt);
    const status = row.status;
    const terminal = status === 'COMPLETED' || status === 'CANCELED';
    const overdue = !terminal && dueAt && new Date(dueAt) < new Date();
    return {
      id: row.id,
      owner: { id: row.ownerId, username: row.ownerName },
      title: row.title,
      description: row.description,
      status,
      dueAt,
      createdAt,
      updatedAt,
      computedStatus: terminal ? status : (overdue ? 'OVERDUE' : 'UPCOMING'),
      collaborators: collaboratorsByTask.get(row.id) || [],
      notes: notesByTask.get(row.id) || [],
    };
  });
}

async function taskStakeholders(taskId) {
  const [rows] = await pool.execute('SELECT ownerId FROM tasks WHERE id=?', [taskId]);
  if (!rows.length) return [];
  const ownerId = rows[0].ownerId;
  const [collabs] = await pool.execute('SELECT userId FROM task_collaborators WHERE taskId=?', [taskId]);
  const ids = new Set([ownerId]);
  for (const c of collabs) ids.add(c.userId);
  return Array.from(ids);
}

function notifyUsers(userIds, payload) {
  const data = `data: ${JSON.stringify(payload)}\n\n`;
  const sentTo = new Set();
  for (const userId of userIds) {
    const listenersForUser = listeners.get(userId);
    if (!listenersForUser) continue;
    for (const res of listenersForUser) {
      if (sentTo.has(res)) continue;
      if (res.writableEnded) {
        listenersForUser.delete(res);
        continue;
      }
      try {
        res.write(data);
        sentTo.add(res);
      } catch (err) {
        console.error('[sse] failed to push update', err);
        listenersForUser.delete(res);
        logError(err);
      }
    }
    if (!listenersForUser.size) listeners.delete(userId);
  }
}

app.get('/api/events', requireAuth, (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
  });
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  res.write(': connected\n\n');

  const userId = req.user.id;
  if (!listeners.has(userId)) listeners.set(userId, new Set());
  listeners.get(userId).add(res);

  const keepAlive = setInterval(() => {
    if (res.writableEnded) return;
    try {
      res.write(': heartbeat\n\n');
    } catch (err) {
      console.error('[sse] heartbeat failed', err);
      logError(err);
      clearInterval(keepAlive);
      res.end();
    }
  }, 25000);

  req.on('close', () => {
    clearInterval(keepAlive);
    const set = listeners.get(userId);
    if (set) {
      set.delete(res);
      if (!set.size) listeners.delete(userId);
    }
  });

  notifyUsers([userId], { type: 'sync' });
});

app.post('/api/auth/signup', async (req, res, next) => {
  try {
    const { username, password } = req.body || {};
    const cleanedUsername = (username || '').trim();
    if (!cleanedUsername || cleanedUsername.length < 3) {
      return res.status(400).json({ error: 'Username must be at least 3 characters.' });
    }
    if (!password || String(password).length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }
    const normalized = cleanedUsername.toLowerCase();

    const [existing] = await pool.execute('SELECT id FROM users WHERE LOWER(username)=? LIMIT 1', [normalized]);
    if (existing.length) {
      return res.status(409).json({ error: 'Username already taken.' });
    }

    const passwordHash = await bcrypt.hash(String(password), 12);
    const [result] = await pool.execute('INSERT INTO users (username, passwordHash) VALUES (?, ?)', [cleanedUsername, passwordHash]);
    const user = { id: result.insertId, username: cleanedUsername };
    const { token } = await createSession(user.id);
    res.setHeader('Set-Cookie', sessionCookie(token));
    res.status(201).json({ user });
  } catch (err) {
    next(err);
  }
});

app.post('/api/auth/login', async (req, res, next) => {
  try {
    const { username, password } = req.body || {};
    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password are required.' });
    }
    const cleanedUsername = String(username).trim();
    const [rows] = await pool.execute('SELECT * FROM users WHERE LOWER(username)=? LIMIT 1', [cleanedUsername.toLowerCase()]);
    if (!rows.length) return res.status(401).json({ error: 'Invalid credentials.' });
    const user = rows[0];
    const ok = await bcrypt.compare(String(password), user.passwordHash);
    if (!ok) return res.status(401).json({ error: 'Invalid credentials.' });
    const { token } = await createSession(user.id);
    res.setHeader('Set-Cookie', sessionCookie(token));
    res.json({ user: { id: user.id, username: user.username } });
  } catch (err) {
    next(err);
  }
});

app.post('/api/auth/logout', requireAuth, async (req, res, next) => {
  try {
    const token = readCookie(req, 'session');
    await deleteSessionByToken(token);
    res.setHeader('Set-Cookie', sessionCookie('', 0));
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

app.get('/api/auth/me', (req, res) => {
  if (!req.user) return res.json({ user: null });
  res.json({ user: req.user });
});

app.get('/api/tasks', requireAuth, async (req, res, next) => {
  try {
    const tasks = await fetchTasksForUser(req.user.id);
    res.json({ tasks });
  } catch (err) {
    next(err);
  }
});

app.post('/api/tasks', requireAuth, async (req, res, next) => {
  try {
    const { title, description, dueAt } = req.body || {};
    if (!title || !String(title).trim()) {
      return res.status(400).json({ error: 'Title is required.' });
    }
    const normalizedDueAt = dueAt ? normalizeDateInput(dueAt) : null;
    if (dueAt && !normalizedDueAt) {
      return res.status(400).json({ error: 'Due date must be formatted as YYYY-MM-DD.' });
    }

    const [result] = await pool.execute(
      'INSERT INTO tasks (ownerId, title, description, dueAt) VALUES (?, ?, ?, ?)',
      [req.user.id, String(title).trim(), description ? String(description).trim() : null, normalizedDueAt],
    );

    const tasks = await fetchTasksForUser(req.user.id);
    res.status(201).json({ taskId: result.insertId, tasks });
    notifyUsers([req.user.id], { type: 'sync' });
  } catch (err) {
    next(err);
  }
});

app.patch('/api/tasks/:id', requireAuth, async (req, res, next) => {
  try {
    const taskId = Number(req.params.id);
    if (!Number.isInteger(taskId) || taskId < 1) {
      return res.status(400).json({ error: 'Invalid task id.' });
    }

    const [rows] = await pool.execute(
      `SELECT t.id FROM tasks t
       LEFT JOIN task_collaborators c ON c.taskId = t.id AND c.userId=?
       WHERE t.id=? AND (t.ownerId=? OR c.userId IS NOT NULL)
       LIMIT 1`,
      [req.user.id, taskId, req.user.id],
    );
    if (!rows.length) return res.status(404).json({ error: 'Task not found.' });

    const updates = [];
    const values = [];
    const { title, description, dueAt, status } = req.body || {};

    if (title !== undefined) {
      if (!String(title).trim()) return res.status(400).json({ error: 'Title cannot be empty.' });
      updates.push('title=?');
      values.push(String(title).trim());
    }
    if (description !== undefined) {
      updates.push('description=?');
      values.push(description ? String(description).trim() : null);
    }
    if (dueAt !== undefined) {
      const normalizedDueAt = dueAt ? normalizeDateInput(dueAt) : null;
      if (dueAt && !normalizedDueAt) return res.status(400).json({ error: 'Due date must be formatted as YYYY-MM-DD.' });
      updates.push('dueAt=?');
      values.push(normalizedDueAt);
    }
    if (status !== undefined) {
      if (!['UPCOMING', 'COMPLETED', 'CANCELED'].includes(status)) {
        return res.status(400).json({ error: 'Invalid status.' });
      }
      updates.push('status=?');
      values.push(status);
    }

    if (!updates.length) {
      return res.status(400).json({ error: 'Nothing to update.' });
    }

    values.push(taskId);
    await pool.execute(`UPDATE tasks SET ${updates.join(', ')} WHERE id=?`, values);

    const stakeholders = await taskStakeholders(taskId);
    notifyUsers(stakeholders, { type: 'sync' });

    const tasks = await fetchTasksForUser(req.user.id);
    res.json({ tasks });
  } catch (err) {
    next(err);
  }
});

app.delete('/api/tasks/:id', requireAuth, async (req, res, next) => {
  try {
    const taskId = Number(req.params.id);
    if (!Number.isInteger(taskId) || taskId < 1) {
      return res.status(400).json({ error: 'Invalid task id.' });
    }

    const [ownerRows] = await pool.execute('SELECT ownerId FROM tasks WHERE id=?', [taskId]);
    if (!ownerRows.length) return res.status(404).json({ error: 'Task not found.' });
    if (ownerRows[0].ownerId !== req.user.id) {
      return res.status(403).json({ error: 'Only the owner can delete this task.' });
    }

    const stakeholders = await taskStakeholders(taskId);
    await pool.execute('DELETE FROM tasks WHERE id=?', [taskId]);

    notifyUsers(stakeholders, { type: 'sync' });
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

app.post('/api/tasks/:id/collaborators', requireAuth, async (req, res, next) => {
  try {
    const taskId = Number(req.params.id);
    const { username } = req.body || {};
    if (!Number.isInteger(taskId) || taskId < 1) {
      return res.status(400).json({ error: 'Invalid task id.' });
    }
    if (!username || !String(username).trim()) {
      return res.status(400).json({ error: 'Username is required.' });
    }

    const [ownerRows] = await pool.execute('SELECT ownerId FROM tasks WHERE id=?', [taskId]);
    if (!ownerRows.length) return res.status(404).json({ error: 'Task not found.' });
    if (ownerRows[0].ownerId !== req.user.id) {
      return res.status(403).json({ error: 'Only the owner can manage collaborators.' });
    }

    const cleanedUsername = String(username).trim();
    const [userRows] = await pool.execute('SELECT id, username FROM users WHERE LOWER(username)=? LIMIT 1', [cleanedUsername.toLowerCase()]);
    if (!userRows.length) return res.status(404).json({ error: 'User not found.' });
    const collaborator = userRows[0];
    if (collaborator.id === req.user.id) {
      return res.status(400).json({ error: 'You already own this task.' });
    }

    await pool.execute(
      'INSERT IGNORE INTO task_collaborators (taskId, userId, role) VALUES (?, ?, ?)',
      [taskId, collaborator.id, 'EDITOR'],
    );

    const stakeholders = await taskStakeholders(taskId);
    notifyUsers(stakeholders, { type: 'sync' });
    res.status(201).json({ added: { id: collaborator.id, username: collaborator.username } });
  } catch (err) {
    next(err);
  }
});

app.delete('/api/tasks/:id/collaborators/:userId', requireAuth, async (req, res, next) => {
  try {
    const taskId = Number(req.params.id);
    const collaboratorId = Number(req.params.userId);
    if (!Number.isInteger(taskId) || taskId < 1) {
      return res.status(400).json({ error: 'Invalid task id.' });
    }
    if (!Number.isInteger(collaboratorId) || collaboratorId < 1) {
      return res.status(400).json({ error: 'Invalid collaborator id.' });
    }

    const [ownerRows] = await pool.execute('SELECT ownerId FROM tasks WHERE id=?', [taskId]);
    if (!ownerRows.length) return res.status(404).json({ error: 'Task not found.' });
    const ownerId = ownerRows[0].ownerId;

    if (req.user.id !== ownerId && req.user.id !== collaboratorId) {
      return res.status(403).json({ error: 'You do not have permission to remove this collaborator.' });
    }

    await pool.execute('DELETE FROM task_collaborators WHERE taskId=? AND userId=?', [taskId, collaboratorId]);
    const stakeholders = await taskStakeholders(taskId);
    notifyUsers(stakeholders, { type: 'sync' });
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

app.post('/api/tasks/:id/notes', requireAuth, async (req, res, next) => {
  try {
    const taskId = Number(req.params.id);
    if (!Number.isInteger(taskId) || taskId < 1) {
      return res.status(400).json({ error: 'Invalid task id.' });
    }
    const { body } = req.body || {};
    if (!body || !String(body).trim()) {
      return res.status(400).json({ error: 'Note cannot be empty.' });
    }

    const [rows] = await pool.execute(
      `SELECT t.id FROM tasks t
       LEFT JOIN task_collaborators c ON c.taskId = t.id AND c.userId=?
       WHERE t.id=? AND (t.ownerId=? OR c.userId IS NOT NULL)
       LIMIT 1`,
      [req.user.id, taskId, req.user.id],
    );
    if (!rows.length) return res.status(404).json({ error: 'Task not found.' });

    await pool.execute('INSERT INTO task_notes (taskId, authorId, body) VALUES (?, ?, ?)', [
      taskId,
      req.user.id,
      String(body).trim(),
    ]);

    const stakeholders = await taskStakeholders(taskId);
    notifyUsers(stakeholders, { type: 'sync' });
    res.status(201).end();
  } catch (err) {
    next(err);
  }
});

app.get('/api/system/error-log', requireAuth, async (req, res, next) => {
  try {
    const raw = await fs.promises.readFile(ERROR_LOG, 'utf8').catch(() => '');
    const lines = raw
      ? raw
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
      : [];
    res.json({
      lines: lines.slice(-LOG_LINES_TO_RETURN),
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});



/* ===== Weather proxy routes (public; no auth) ===== */
app.get('/api/weather', async (req, res, next) => {
  try {
    const lat = Number(req.query.lat);
    const lon = Number(req.query.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      return res.status(400).json({ error: 'lat and lon query params are required.' });
    }
    const url = `https://api.open-meteo.com/v1/forecast` +
      `?latitude=${lat}&longitude=${lon}` +
      `&current_weather=true&hourly=relativehumidity_2m&daily=sunrise,sunset&timezone=auto`;
    const r = await fetch(url, { headers: { Accept: 'application/json' } });
    const text = await r.text();
    res.setHeader('Cache-Control', 'public, max-age=120');
    res.status(r.status).type('application/json').send(text);
  } catch (err) {
    next(err);
  }
});

app.get('/api/geocode/reverse', async (req, res, next) => {
  try {
    const lat = Number(req.query.lat);
    const lon = Number(req.query.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      return res.status(400).json({ error: 'lat and lon query params are required.' });
    }
    const url = `https://geocoding-api.open-meteo.com/v1/reverse?latitude=${lat}&longitude=${lon}&language=en`;
    const r = await fetch(url, { headers: { Accept: 'application/json' } });
    const text = await r.text();
    res.setHeader('Cache-Control', 'public, max-age=86400'); // 1 day
    res.status(r.status).type('application/json').send(text);
  } catch (err) {
    next(err);
  }
});
/* ===== end weather proxy routes ===== */



app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Not found' });
});

app.get('/', (req, res) => {
  const file = path.join(__dirname, 'index.html');
  fs.access(file, fs.constants.R_OK, (err) => {
    if (err) return res.type('html').status(200).send('<!doctype html><title>Pluto</title><p>OK</p>');
    res.sendFile(file);
  });
});

app.use((err, req, res, next) => {
  console.error('[error]', err && (err.stack || err.message || err));
  logError(err, req);
  if (err && (err.code === 'ER_NO_SUCH_TABLE' || err.code === 'ER_BAD_DB_ERROR')) {
    schemaReady = false;
  }
  if (res.headersSent) return next(err);
  res.status(500).json({ error: 'Internal server error' });
});

async function start() {
  try {
    await ensureSchema();
    const port = Number(process.env.PORT) || 3000;
    app.listen(port, '0.0.0.0', () => {
      console.log(`Pluto ready on port ${port}`);
    });
  } catch (err) {
    console.error('[startup] failed to initialise', err);
    process.exit(1);
  }
}

process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason);
  logError(reason);
});
process.on('uncaughtException', (error) => {
  console.error('[uncaughtException]', error);
  logError(error);
});

start();