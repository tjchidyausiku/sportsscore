import { Global, Module } from '@nestjs/common';
import { PublicModule } from '../public/public.module';
import { LivePublisher } from './live-publisher.service';
import { LiveViewService } from './live-view.service';
import { LiveGateway } from './live.gateway';

/**
 * Global: every module that changes a match announces it with LivePublisher,
 * while the views sent out come from modules that are built on those.
 */
@Global()
@Module({
  imports: [PublicModule],
  providers: [LivePublisher, LiveViewService, LiveGateway],
  exports: [LivePublisher],
})
export class LiveModule {}
