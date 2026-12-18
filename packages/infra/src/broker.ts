import crypto from 'node:crypto';
import amqplib from 'amqplib';
import { QUEUE_BINDINGS, type EventEnvelope } from '@pariksha/contracts';

export interface BrokerMessage {
  deliveryId: string;
  queue: string;
  routingKey: string;
  envelope: EventEnvelope;
  attempts: number;
  enqueuedAt: string;
}

export interface QueueStats {
  queue: string;
  readyCount: number;
  inFlightCount: number;
  dlqCount: number;
  oldestAgeMs: number;
}

export interface ConsumeOptions {
  prefetch?: number;
  consumerId?: string;
  maxRetries?: number;
  retryDelayMs?: number;
}

export interface BrokerClient {
  assertTopology(): Promise<void>;
  publish(routingKey: string, envelope: EventEnvelope): Promise<string>;
  consume(
    queue: string,
    handler: (msg: BrokerMessage) => Promise<void>,
    options?: ConsumeOptions
  ): Promise<{ stop: () => Promise<void> }>;
  getQueueStats(queue: string): Promise<QueueStats>;
  close(): Promise<void>;
}

const EXCHANGE_NAME = 'pariksha.events';

export class LocalBrokerClient implements BrokerClient {
  private stopped = false;

  constructor(private readonly infraUrl: string) {}

  async assertTopology(): Promise<void> {
    await fetch(`${this.infraUrl}/broker/topology`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ bindings: QUEUE_BINDINGS }),
    });
  }

  async publish(routingKey: string, envelope: EventEnvelope): Promise<string> {
    const res = await fetch(`${this.infraUrl}/broker/publish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ routingKey, envelope }),
    });
    if (!res.ok) {
      throw new Error(`LocalBroker publish failed (${res.status})`);
    }
    const data = (await res.json()) as { messageId: string };
    return data.messageId;
  }

  async consume(
    queue: string,
    handler: (msg: BrokerMessage) => Promise<void>,
    options: ConsumeOptions = {}
  ): Promise<{ stop: () => Promise<void> }> {
    const prefetch = options.prefetch ?? 1;
    const consumerId = options.consumerId ?? `consumer-${crypto.randomUUID().slice(0, 8)}`;
    const maxRetries = options.maxRetries ?? 4;
    const retryDelayMs = options.retryDelayMs ?? 400;
    let active = true;
    const inFlightIds = new Set<string>();

    const heartbeatTimer = setInterval(async () => {
      if (!active || inFlightIds.size === 0) return;
      try {
        await fetch(`${this.infraUrl}/broker/heartbeat`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ consumerId, deliveryIds: Array.from(inFlightIds) }),
        });
      } catch {
        // Ignore transient network glitch
      }
    }, 600);

    const loop = async () => {
      while (active && !this.stopped) {
        try {
          if (inFlightIds.size >= prefetch) {
            await sleep(80);
            continue;
          }
          const pullCount = Math.max(1, prefetch - inFlightIds.size);
          const res = await fetch(`${this.infraUrl}/broker/pull`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ queue, consumerId, maxMessages: pullCount, leaseMs: 2500 }),
          });
          if (!res.ok) {
            await sleep(300);
            continue;
          }
          const data = (await res.json()) as { messages: BrokerMessage[] };
          if (data.messages.length === 0) {
            await sleep(120);
            continue;
          }

          await Promise.all(
            data.messages.map(async (msg) => {
              inFlightIds.add(msg.deliveryId);
              try {
                await handler(msg);
                await fetch(`${this.infraUrl}/broker/ack`, {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ deliveryId: msg.deliveryId }),
                });
              } catch {
                await fetch(`${this.infraUrl}/broker/nack`, {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({
                    deliveryId: msg.deliveryId,
                    maxRetries,
                    retryDelayMs,
                  }),
                }).catch(() => undefined);
              } finally {
                inFlightIds.delete(msg.deliveryId);
              }
            })
          );
        } catch {
          await sleep(300);
        }
      }
    };

    void loop();

    return {
      stop: async () => {
        active = false;
        clearInterval(heartbeatTimer);
      },
    };
  }

  async getQueueStats(queue: string): Promise<QueueStats> {
    const res = await fetch(`${this.infraUrl}/broker/stats/${encodeURIComponent(queue)}`);
    if (!res.ok) {
      return { queue, readyCount: 0, inFlightCount: 0, dlqCount: 0, oldestAgeMs: 0 };
    }
    return (await res.json()) as QueueStats;
  }

  async close(): Promise<void> {
    this.stopped = true;
  }
}

export class RabbitMqBrokerClient implements BrokerClient {
  private conn: amqplib.ChannelModel | null = null;
  private pubChannel: amqplib.ConfirmChannel | null = null;
  private readonly consumerChannels: amqplib.Channel[] = [];

  constructor(private readonly amqpUrl: string) {}

  private async ensureConn(): Promise<amqplib.ChannelModel> {
    if (!this.conn) {
      this.conn = await amqplib.connect(this.amqpUrl);
    }
    return this.conn;
  }

  private async ensurePubChannel(): Promise<amqplib.ConfirmChannel> {
    if (!this.pubChannel) {
      const conn = await this.ensureConn();
      this.pubChannel = await conn.createConfirmChannel();
    }
    return this.pubChannel;
  }

  async assertTopology(): Promise<void> {
    const ch = await this.ensurePubChannel();
    await ch.assertExchange(EXCHANGE_NAME, 'topic', { durable: true });
    for (const [queue, keys] of Object.entries(QUEUE_BINDINGS)) {
      const dlq = `${queue}.dlq`;
      await ch.assertQueue(dlq, { durable: true });
      await ch.assertQueue(queue, {
        durable: true,
        arguments: {
          'x-dead-letter-exchange': '',
          'x-dead-letter-routing-key': dlq,
        },
      });
      for (const key of keys) {
        await ch.bindQueue(queue, EXCHANGE_NAME, key);
      }
    }
  }

  async publish(routingKey: string, envelope: EventEnvelope): Promise<string> {
    const ch = await this.ensurePubChannel();
    const messageId = `rmq-${envelope.eventId}`;
    const payload = Buffer.from(JSON.stringify({ routingKey, envelope, enqueuedAt: new Date().toISOString() }));
    await new Promise<void>((resolve, reject) => {
      ch.publish(
        EXCHANGE_NAME,
        routingKey,
        payload,
        { persistent: true, messageId, contentType: 'application/json' },
        (err) => (err ? reject(err) : resolve())
      );
    });
    return messageId;
  }

  async consume(
    queue: string,
    handler: (msg: BrokerMessage) => Promise<void>,
    options: ConsumeOptions = {}
  ): Promise<{ stop: () => Promise<void> }> {
    const conn = await this.ensureConn();
    const ch = await conn.createChannel();
    this.consumerChannels.push(ch);
    const prefetch = options.prefetch ?? 1;
    const maxRetries = options.maxRetries ?? 4;
    await ch.prefetch(prefetch);

    const { consumerTag } = await ch.consume(queue, async (raw) => {
      if (!raw) return;
      try {
        const parsed = JSON.parse(raw.content.toString('utf8')) as {
          routingKey: string;
          envelope: EventEnvelope;
          enqueuedAt?: string;
        };
        const headers = (raw.properties.headers || {}) as Record<string, unknown>;
        const attempts = Number(headers['x-retry-count'] ?? 0) + 1;
        await handler({
          deliveryId: raw.properties.messageId || String(raw.fields.deliveryTag),
          queue,
          routingKey: parsed.routingKey || raw.fields.routingKey,
          envelope: parsed.envelope,
          attempts,
          enqueuedAt: parsed.enqueuedAt || new Date().toISOString(),
        });
        ch.ack(raw);
      } catch {
        const headers = (raw.properties.headers || {}) as Record<string, unknown>;
        const retryCount = Number(headers['x-retry-count'] ?? 0);
        if (retryCount + 1 >= maxRetries) {
          ch.nack(raw, false, false); // routes to DLQ
        } else {
          // Republish with incremented retry count after brief delay
          setTimeout(() => {
            ch.sendToQueue(queue, raw.content, {
              persistent: true,
              headers: { ...headers, 'x-retry-count': retryCount + 1 },
            });
            ch.ack(raw);
          }, options.retryDelayMs ?? 400);
        }
      }
    });

    return {
      stop: async () => {
        await ch.cancel(consumerTag).catch(() => undefined);
        await ch.close().catch(() => undefined);
      },
    };
  }

  async getQueueStats(queue: string): Promise<QueueStats> {
    const ch = await this.ensurePubChannel();
    const info = await ch.checkQueue(queue);
    const dlqInfo = await ch.checkQueue(`${queue}.dlq`).catch(() => ({ messageCount: 0 }));
    return {
      queue,
      readyCount: info.messageCount,
      inFlightCount: 0,
      dlqCount: dlqInfo.messageCount,
      oldestAgeMs: 0,
    };
  }

  async close(): Promise<void> {
    for (const ch of this.consumerChannels) {
      await ch.close().catch(() => undefined);
    }
    await this.pubChannel?.close().catch(() => undefined);
    await this.conn?.close().catch(() => undefined);
  }
}

export function createBrokerClient(): BrokerClient {
  if (process.env.INFRA_MODE === 'external') {
    const url = process.env.RABBITMQ_URL || 'amqp://pariksha:pariksha_dev@localhost:5672';
    return new RabbitMqBrokerClient(url);
  }
  const infraUrl = process.env.LOCAL_INFRA_URL || 'http://127.0.0.1:4090';
  return new LocalBrokerClient(infraUrl);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
