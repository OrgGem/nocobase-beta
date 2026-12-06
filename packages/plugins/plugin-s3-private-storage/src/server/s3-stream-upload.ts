// SPDX-License-Identifier: Apache-2.0

import { Readable } from 'stream';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  PutObjectCommand,
  UploadPartCommand,
  type CompletedPart,
  type ObjectCannedACL,
} from '@aws-sdk/client-s3';

const MIN_MULTIPART_SIZE_BYTES = 5 * 1024 * 1024;

export interface S3UploadClientLike {
  send(command: unknown): Promise<Record<string, unknown>>;
}

export interface S3StreamUploadParams {
  Bucket: string;
  Key: string;
  Body: Readable | Buffer | Uint8Array | string;
  ContentType?: string;
  ACL?: ObjectCannedACL | string;
}

export interface S3StreamUploadOptions {
  client: S3UploadClientLike;
  params: S3StreamUploadParams;
  partSize?: number;
  queueSize?: number;
  leavePartsOnError?: boolean;
}

export interface S3StreamUploadResult {
  ETag?: string;
  VersionId?: string;
}

function toBufferChunk(chunk: unknown): Buffer {
  if (Buffer.isBuffer(chunk)) {
    return chunk;
  }
  if (chunk instanceof Uint8Array) {
    return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  }
  return Buffer.from(String(chunk));
}

function isReadableStream(body: unknown): body is Readable {
  return Boolean(body && typeof (body as Readable).on === 'function');
}

/**
 * Streams a Readable or Buffer to S3 using commands from the same `@aws-sdk/client-s3`
 * package as `S3Client`, avoiding middleware stack mismatches caused by nested
 * `@aws-sdk/lib-storage` transitive copies of `@aws-sdk/client-s3`.
 */
export class Upload {
  private readonly client: S3UploadClientLike;
  private readonly params: S3StreamUploadParams;
  private readonly partSize: number;
  private readonly leavePartsOnError: boolean;

  constructor(options: S3StreamUploadOptions) {
    this.client = options.client;
    this.params = options.params;
    this.partSize = Math.max(MIN_MULTIPART_SIZE_BYTES, options.partSize ?? MIN_MULTIPART_SIZE_BYTES);
    this.leavePartsOnError = Boolean(options.leavePartsOnError);
  }

  async done(): Promise<S3StreamUploadResult> {
    const { Body } = this.params;
    if (!isReadableStream(Body)) {
      const buf = toBufferChunk(Body);
      return this.putSingleObject(buf);
    }

    const pendingChunks: Buffer[] = [];
    let pendingBytes = 0;
    let uploadId: string | undefined;
    let partNumber = 0;
    const completedParts: CompletedPart[] = [];

    const flushPart = async (partBuffer: Buffer) => {
      if (!uploadId) {
        const created = await this.client.send(
          new CreateMultipartUploadCommand({
            Bucket: this.params.Bucket,
            Key: this.params.Key,
            ContentType: this.params.ContentType,
            ...(this.params.ACL ? { ACL: this.params.ACL as ObjectCannedACL } : {}),
          }),
        );
        uploadId = typeof created.UploadId === 'string' ? created.UploadId : undefined;
        if (!uploadId) {
          throw new Error('Failed to initiate S3 multipart upload: missing UploadId');
        }
      }

      partNumber += 1;
      const uploaded = await this.client.send(
        new UploadPartCommand({
          Bucket: this.params.Bucket,
          Key: this.params.Key,
          UploadId: uploadId,
          PartNumber: partNumber,
          Body: partBuffer,
          ContentLength: partBuffer.length,
        }),
      );
      completedParts.push({
        PartNumber: partNumber,
        ETag: typeof uploaded.ETag === 'string' ? uploaded.ETag : undefined,
      });
    };

    try {
      for await (const rawChunk of Body) {
        const chunk = toBufferChunk(rawChunk);
        if (chunk.length === 0) continue;
        pendingChunks.push(chunk);
        pendingBytes += chunk.length;

        while (pendingBytes >= this.partSize) {
          const combined = pendingChunks.length === 1 ? pendingChunks[0] : Buffer.concat(pendingChunks, pendingBytes);
          const partBuffer = combined.subarray(0, this.partSize);
          const remainder = combined.subarray(this.partSize);
          pendingChunks.length = 0;
          if (remainder.length > 0) {
            pendingChunks.push(remainder);
          }
          pendingBytes = remainder.length;
          await flushPart(partBuffer);
        }
      }

      const finalBuffer = pendingBytes > 0 ? Buffer.concat(pendingChunks, pendingBytes) : Buffer.alloc(0);

      if (!uploadId) {
        return await this.putSingleObject(finalBuffer);
      }

      if (finalBuffer.length > 0) {
        await flushPart(finalBuffer);
      }

      const completed = await this.client.send(
        new CompleteMultipartUploadCommand({
          Bucket: this.params.Bucket,
          Key: this.params.Key,
          UploadId: uploadId,
          MultipartUpload: { Parts: completedParts },
        }),
      );

      return {
        ETag: typeof completed.ETag === 'string' ? completed.ETag : undefined,
        VersionId: typeof completed.VersionId === 'string' ? completed.VersionId : undefined,
      };
    } catch (error) {
      if (uploadId && !this.leavePartsOnError) {
        try {
          await this.client.send(
            new AbortMultipartUploadCommand({
              Bucket: this.params.Bucket,
              Key: this.params.Key,
              UploadId: uploadId,
            }),
          );
        } catch {
          // Best-effort abort so the original upload failure is preserved.
        }
      }
      throw error;
    }
  }

  private async putSingleObject(body: Buffer): Promise<S3StreamUploadResult> {
    const result = await this.client.send(
      new PutObjectCommand({
        Bucket: this.params.Bucket,
        Key: this.params.Key,
        Body: body,
        ContentLength: body.length,
        ContentType: this.params.ContentType,
        ...(this.params.ACL ? { ACL: this.params.ACL as ObjectCannedACL } : {}),
      }),
    );
    return {
      ETag: typeof result.ETag === 'string' ? result.ETag : undefined,
      VersionId: typeof result.VersionId === 'string' ? result.VersionId : undefined,
    };
  }
}
