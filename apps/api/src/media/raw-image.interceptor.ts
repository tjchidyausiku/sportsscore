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
/**
 * How much of a body that is too large is still taken off the socket (and dropped):
 * whoever sends slightly too much gets the answer, and nobody can go on for ever.
 */
const MAX_TAKEN = 3 * 1024 * 1024;
const TYPES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/webp']);

const tooLarge = () => new PayloadTooLargeException({ message: 'media.tooLarge' });

/** Drops the rest of a refused body, of which `taken` bytes have come, and hangs up at MAX_TAKEN. */
function drop(stream: Readable, taken = 0): void {
  stream.on('data', (chunk: Buffer | string) => {
    taken += Buffer.byteLength(chunk);
    if (taken > MAX_TAKEN) stream.destroy();
  });
}

/** Reads a whole request body of at most 2 MB. An empty or broken-off one is invalid. */
export function readImageBody(stream: Readable): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const read = (chunk: Buffer | string) => {
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size <= MAX_BYTES) {
        chunks.push(bytes);
        return;
      }
      chunks.length = 0;
      stream.off('data', read);
      drop(stream, size);
      reject(tooLarge());
    };
    stream.on('data', read);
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
    if (Number(req.headers['content-length']) > MAX_BYTES) {
      drop(req);
      throw tooLarge();
    }
    req.body = await readImageBody(req);
    return next.handle();
  }
}
