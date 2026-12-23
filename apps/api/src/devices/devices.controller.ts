import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Patch,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { RateLimitGuard, RegistrationLimitGuard } from '../public/rate-limit.guard';
import { DeviceGuard, DeviceId } from './device.guard';
import { DevicesService, type DeviceRegistration, type FollowView } from './devices.service';
import { RegisterDeviceDto, SetFollowsDto, UpdateDeviceDto } from './dto';

/** Fans' phones: no user account. */
@Controller('devices')
export class DevicesController {
  constructor(private readonly devices: DevicesService) {}

  @Post()
  @UseGuards(RegistrationLimitGuard)
  register(@Body() dto: RegisterDeviceDto): Promise<DeviceRegistration> {
    return this.devices.register(dto);
  }

  @Patch('me')
  @HttpCode(204)
  @UseGuards(RateLimitGuard, DeviceGuard)
  update(@DeviceId() deviceId: string, @Body() dto: UpdateDeviceDto): Promise<void> {
    return this.devices.update(deviceId, dto);
  }

  @Delete('me')
  @HttpCode(204)
  @UseGuards(RateLimitGuard, DeviceGuard)
  remove(@DeviceId() deviceId: string): Promise<void> {
    return this.devices.remove(deviceId);
  }

  @Get('me/follows')
  @UseGuards(RateLimitGuard, DeviceGuard)
  follows(@DeviceId() deviceId: string): Promise<FollowView[]> {
    return this.devices.follows(deviceId);
  }

  @Put('me/follows')
  @UseGuards(RateLimitGuard, DeviceGuard)
  setFollows(@DeviceId() deviceId: string, @Body() dto: SetFollowsDto): Promise<FollowView[]> {
    return this.devices.setFollows(deviceId, dto.follows);
  }
}
