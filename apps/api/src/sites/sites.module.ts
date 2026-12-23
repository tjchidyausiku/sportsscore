import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { OrgsModule } from '../orgs/orgs.module';
import { SiteSettingsController } from './site-settings.controller';
import { SiteSettingsService } from './site-settings.service';

@Module({
  imports: [AuthModule, OrgsModule],
  controllers: [SiteSettingsController],
  providers: [SiteSettingsService],
})
export class SitesModule {}
