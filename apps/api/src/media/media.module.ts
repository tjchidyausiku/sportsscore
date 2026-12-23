import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CONFIG, type AppConfig } from '../config';
import { OrgsModule } from '../orgs/orgs.module';
import { LogosController } from './logos.controller';
import { LogosService } from './logos.service';
import { DiskMediaStore, MEDIA_STORE } from './media-store';
import { MediaController } from './media.controller';

@Module({
  imports: [AuthModule, OrgsModule],
  controllers: [LogosController, MediaController],
  providers: [
    LogosService,
    {
      provide: MEDIA_STORE,
      inject: [CONFIG],
      useFactory: (config: AppConfig) => new DiskMediaStore(config.MEDIA_DIR),
    },
  ],
  exports: [MEDIA_STORE],
})
export class MediaModule {}
