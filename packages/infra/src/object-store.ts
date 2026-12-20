import crypto from 'node:crypto';
import { buildServiceUrl } from '@pariksha/contracts';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';

export interface StoredObjectMeta {
  key: string;
  size: number;
  sha256: string;
  contentType: string;
}

export interface ObjectStoreClient {
  putObject(key: string, body: Buffer, contentType?: string): Promise<StoredObjectMeta>;
  getObject(key: string): Promise<{ body: Buffer; contentType: string; sha256: string } | null>;
  headObject(key: string): Promise<StoredObjectMeta | null>;
  deleteObject(key: string): Promise<void>;
}

export class LocalObjectStoreClient implements ObjectStoreClient {
  constructor(private readonly infraUrl: string) {}

  async putObject(
    key: string,
    body: Buffer,
    contentType = 'application/octet-stream'
  ): Promise<StoredObjectMeta> {
    const sha256 = crypto.createHash('sha256').update(body).digest('hex');
    const res = await fetch(buildServiceUrl(this.infraUrl, `/s3/${encodeURIComponent(key)}`), {
      method: 'PUT',
      headers: {
        'content-type': contentType,
        'x-object-sha256': sha256,
      },
      body: new Uint8Array(body),
    });
    if (!res.ok) {
      throw new Error(`LocalObjectStore PUT failed (${res.status}) for ${key}`);
    }
    return { key, size: body.length, sha256, contentType };
  }

  async getObject(
    key: string
  ): Promise<{ body: Buffer; contentType: string; sha256: string } | null> {
    const res = await fetch(buildServiceUrl(this.infraUrl, `/s3/${encodeURIComponent(key)}`));
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`LocalObjectStore GET failed (${res.status}) for ${key}`);
    }
    const arr = await res.arrayBuffer();
    const body = Buffer.from(arr);
    const sha256 =
      res.headers.get('x-object-sha256') || crypto.createHash('sha256').update(body).digest('hex');
    const contentType = res.headers.get('content-type') || 'application/octet-stream';
    return { body, contentType, sha256 };
  }

  async headObject(key: string): Promise<StoredObjectMeta | null> {
    const res = await fetch(buildServiceUrl(this.infraUrl, `/s3/${encodeURIComponent(key)}`), {
      method: 'HEAD',
    });
    if (res.status === 404) return null;
    if (!res.ok) return null;
    return {
      key,
      size: Number(res.headers.get('content-length') || '0'),
      sha256: res.headers.get('x-object-sha256') || '',
      contentType: res.headers.get('content-type') || 'application/octet-stream',
    };
  }

  async deleteObject(key: string): Promise<void> {
    await fetch(buildServiceUrl(this.infraUrl, `/s3/${encodeURIComponent(key)}`), { method: 'DELETE' });
  }
}

export class S3ObjectStoreClient implements ObjectStoreClient {
  private readonly s3: S3Client;
  private readonly bucket: string;

  constructor() {
    this.bucket = process.env.S3_BUCKET || 'pariksha-hub-artifacts';
    const accessKeyId = process.env.S3_ACCESS_KEY;
    const secretAccessKey = process.env.S3_SECRET_KEY;
    if (!accessKeyId || !secretAccessKey) {
      throw new Error('S3_ACCESS_KEY and S3_SECRET_KEY are required in external mode');
    }
    this.s3 = new S3Client({
      endpoint: process.env.S3_ENDPOINT || 'http://localhost:9000',
      region: process.env.S3_REGION || 'ap-south-1',
      forcePathStyle: true,
      credentials: {
        accessKeyId,
        secretAccessKey,
      },
    });
  }

  async putObject(
    key: string,
    body: Buffer,
    contentType = 'application/octet-stream'
  ): Promise<StoredObjectMeta> {
    const sha256 = crypto.createHash('sha256').update(body).digest('hex');
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        Metadata: { sha256 },
      })
    );
    return { key, size: body.length, sha256, contentType };
  }

  async getObject(
    key: string
  ): Promise<{ body: Buffer; contentType: string; sha256: string } | null> {
    try {
      const res = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      const chunks: Uint8Array[] = [];
      for await (const chunk of res.Body as AsyncIterable<Uint8Array>) {
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks);
      const sha256 = res.Metadata?.sha256 || crypto.createHash('sha256').update(body).digest('hex');
      return {
        body,
        contentType: res.ContentType || 'application/octet-stream',
        sha256,
      };
    } catch {
      return null;
    }
  }

  async headObject(key: string): Promise<StoredObjectMeta | null> {
    try {
      const res = await this.s3.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return {
        key,
        size: res.ContentLength ?? 0,
        sha256: res.Metadata?.sha256 || '',
        contentType: res.ContentType || 'application/octet-stream',
      };
    } catch {
      return null;
    }
  }

  async deleteObject(key: string): Promise<void> {
    await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
}

export function createObjectStoreClient(): ObjectStoreClient {
  if (process.env.INFRA_MODE === 'external') {
    return new S3ObjectStoreClient();
  }
  return new LocalObjectStoreClient(process.env.LOCAL_INFRA_URL || 'http://127.0.0.1:4090');
}
