import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { DeviceAuth } from './device-auth';
import { UNAUTHORIZED } from './devices.service';

type DeviceRequest = Request & { deviceId?: string };

/** Routes of a phone about itself: `x-device` is required. */
@Injectable()
export class DeviceGuard implements CanActivate {
  constructor(private readonly auth: DeviceAuth) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<DeviceRequest>();
    const deviceId = await this.auth.verify(req.headers['x-device']);
    if (deviceId === null) throw new UnauthorizedException({ message: UNAUTHORIZED });
    req.deviceId = deviceId;
    return true;
  }
}

/** The phone DeviceGuard let in. */
export const DeviceId = createParamDecorator((_data: unknown, ctx: ExecutionContext): string => {
  const { deviceId } = ctx.switchToHttp().getRequest<DeviceRequest>();
  if (!deviceId) throw new Error('@DeviceId() used on a route without DeviceGuard');
  return deviceId;
});
