import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb } from './db.mjs';
import { seedDatabase } from './seed.mjs';
import { createAppServer } from './app.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.join(__dirname, '..', 'data');
fs.mkdirSync(dataDir, { recursive: true });

const db = createDb();
const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM SiteGuidePackage').get();
if (!countRow || countRow.cnt === 0) {
  seedDatabase(db);
  console.log('Initialized and seeded database.');
}

const PORT = Number(process.env.PORT || 4173);
const server = createAppServer(db);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Workplace Buddy App running at http://localhost:${PORT}`);
  const nets = os.networkInterfaces();
  for (const ifaces of Object.values(nets)) {
    for (const iface of ifaces || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        console.log(`Phone: http://${iface.address}:${PORT}`);
      }
    }
  }
});
