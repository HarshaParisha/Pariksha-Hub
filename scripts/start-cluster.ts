import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ClusterManager } from './cluster-manager.js';
import { seedFullDemoFixtures } from './seed-fixtures.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

async function main() {
  const manager = new ClusterManager(rootDir);
  process.stdout.write('Starting ParikshaHub local cluster (services, workers, simulators, web)...\n');
  await manager.startCoreCluster({ includeWeb: true, quiet: false });

  // Seed demo fixtures if applications list is currently empty
  try {
    const res = await fetch('http://127.0.0.1:4004/api/results/status');
    const data = (await res.json()) as { published?: boolean };
    if (!data.published) {
      process.stdout.write('Seeding fictional demo fixtures...\n');
      await seedFullDemoFixtures();
      process.stdout.write('Demo fixtures seeded.\n');
    }
  } catch (err) {
    process.stdout.write(`Seed skipped or failed: ${err instanceof Error ? err.message : String(err)}\n`);
  }

  process.stdout.write('\nParikshaHub is running!\n');
  process.stdout.write(`  Web Portal:          http://localhost:${manager.webPort}\n`);
  process.stdout.write('  Admissions API:      http://127.0.0.1:4001\n');
  process.stdout.write('  Allocation & Cards:  http://127.0.0.1:4002\n');
  process.stdout.write('  Scans & Scoring:     http://127.0.0.1:4003\n');
  process.stdout.write('  Results Reader:      http://127.0.0.1:4004\n');
  process.stdout.write('  Simulators:          http://127.0.0.1:4005\n');
  process.stdout.write('Press Ctrl+C to stop all processes.\n');

  const shutdown = async () => {
    await manager.stopAll();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void main();
