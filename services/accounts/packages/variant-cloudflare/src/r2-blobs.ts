// BlobStore over an R2 bucket. Keys come from the domain (`<accountId>/<snapshotId>`); bytes are opaque.
import type { R2Bucket } from '@cloudflare/workers-types';
import type { BlobStore } from '@cordis-accounts/domain';

export class R2BlobStore implements BlobStore {
  readonly #bucket: R2Bucket;
  readonly #prefix: string;

  constructor(bucket: R2Bucket, opts: { prefix?: string } = {}) {
    this.#bucket = bucket;
    this.#prefix = opts.prefix ?? 'snapshots/';
  }

  async put(key: string, bytes: Uint8Array): Promise<void> {
    await this.#bucket.put(this.#prefix + key, bytes, { httpMetadata: { contentType: 'application/octet-stream' } });
  }
  async get(key: string): Promise<Uint8Array | null> {
    const obj = await this.#bucket.get(this.#prefix + key);
    if (!obj) return null;
    return new Uint8Array(await obj.arrayBuffer());
  }
  async delete(key: string): Promise<void> {
    await this.#bucket.delete(this.#prefix + key);
  }
}
