import { CallHandler, ExecutionContext, Inject, Injectable, NestInterceptor } from '@nestjs/common';
import type { Response } from 'express';
import { tap, type Observable } from 'rxjs';
import { CONFIG, type AppConfig } from '../config';

/**
 * Lets a successful public answer be cached for PUBLIC_CACHE_SECONDS. Everything
 * under /v1/public starts as `no-store` (see configureApp), so an error stays that.
 */
@Injectable()
export class PublicCacheInterceptor implements NestInterceptor {
  private readonly value: string;

  constructor(@Inject(CONFIG) config: AppConfig) {
    this.value = `public, max-age=${config.PUBLIC_CACHE_SECONDS}`;
  }

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const res = ctx.switchToHttp().getResponse<Response>();
    return next.handle().pipe(tap(() => res.setHeader('Cache-Control', this.value)));
  }
}
