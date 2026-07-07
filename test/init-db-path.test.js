const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

test('init-db initializes the database at DB_PATH when provided', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'node-monitor-init-'));
  const dbPath = path.join(tmpDir, 'custom-monitor.db');

  try {
    const result = spawnSync(process.execPath, ['scripts/init-db.js'], {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env, DB_PATH: dbPath },
      encoding: 'utf8'
    });

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(fs.existsSync(dbPath), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
