import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { OrgsModule } from '../orgs/orgs.module';
import { AppointmentsService } from './appointments.service';
import { AppointmentsController, OfficialsController } from './officials.controller';
import { OfficialsService } from './officials.service';

@Module({
  imports: [AuthModule, OrgsModule],
  controllers: [OfficialsController, AppointmentsController],
  providers: [OfficialsService, AppointmentsService],
})
export class OfficialsModule {}
