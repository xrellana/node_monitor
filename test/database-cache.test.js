const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { Database } = require('../models/database');

test('cacheMetrics keeps one latest cache row per server', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'node-monitor-db-'));
  const dbPath = path.join(tmpDir, 'monitor.db');
  const db = new Database(dbPath, { initialize: true, verbose: false });

  try {
    const serverId = await db.addServer('app-1', 'http://127.0.0.1:5000/metrics');

    await db.cacheMetrics(serverId, { cpu: { percent: 10 } });
    await db.cacheMetrics(serverId, { cpu: { percent: 42 } });

    const cached = await db.getCachedMetrics(serverId, 5);
    assert.equal(cached.cpu.percent, 42);

    const rows = await db.all('SELECT server_id, data FROM metrics_cache WHERE server_id = ?', [serverId]);
    assert.equal(rows.length, 1);
  } finally {
    await db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
