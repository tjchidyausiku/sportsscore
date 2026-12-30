import { Global, Module } from '@nestjs/common';
import { PublicModule } from '../public/public.module';
import { LivePublisher } from './live-publisher.service';
import { LiveViewService } from './live-view.service';
import { LiveGateway } from './live.gateway';
import { NotifyQueueService } from './notify-queue.service';

/**
 * Global: every module that changes a match announces it with LivePublisher (and live
 * scoring with NotifyQueueService),
 * while the views sent out come from modules that are built on those.
 */
@Global()
@Module({
  imports: [PublicModule],
  providers: [LivePublisher, NotifyQueueService, LiveViewService, LiveGateway],
  exports: [LivePublisher, NotifyQueueService],
})
export class LiveModule {}
