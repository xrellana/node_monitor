const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const fs = require('fs');

const DEFAULT_DB_PATH = path.join(__dirname, '..', 'db', 'monitor.db');

function resolveDbPath(dbPath) {
  return dbPath || process.env.DB_PATH || DEFAULT_DB_PATH;
}

function ensureDbDirectory(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
}

function runStatement(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function(err) {
      if (err) reject(err);
      else resolve(this);
    });
  });
}

function getStatement(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row);
    });
  });
}

function allStatement(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve(rows);
    });
  });
}

async function initializeSchema(db) {
  await runStatement(db, 'PRAGMA foreign_keys = ON');

  await runStatement(db, `
    CREATE TABLE IF NOT EXISTS servers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      url TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await runStatement(db, `
    CREATE TABLE IF NOT EXISTS metrics_cache (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      server_id INTEGER NOT NULL,
      data TEXT NOT NULL,
      cached_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (server_id) REFERENCES servers (id) ON DELETE CASCADE
    )
  `);

  await runStatement(db, `
    DELETE FROM metrics_cache
    WHERE id NOT IN (
      SELECT MAX(id)
      FROM metrics_cache
      GROUP BY server_id
    )
  `);

  await runStatement(db, `
    CREATE UNIQUE INDEX IF NOT EXISTS idx_metrics_cache_server_id
    ON metrics_cache(server_id)
  `);

  await runStatement(db, `
    CREATE INDEX IF NOT EXISTS idx_metrics_cache_cached_at
    ON metrics_cache(cached_at)
  `);
}

class Database {
  constructor(dbPath, options = {}) {
    if (dbPath && typeof dbPath === 'object') {
      options = dbPath;
      dbPath = undefined;
    }

    this.dbPath = resolveDbPath(dbPath);
    this.verbose = options.verbose !== false;
    const shouldInitialize = options.initialize !== false;

    ensureDbDirectory(this.dbPath);

    if (this.verbose) {
      console.log('Database path:', this.dbPath);
    }

    this.opened = new Promise((resolve, reject) => {
      this.db = new sqlite3.Database(this.dbPath, (err) => {
        if (err) {
          console.error('Error opening database:', err.message);
          reject(err);
        } else {
          if (this.verbose) {
            console.log('Connected to SQLite database at:', this.dbPath);
          }
          resolve();
        }
      });
    });

    this.ready = this.opened.then(async () => {
      await runStatement(this.db, 'PRAGMA foreign_keys = ON');
      if (shouldInitialize) {
        await initializeSchema(this.db);
      }
    });
  }

  async initialize() {
    await this.opened;
    await initializeSchema(this.db);
  }

  async run(sql, params = []) {
    await this.ready;
    return runStatement(this.db, sql, params);
  }

  async get(sql, params = []) {
    await this.ready;
    return getStatement(this.db, sql, params);
  }

  async all(sql, params = []) {
    await this.ready;
    return allStatement(this.db, sql, params);
  }

  async getAllServers() {
    await this.ready;
    return allStatement(this.db, 'SELECT * FROM servers ORDER BY created_at DESC');
  }

  async getServerById(id) {
    await this.ready;
    return getStatement(this.db, 'SELECT * FROM servers WHERE id = ?', [id]);
  }

  async addServer(name, url) {
    await this.ready;
    const result = await runStatement(
      this.db,
      'INSERT INTO servers (name, url) VALUES (?, ?)',
      [name, url]
    );
    return result.lastID;
  }

  async removeServer(id) {
    await this.ready;
    return new Promise((resolve, reject) => {
      this.db.serialize(() => {
        this.db.run('DELETE FROM metrics_cache WHERE server_id = ?', [id], (cacheErr) => {
          if (cacheErr) {
            reject(cacheErr);
            return;
          }

          this.db.run('DELETE FROM servers WHERE id = ?', [id], function(serverErr) {
            if (serverErr) reject(serverErr);
            else resolve(this.changes);
          });
        });
      });
    });
  }

  async updateServer(id, name, url) {
    await this.ready;
    const result = await runStatement(
      this.db,
      'UPDATE servers SET name = ?, url = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [name, url, id]
    );
    return result.changes;
  }

  async cacheMetrics(serverId, data) {
    await this.ready;
    const result = await runStatement(
      this.db,
      `
        INSERT INTO metrics_cache (server_id, data, cached_at)
        VALUES (?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(server_id) DO UPDATE SET
          data = excluded.data,
          cached_at = CURRENT_TIMESTAMP
      `,
      [serverId, JSON.stringify(data)]
    );
    return result.lastID;
  }

  async getCachedMetrics(serverId, maxAgeMinutes = 5) {
    await this.ready;
    const minutes = Number.isFinite(Number(maxAgeMinutes))
      ? Math.max(0, Number(maxAgeMinutes))
      : 5;

    const row = await getStatement(
      this.db,
      `
        SELECT data FROM metrics_cache
        WHERE server_id = ?
        AND cached_at > datetime('now', ?)
        LIMIT 1
      `,
      [serverId, `-${minutes} minutes`]
    );

    return row ? JSON.parse(row.data) : null;
  }

  async close() {
    try {
      await this.ready;
    } catch (err) {
      // Close still needs to run after a failed open or migration attempt.
    }

    return new Promise((resolve) => {
      this.db.close((err) => {
        if (err) console.error('Error closing database:', err);
        resolve();
      });
    });
  }
}

let defaultDb;

function getDefaultDatabase() {
  if (!defaultDb) {
    defaultDb = new Database();
  }
  return defaultDb;
}

const dbProxy = {
  getAllServers: (...args) => getDefaultDatabase().getAllServers(...args),
  getServerById: (...args) => getDefaultDatabase().getServerById(...args),
  addServer: (...args) => getDefaultDatabase().addServer(...args),
  removeServer: (...args) => getDefaultDatabase().removeServer(...args),
  updateServer: (...args) => getDefaultDatabase().updateServer(...args),
  cacheMetrics: (...args) => getDefaultDatabase().cacheMetrics(...args),
  getCachedMetrics: (...args) => getDefaultDatabase().getCachedMetrics(...args),
  close: async () => {
    if (!defaultDb) return;
    await defaultDb.close();
    defaultDb = null;
  }
};

module.exports = dbProxy;
module.exports.Database = Database;
module.exports.initializeSchema = initializeSchema;
module.exports.resolveDbPath = resolveDbPath;
