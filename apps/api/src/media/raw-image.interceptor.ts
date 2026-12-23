import {
  Injectable,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import type { Request } from 'express';
import { finished, type Readable } from 'node:stream';
import type { Observable } from 'rxjs';
import { invalidImage } from './images';

const MAX_BYTES = 2 * 1024 * 1024;
const TYPES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/webp']);

/** Reads a whole request body of at most 2 MB. An empty or broken-off one is invalid. */
export function readImageBody(stream: Readable): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    stream.on('data', (chunk: Buffer | string) => {
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size <= MAX_BYTES) {
        chunks.push(bytes);
        return;
      }
      // The rest is still taken off the socket (and dropped) so the reply arrives.
      chunks.length = 0;
      reject(new PayloadTooLargeException({ message: 'media.tooLarge' }));
    });
    // Also fires for a stream that had already broken off before this was called.
    finished(stream, { writable: false }, (err) => {
      if (err || size === 0) reject(invalidImage());
      else resolve(Buffer.concat(chunks));
    });
  });
}

/**
 * Puts the raw image in `req.body`. An interceptor, not `express.raw`
 * middleware: it runs after the guards, so nobody unauthorised gets a body read.
 */
@Injectable()
export class RawImageInterceptor implements NestInterceptor {
  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const req = context.switchToHttp().getRequest<Request>();
    const type = (req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
    const encoding = req.headers['content-encoding'] ?? 'identity';
    if (!TYPES.has(type) || encoding !== 'identity') {
      throw new UnsupportedMediaTypeException({ message: 'media.unsupportedType' });
    }
    req.body = await readImageBody(req);
    return next.handle();
  }
}
