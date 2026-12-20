import { Redis } from 'ioredis';
import { buildServiceUrl } from '@pariksha/contracts';

export interface CacheClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds?: number): Promise<void>;
  del(key: string): Promise<void>;
  delByPrefix(prefix: string): Promise<void>;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

export class LocalCacheClient implements CacheClient {
  constructor(private readonly infraUrl: string) {}

  async get(key: string): Promise<string | null> {
    const res = await fetch(buildServiceUrl(this.infraUrl, `/cache/${encodeURIComponent(key)}`), {
      signal: AbortSignal.timeout(1500),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`LocalCache GET error ${res.status}`);
    const data = (await res.json()) as { value: string | null };
    return data.value;
  }

  async set(key: string, value: string, ttlSeconds = 300): Promise<void> {
    const res = await fetch(buildServiceUrl(this.infraUrl, `/cache/${encodeURIComponent(key)}`), {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ value, ttlSeconds }),
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) throw new Error(`LocalCache SET error ${res.status}`);
  }

  async del(key: string): Promise<void> {
    await fetch(buildServiceUrl(this.infraUrl, `/cache/${encodeURIComponent(key)}`), {
      method: 'DELETE',
    });
  }

  async delByPrefix(prefix: string): Promise<void> {
    await fetch(buildServiceUrl(this.infraUrl, `/cache-prefix/${encodeURIComponent(prefix)}`), {
      method: 'DELETE',
    });
  }

  async ping(): Promise<boolean> {
    try {
      const res = await fetch(buildServiceUrl(this.infraUrl, '/health'), { signal: AbortSignal.timeout(800) });
      return res.ok;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {}
}

export class RedisCacheClient implements CacheClient {
  private readonly redis: Redis;

  constructor(redisUrl: string) {
    this.redis = new Redis(redisUrl, { maxRetriesPerRequest: 2 });
  }

  async get(key: string): Promise<string | null> {
    return this.redis.get(key);
  }

  async set(key: string, value: string, ttlSeconds = 300): Promise<void> {
    await this.redis.set(key, value, 'EX', ttlSeconds);
  }

  async del(key: string): Promise<void> {
    await this.redis.del(key);
  }

  async delByPrefix(prefix: string): Promise<void> {
    const keys = await this.redis.keys(`${prefix}*`);
    if (keys.length > 0) {
      await this.redis.del(...keys);
    }
  }

  async ping(): Promise<boolean> {
    try {
      const res = await this.redis.ping();
      return res === 'PONG';
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.redis.quit();
  }
}

export function createCacheClient(): CacheClient {
  if (process.env.INFRA_MODE === 'external') {
    return new RedisCacheClient(process.env.REDIS_URL || 'redis://localhost:6379');
  }
  return new LocalCacheClient(process.env.LOCAL_INFRA_URL || 'http://127.0.0.1:4090');
}
