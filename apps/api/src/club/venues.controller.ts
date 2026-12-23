import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { JwtGuard } from '../auth/jwt.guard';
import { OrgAccessGuard } from '../orgs/org-access.guard';
import { ADMIN_ROLES } from '../orgs/role-grants';
import { Roles } from '../orgs/roles.decorator';
import { Ctx, type ClubCtx } from './common';
import { CreateVenueDto, UpdateVenueDto } from './dto';
import { VenuesService, type VenueView } from './venues.service';

@Controller('orgs/:orgId/venues')
@UseGuards(JwtGuard, OrgAccessGuard)
export class VenuesController {
  constructor(private readonly venues: VenuesService) {}

  @Get()
  list(@Ctx() ctx: ClubCtx): Promise<VenueView[]> {
    return this.venues.list(ctx);
  }

  @Post()
  @Roles(...ADMIN_ROLES)
  create(@Ctx() ctx: ClubCtx, @Body() dto: CreateVenueDto): Promise<VenueView> {
    return this.venues.create(ctx, dto);
  }

  @Patch(':venueId')
  @Roles(...ADMIN_ROLES)
  update(
    @Ctx() ctx: ClubCtx,
    @Param('venueId') venueId: string,
    @Body() dto: UpdateVenueDto,
  ): Promise<VenueView> {
    return this.venues.update(ctx, venueId, dto);
  }

  @Delete(':venueId')
  @Roles(...ADMIN_ROLES)
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@Ctx() ctx: ClubCtx, @Param('venueId') venueId: string): Promise<void> {
    return this.venues.remove(ctx, venueId);
  }
}
