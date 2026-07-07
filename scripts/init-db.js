const { Database, resolveDbPath } = require('../models/database');

async function main() {
  const dbPath = resolveDbPath();
  const db = new Database(dbPath, { initialize: true });

  try {
    await db.ready;
    console.log(`Database initialized successfully at: ${dbPath}`);
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error('Error initializing database:', err.message);
  process.exitCode = 1;
});
