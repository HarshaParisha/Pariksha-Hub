import { describe, expect, it, afterEach } from 'vitest';
import type { NextFunction, Request, Response } from 'express';
import {
  signScopedDownloadToken,
  verifyScopedDownloadToken,
} from '@pariksha/contracts';
import {
  handleRabbitMqDeliveryFailure,
  requireDemoLogin,
  requireInternalAuth,
} from '@pariksha/infra';

describe('RabbitMQ retry durability and demo/internal security guards', () => {
  const prevDemo = process.env.ENABLE_DEMO_LOGIN;
  const prevSecret = process.env.INTERNAL_SERVICE_SECRET;

  afterEach(() => {
    process.env.ENABLE_DEMO_LOGIN = prevDemo;
    process.env.INTERNAL_SERVICE_SECRET = prevSecret;
  });

  it('does not ack original delivery until RabbitMQ publisher confirms the retry publish', async () => {
    const events: string[] = [];
    const raw = { content: Buffer.from('job-payload'), properties: { headers: {} } };

    const outcome = await handleRabbitMqDeliveryFailure({
      queue: 'cards.generate',
      raw,
      retryCount: 0,
      maxRetries: 4,
      retryDelayMs: 250,
      publishRetryConfirmed: async (retryQueue, _content, props) => {
        expect(retryQueue).toBe('cards.generate.retry');
        expect(props.persistent).toBe(true);
        expect(props.headers['x-retry-count']).toBe(1);
        expect(events).toEqual([]); // ack must NOT have run yet!
        events.push('retry_confirmed');
      },
      ack: () => {
        events.push('acked');
      },
      nack: () => {
        events.push('nacked');
      },
    });

    expect(outcome).toBe('retried');
    expect(events).toEqual(['retry_confirmed', 'acked']);
  });

  it('requeues instead of acking if RabbitMQ retry confirm fails/disconnects mid-retry', async () => {
    let acked = false;
    let nackRequeue: boolean | null = null;
    const raw = { content: Buffer.from('job-payload'), properties: { headers: {} } };

    const outcome = await handleRabbitMqDeliveryFailure({
      queue: 'scoring.compute',
      raw,
      retryCount: 1,
      maxRetries: 4,
      retryDelayMs: 250,
      publishRetryConfirmed: async () => {
        throw new Error('Broker channel closed before confirm');
      },
      ack: () => {
        acked = true;
      },
      nack: (_m, requeue) => {
        nackRequeue = requeue;
      },
    });

    expect(outcome).toBe('requeued');
    expect(acked).toBe(false);
    expect(nackRequeue).toBe(true);
  });

  it('dead-letters message once maxRetries is reached', async () => {
    let nackRequeue: boolean | null = null;
    const raw = { content: Buffer.from('job-payload'), properties: { headers: {} } };

    const outcome = await handleRabbitMqDeliveryFailure({
      queue: 'cards.generate',
      raw,
      retryCount: 3,
      maxRetries: 4,
      retryDelayMs: 250,
      publishRetryConfirmed: async () => {
        throw new Error('Should not publish retry');
      },
      ack: () => {},
      nack: (_m, requeue) => {
        nackRequeue = requeue;
      },
    });

    expect(outcome).toBe('dlq');
    expect(nackRequeue).toBe(false);
  });

  it('enforces scoped short-lived admit card download tokens', () => {
    const valid = signScopedDownloadToken('CAND-1001', 'CARD_PDF', 60);
    expect(verifyScopedDownloadToken(valid, 'CAND-1001', 'CARD_PDF')).toBe(true);
    expect(verifyScopedDownloadToken(valid, 'CAND-1002', 'CARD_PDF')).toBe(false);
    expect(verifyScopedDownloadToken(valid, 'CAND-1001', 'OTHER')).toBe(false);

    const expired = signScopedDownloadToken('CAND-1001', 'CARD_PDF', -10);
    expect(verifyScopedDownloadToken(expired, 'CAND-1001', 'CARD_PDF')).toBe(false);
  });

  it('blocks demo login and internal routes when disabled or missing internal key', () => {
    process.env.ENABLE_DEMO_LOGIN = 'false';
    let statusCalled = 0;
    let nextCalled = false;
    const res = {
      status(code: number) {
        statusCalled = code;
        return { json: () => {} };
      },
    } as unknown as Response;
    requireDemoLogin({ correlationId: 'c1' } as Request, res, (() => {
      nextCalled = true;
    }) as NextFunction);
    expect(statusCalled).toBe(404);
    expect(nextCalled).toBe(false);

    process.env.INTERNAL_SERVICE_SECRET = 'top-secret-key';
    statusCalled = 0;
    nextCalled = false;
    requireInternalAuth(
      { correlationId: 'c2', header: () => 'wrong-key' } as unknown as Request,
      res,
      (() => {
        nextCalled = true;
      }) as NextFunction
    );
    expect(statusCalled).toBe(401);
    expect(nextCalled).toBe(false);

    nextCalled = false;
    requireInternalAuth(
      { correlationId: 'c3', header: (k: string) => (k === 'x-internal-service-key' ? 'top-secret-key' : '') } as unknown as Request,
      res,
      (() => {
        nextCalled = true;
      }) as NextFunction
    );
    expect(nextCalled).toBe(true);
  });
});
