import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

async function isPortAvailable(port: number): Promise<boolean> {
  return await new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => {
      srv.close(() => resolve(true));
    });
    srv.listen(port, '127.0.0.1');
  });
}

async function resolveWebPort(preferred = 5173): Promise<number> {
  if (process.env.WEB_PORT) return Number(process.env.WEB_PORT);
  for (let p = preferred; p < preferred + 10; p++) {
    if (await isPortAvailable(p)) return p;
  }
  return preferred;
}

export interface ManagedProcess {
  name: string;
  cwd: string;
  command: string;
  args: string[];
  healthUrl: string;
  env?: Record<string, string>;
  proc?: ChildProcess;
}

export class ClusterManager {
  private readonly procs = new Map<string, ManagedProcess>();
  private readonly baseEnv: Record<string, string>;
  public readonly isComposeMode = process.env.COMPOSE_MODE === 'true';
  public webPort = Number(process.env.WEB_PORT || 5173);

  constructor(
    private readonly rootDir: string,
    extraEnv: Record<string, string> = {}
  ) {
    const keysDir = process.env.DEV_KEYS_DIR || path.join(this.rootDir, '.local-data');
    const devKeys = this.loadOrCreateEphemeralDevKeys(keysDir);
    for (const [k, v] of Object.entries(devKeys)) {
      if (!process.env[k]) process.env[k] = v;
    }
    this.baseEnv = {
      ...(process.env as Record<string, string>),
      INFRA_MODE: process.env.INFRA_MODE || 'local',
      ENABLE_TEST_CONTROLS: 'true',
      ENABLE_DEMO_LOGIN: 'true',
      AUTH_TOKEN_SECRET: process.env.AUTH_TOKEN_SECRET || devKeys.AUTH_TOKEN_SECRET,
      WEBHOOK_HMAC_SECRET: process.env.WEBHOOK_HMAC_SECRET || devKeys.WEBHOOK_HMAC_SECRET,
      DEPT_HMAC_SECRET: process.env.DEPT_HMAC_SECRET || devKeys.DEPT_HMAC_SECRET,
      DOWNLOAD_HMAC_SECRET: process.env.DOWNLOAD_HMAC_SECRET || devKeys.DOWNLOAD_HMAC_SECRET,
      INTERNAL_SERVICE_SECRET: process.env.INTERNAL_SERVICE_SECRET || devKeys.INTERNAL_SERVICE_SECRET,
      LOCAL_INFRA_URL: extraEnv.LOCAL_INFRA_URL || 'http://127.0.0.1:4090',
      ADMISSIONS_URL: extraEnv.ADMISSIONS_URL || 'http://127.0.0.1:4001',
      ALLOCATION_URL: extraEnv.ALLOCATION_URL || 'http://127.0.0.1:4002',
      SCORING_URL: extraEnv.SCORING_URL || 'http://127.0.0.1:4003',
      RESULTS_URL: extraEnv.RESULTS_URL || 'http://127.0.0.1:4004',
      SIMULATORS_URL: extraEnv.SIMULATORS_URL || 'http://127.0.0.1:4005',
      ...extraEnv,
    };
  }

  private loadOrCreateEphemeralDevKeys(dataDir: string): Record<string, string> {
    const keyFile = path.join(dataDir, '.dev-keys.json');
    if (fs.existsSync(keyFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(keyFile, 'utf8')) as Record<string, string>;
        if (parsed.AUTH_TOKEN_SECRET && parsed.INTERNAL_SERVICE_SECRET) {
          return parsed;
        }
      } catch {
        // regenerate cleanly below
      }
    }
    const gen = () => crypto.randomBytes(24).toString('hex');
    const created = {
      AUTH_TOKEN_SECRET: gen(),
      WEBHOOK_HMAC_SECRET: gen(),
      DEPT_HMAC_SECRET: gen(),
      DOWNLOAD_HMAC_SECRET: gen(),
      INTERNAL_SERVICE_SECRET: gen(),
    };
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(keyFile, JSON.stringify(created, null, 2), 'utf8');
    return created;
  }

  async startProcess(spec: ManagedProcess, quiet = true): Promise<void> {
    if (this.isComposeMode) {
      execFileSync('docker', ['compose', 'start', spec.name], { cwd: this.rootDir, stdio: 'ignore' });
      await waitForHealth(spec.healthUrl, 45_000, spec.name);
      return;
    }
    const tsxCli = path.join(this.rootDir, 'node_modules', 'tsx', 'dist', 'cli.mjs');
    const useDirectTsx = spec.command === 'tsx' && fs.existsSync(tsxCli);
    const cmd = useDirectTsx ? process.execPath : spec.command;
    const args = useDirectTsx ? [tsxCli, ...spec.args] : spec.args;
    const child = spawn(cmd, args, {
      cwd: spec.cwd,
      shell: useDirectTsx ? false : process.platform === 'win32',
      stdio: quiet ? 'ignore' : 'inherit',
      env: {
        ...this.baseEnv,
        QUIET_LOGS: quiet ? 'true' : 'false',
        ...(spec.env || {}),
      },
    });
    spec.proc = child;
    this.procs.set(spec.name, spec);
    await waitForHealth(spec.healthUrl, 45_000, spec.name);
  }

  async startCoreCluster(options: { includeWeb?: boolean; quiet?: boolean; dataDir?: string } = {}) {
    if (this.isComposeMode) {
      await Promise.all([
        waitForHealth(`${this.baseEnv.ADMISSIONS_URL}/health`, 45_000, 'admissions-payments'),
        waitForHealth(`${this.baseEnv.ALLOCATION_URL}/health`, 45_000, 'allocation-cards'),
        waitForHealth(`${this.baseEnv.SCORING_URL}/health`, 45_000, 'scans-scoring'),
        waitForHealth(`${this.baseEnv.RESULTS_URL}/health`, 45_000, 'results-reader'),
        waitForHealth(`${this.baseEnv.SIMULATORS_URL}/health`, 45_000, 'simulators'),
      ]);
      return;
    }
    const quiet = options.quiet ?? true;
    const dataEnv = options.dataDir ? { LOCAL_DATA_DIR: options.dataDir } : {};

    await this.startProcess(
      {
        name: 'local-infra',
        cwd: path.join(this.rootDir, 'services/local-infra'),
        command: 'tsx',
        args: ['src/index.ts'],
        healthUrl: `${this.baseEnv.LOCAL_INFRA_URL}/health`,
        env: dataEnv,
      },
      quiet
    );

    await Promise.all([
      this.startProcess(
        {
          name: 'admissions-payments',
          cwd: path.join(this.rootDir, 'services/admissions-payments'),
          command: 'tsx',
          args: ['src/index.ts'],
          healthUrl: `${this.baseEnv.ADMISSIONS_URL}/health`,
          env: dataEnv,
        },
        quiet
      ),
      this.startProcess(
        {
          name: 'allocation-cards',
          cwd: path.join(this.rootDir, 'services/allocation-cards'),
          command: 'tsx',
          args: ['src/index.ts'],
          healthUrl: `${this.baseEnv.ALLOCATION_URL}/health`,
          env: dataEnv,
        },
        quiet
      ),
      this.startProcess(
        {
          name: 'scans-scoring',
          cwd: path.join(this.rootDir, 'services/scans-scoring'),
          command: 'tsx',
          args: ['src/index.ts'],
          healthUrl: `${this.baseEnv.SCORING_URL}/health`,
          env: dataEnv,
        },
        quiet
      ),
      this.startProcess(
        {
          name: 'results-reader',
          cwd: path.join(this.rootDir, 'services/results-reader'),
          command: 'tsx',
          args: ['src/index.ts'],
          healthUrl: `${this.baseEnv.RESULTS_URL}/health`,
          env: dataEnv,
        },
        quiet
      ),
      this.startProcess(
        {
          name: 'simulators',
          cwd: path.join(this.rootDir, 'services/simulators'),
          command: 'tsx',
          args: ['src/index.ts'],
          healthUrl: `${this.baseEnv.SIMULATORS_URL}/health`,
          env: dataEnv,
        },
        quiet
      ),
    ]);

    await Promise.all([
      this.startWorker('cards-worker', { quiet, extraEnv: dataEnv }),
      this.startWorker('scoring-worker', { quiet, extraEnv: dataEnv }),
    ]);

    if (options.includeWeb) {
      this.webPort = await resolveWebPort(5173);
      const viteBin = path.join(this.rootDir, 'node_modules', '.bin', process.platform === 'win32' ? 'vite.cmd' : 'vite');
      await this.startProcess(
        {
          name: 'web',
          cwd: path.join(this.rootDir, 'apps/web'),
          command: fs.existsSync(viteBin) ? viteBin : 'pnpm',
          args: fs.existsSync(viteBin) ? ['--port', String(this.webPort), '--strictPort', '--host'] : ['dev'],
          healthUrl: `http://127.0.0.1:${this.webPort}`,
          env: { WEB_PORT: String(this.webPort) },
        },
        quiet
      );
    }
  }

  async startWorker(
    workerType: 'cards-worker' | 'scoring-worker',
    options: { name?: string; port?: number; quiet?: boolean; extraEnv?: Record<string, string> } = {}
  ) {
    if (this.isComposeMode) {
      execFileSync('docker', ['compose', 'start', workerType], { cwd: this.rootDir, stdio: 'ignore' });
      await new Promise((r) => setTimeout(r, 2000));
      return;
    }
    const name = options.name || workerType;
    const defaultPort = workerType === 'cards-worker' ? 4006 : 4007;
    const port = options.port || defaultPort;
    const portEnvKey = workerType === 'cards-worker' ? 'CARDS_WORKER_PORT' : 'SCORING_WORKER_PORT';
    await this.startProcess(
      {
        name,
        cwd: path.join(this.rootDir, `workers/${workerType}`),
        command: 'tsx',
        args: ['src/index.ts'],
        healthUrl: `http://127.0.0.1:${port}/health`,
        env: {
          [portEnvKey]: String(port),
          WORKER_ID: name,
          ...(options.extraEnv || {}),
        },
      },
      options.quiet ?? true
    );
  }

  async killProcess(name: string): Promise<{ pid: number | undefined; killedAt: string }> {
    if (this.isComposeMode) {
      execFileSync('docker', ['compose', 'kill', '-s', 'SIGKILL', name], { cwd: this.rootDir, stdio: 'ignore' });
      await new Promise((r) => setTimeout(r, 300));
      return { pid: undefined, killedAt: new Date().toISOString() };
    }
    const entry = this.procs.get(name);
    const pid = entry?.proc?.pid;
    if (entry?.proc) {
      if (process.platform === 'win32' && pid) {
        try {
          execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
        } catch {
          // Process may have already exited
        }
      } else {
        entry.proc.kill('SIGKILL');
      }
      this.procs.delete(name);
    }
    await new Promise((r) => setTimeout(r, 250));
    return { pid, killedAt: new Date().toISOString() };
  }

  async stopAll(): Promise<void> {
    if (this.isComposeMode) return;
    const names = Array.from(this.procs.keys()).reverse();
    for (const n of names) {
      await this.killProcess(n);
    }
  }

  async resetAllState(): Promise<void> {
    const calls: Array<Promise<Response>> = [
      fetch(`${this.baseEnv.SIMULATORS_URL}/internal/reset`, { method: 'POST' }),
      fetch(`${this.baseEnv.ADMISSIONS_URL}/internal/test/reset`, { method: 'POST' }),
      fetch(`${this.baseEnv.ALLOCATION_URL}/internal/test/reset`, { method: 'POST' }),
      fetch(`${this.baseEnv.SCORING_URL}/internal/test/reset`, { method: 'POST' }),
      fetch(`${this.baseEnv.RESULTS_URL}/internal/test/reset`, { method: 'POST' }),
    ];
    if (!this.isComposeMode) {
      calls.unshift(
        fetch(`${this.baseEnv.LOCAL_INFRA_URL}/broker/reset`, { method: 'POST' }),
        fetch(`${this.baseEnv.LOCAL_INFRA_URL}/cache/reset`, { method: 'POST' }),
        fetch(`${this.baseEnv.LOCAL_INFRA_URL}/internal/clock/set`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ reset: true }),
        })
      );
    }
    await Promise.all(calls);
  }
}

async function waitForHealth(url: string, timeoutMs: number, name: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (res.ok) return;
    } catch {
      // Retry until ready
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${name} at ${url}`);
}
