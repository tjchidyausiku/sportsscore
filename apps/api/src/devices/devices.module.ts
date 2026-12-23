import { Global, Module } from '@nestjs/common';
import { DeviceAuth } from './device-auth';
import { DeviceGuard } from './device.guard';
import { DevicesController } from './devices.controller';
import { DevicesService } from './devices.service';

/** Global: RateLimitGuard, wherever it guards, tells phones apart with DeviceAuth. */
@Global()
@Module({
  controllers: [DevicesController],
  providers: [DeviceAuth, DeviceGuard, DevicesService],
  exports: [DeviceAuth],
})
export class DevicesModule {}
