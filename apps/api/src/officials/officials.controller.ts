import {
  Body,
  Controller,
  Get,
  Param,
  ParseArrayPipe,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtGuard } from '../auth/jwt.guard';
import { Ctx, type ClubCtx } from '../club/common';
import { OrgAccessGuard } from '../orgs/org-access.guard';
import { ADMIN_ROLES } from '../orgs/role-grants';
import { Roles } from '../orgs/roles.decorator';
import { AppointmentsService, type Appointment } from './appointments.service';
import { AppointmentDto, CreateOfficialDto, ListOfficialsQuery, UpdateOfficialDto } from './dto';
import { OfficialsService, type OfficialView } from './officials.service';

/** The register, with contact details: for admins only. */
@Controller('orgs/:orgId/officials')
@UseGuards(JwtGuard, OrgAccessGuard)
@Roles(...ADMIN_ROLES)
export class OfficialsController {
  constructor(private readonly officials: OfficialsService) {}

  @Get()
  list(@Ctx() ctx: ClubCtx, @Query() query: ListOfficialsQuery): Promise<OfficialView[]> {
    return this.officials.list(ctx, query.includeArchived);
  }

  @Post()
  create(@Ctx() ctx: ClubCtx, @Body() dto: CreateOfficialDto): Promise<OfficialView> {
    return this.officials.create(ctx, dto);
  }

  @Patch(':officialId')
  update(
    @Ctx() ctx: ClubCtx,
    @Param('officialId') officialId: string,
    @Body() dto: UpdateOfficialDto,
  ): Promise<OfficialView> {
    return this.officials.update(ctx, officialId, dto);
  }
}

@Controller('orgs/:orgId/fixtures/:fixtureId/officials')
@UseGuards(JwtGuard, OrgAccessGuard)
export class AppointmentsController {
  constructor(private readonly appointments: AppointmentsService) {}

  @Get()
  list(@Ctx() ctx: ClubCtx, @Param('fixtureId') fixtureId: string): Promise<Appointment[]> {
    return this.appointments.list(ctx, fixtureId);
  }

  @Put()
  @Roles(...ADMIN_ROLES)
  replace(
    @Ctx() ctx: ClubCtx,
    @Param('fixtureId') fixtureId: string,
    @Body(
      new ParseArrayPipe({ items: AppointmentDto, whitelist: true, forbidNonWhitelisted: true }),
    )
    appointments: AppointmentDto[],
  ): Promise<Appointment[]> {
    return this.appointments.replace(ctx, fixtureId, appointments);
  }
}
