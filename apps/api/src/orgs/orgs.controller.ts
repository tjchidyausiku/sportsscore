import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import type { TenantPrismaClient } from '@ss/db';
import { CurrentUser, type AuthUser } from '../auth/current-user.decorator';
import { JwtGuard } from '../auth/jwt.guard';
import { CreateInvitationDto, CreateOrgDto } from './dto';
import { InvitationsService, type AcceptResult, type InvitationView } from './invitations.service';
import { CurrentOrg, OrgAccessGuard, OrgDb, type OrgContext } from './org-access.guard';
import { OrgsService, type OrgView, type OrgWithRoles } from './orgs.service';
import { INVITER_ROLES } from './role-grants';
import { Roles } from './roles.decorator';

@Controller('orgs')
@UseGuards(JwtGuard)
export class OrgsController {
  constructor(
    private readonly orgs: OrgsService,
    private readonly invitations: InvitationsService,
  ) {}

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateOrgDto): Promise<OrgView> {
    return this.orgs.create(user.id, dto);
  }

  @Get()
  list(@CurrentUser() user: AuthUser): Promise<OrgWithRoles[]> {
    return this.orgs.listForUser(user.id);
  }

  @Get(':orgId')
  @UseGuards(OrgAccessGuard)
  get(@CurrentOrg() org: OrgContext): Promise<OrgView> {
    return this.orgs.get(org.id);
  }

  @Post(':orgId/invitations')
  @UseGuards(OrgAccessGuard)
  @Roles(...INVITER_ROLES)
  invite(
    @CurrentUser() user: AuthUser,
    @CurrentOrg() org: OrgContext,
    @OrgDb() db: TenantPrismaClient,
    @Body() dto: CreateInvitationDto,
  ): Promise<InvitationView> {
    return this.invitations.create(org, db, user.id, dto);
  }
}

@Controller('invitations')
@UseGuards(JwtGuard)
export class InvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  @Post(':token/accept')
  @HttpCode(HttpStatus.OK)
  accept(@CurrentUser() user: AuthUser, @Param('token') token: string): Promise<AcceptResult> {
    return this.invitations.accept(token, user.id);
  }
}
