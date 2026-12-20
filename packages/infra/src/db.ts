import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { drizzle as drizzlePg, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { drizzle as drizzlePglite, type PgliteDatabase } from 'drizzle-orm/pglite';

export type DrizzleDb = NodePgDatabase<Record<string, never>> | PgliteDatabase<Record<string, never>>;

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export interface SqlExecutor {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
}

export interface ServiceDb extends SqlExecutor {
  readonly serviceName: string;
  readonly mode: 'local' | 'external';
  readonly drizzle: DrizzleDb;
  transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T>;
  runMigrations(migrationsDir: string): Promise<string[]>;
  close(): Promise<void>;
}

export async function createServiceDb(options: {
  serviceName: string;
  databaseUrl?: string;
  localDataDir?: string;
}): Promise<ServiceDb> {
  const mode = process.env.INFRA_MODE === 'external' ? 'external' : 'local';

  if (mode === 'external') {
    const connStr = options.databaseUrl || process.env.DATABASE_URL;
    if (!connStr) {
      throw new Error(`DATABASE_URL is required in external mode for ${options.serviceName}`);
    }
    const pool = new pg.Pool({ connectionString: connStr, max: 16 });
    const db = drizzlePg(pool);

    const executor: ServiceDb = {
      serviceName: options.serviceName,
      mode,
      drizzle: db,
      async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
        const res = await pool.query(sql, params);
        return { rows: res.rows as T[], rowCount: res.rowCount ?? res.rows.length };
      },
      async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const txExec: SqlExecutor = {
            async query<R = Record<string, unknown>>(sql: string, params: unknown[] = []) {
              const res = await client.query(sql, params);
              return { rows: res.rows as R[], rowCount: res.rowCount ?? res.rows.length };
            },
          };
          const out = await fn(txExec);
          await client.query('COMMIT');
          return out;
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        } finally {
          client.release();
        }
      },
      async runMigrations(migrationsDir: string): Promise<string[]> {
        return executeMigrations(executor, migrationsDir);
      },
      async close(): Promise<void> {
        await pool.end();
      },
    };
    return executor;
  }

  // Local isolated PostgreSQL engine per service via PGlite (memory:// + atomic tar snapshot on disk)
  const defaultLocalDir = process.env.VERCEL ? '/tmp/pariksha-local-data' : '.local-data';
  const baseDir = options.localDataDir || process.env.LOCAL_DATA_DIR || defaultLocalDir;
  const dbDir = path.resolve(baseDir, 'pg', options.serviceName);
  fs.mkdirSync(dbDir, { recursive: true });
  const snapshotPath = path.join(dbDir, 'pgdata.tar');

  let pglite: PGlite;
  if (fs.existsSync(snapshotPath)) {
    const buf = fs.readFileSync(snapshotPath);
    pglite = await PGlite.create({ loadDataDir: new Blob([buf]) });
  } else {
    pglite = await PGlite.create();
  }
  await pglite.waitReady;
  const db = drizzlePglite(pglite);

  // Serialize transactions on a single PGlite connection to avoid interleaved BEGIN/COMMIT
  let mutex: Promise<void> = Promise.resolve();
  let dirty = false;
  const withLock = async <T>(fn: () => Promise<T>): Promise<T> => {
    const prev = mutex;
    let release!: () => void;
    mutex = new Promise<void>((r) => {
      release = r;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  };

  const persistSnapshot = async () => {
    if (!dirty) return;
    dirty = false;
    await withLock(async () => {
      const blob = await pglite.dumpDataDir('none');
      const buf = Buffer.from(await blob.arrayBuffer());
      const tmpPath = `${snapshotPath}.tmp`;
      fs.writeFileSync(tmpPath, buf);
      fs.renameSync(tmpPath, snapshotPath);
    }).catch(() => undefined);
  };

  const snapshotTimer = setInterval(() => {
    void persistSnapshot();
  }, 15_000);
  snapshotTimer.unref();

  const executor: ServiceDb = {
    serviceName: options.serviceName,
    mode,
    drizzle: db,
    async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
      return withLock(async () => {
        if (/^\s*(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)/i.test(sql)) dirty = true;
        const res = await pglite.query<T>(sql, params);
        return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
      });
    },
    async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return withLock(async () => {
        await pglite.query('BEGIN');
        const txExec: SqlExecutor = {
          async query<R = Record<string, unknown>>(sql: string, params: unknown[] = []) {
            if (/^\s*(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)/i.test(sql)) dirty = true;
            const res = await pglite.query<R>(sql, params);
            return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
          },
        };
        try {
          const out = await fn(txExec);
          await pglite.query('COMMIT');
          return out;
        } catch (err) {
          await pglite.query('ROLLBACK');
          throw err;
        }
      });
    },
    async runMigrations(migrationsDir: string): Promise<string[]> {
      return executeMigrations(executor, migrationsDir);
    },
    async close(): Promise<void> {
      clearInterval(snapshotTimer);
      await persistSnapshot();
      await pglite.close();
    },
  };
  return executor;
}

async function executeMigrations(db: ServiceDb, migrationsDir: string): Promise<string[]> {
  await db.query(`
    CREATE TABLE IF NOT EXISTS _schema_migrations (
      filename TEXT PRIMARY KEY,
      checksum TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  if (!fs.existsSync(migrationsDir)) return [];
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const applied: string[] = [];
  for (const file of files) {
    const content = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    const checksum = crypto.createHash('sha256').update(content).digest('hex');
    const existing = await db.query<{ checksum: string }>(
      `SELECT checksum FROM _schema_migrations WHERE filename = $1`,
      [file]
    );
    if (existing.rows.length > 0) {
      if (existing.rows[0].checksum !== checksum) {
        throw new Error(`Migration checksum mismatch for ${file}`);
      }
      continue;
    }

    // Split on semicolon statement boundaries cleanly for PGlite/pg compatibility
    await db.transaction(async (tx) => {
      const statements = content
        .split(/;\s*(?:\r?\n|$)/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      for (const stmt of statements) {
        await tx.query(stmt);
      }
      await tx.query(
        `INSERT INTO _schema_migrations (filename, checksum) VALUES ($1, $2)`,
        [file, checksum]
      );
    });
    applied.push(file);
  }
  return applied;
}
