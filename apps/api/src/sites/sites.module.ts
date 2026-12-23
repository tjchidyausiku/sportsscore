import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { OrgsModule } from '../orgs/orgs.module';
import { NewsController } from './news.controller';
import { NewsService } from './news.service';
import { SiteSettingsController } from './site-settings.controller';
import { SiteSettingsService } from './site-settings.service';

@Module({
  imports: [AuthModule, OrgsModule],
  controllers: [SiteSettingsController, NewsController],
  providers: [SiteSettingsService, NewsService],
})
export class SitesModule {}
