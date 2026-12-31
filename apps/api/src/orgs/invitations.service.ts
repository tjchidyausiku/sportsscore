import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  GoneException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { Role, TenantPrismaClient } from '@ss/db';
import { createTranslator, isLocale, DEFAULT_LOCALE } from '@ss/i18n';
import { createHash, randomBytes } from 'node:crypto';
import { normaliseEmail } from '../auth/email';
import { CONFIG, type AppConfig } from '../config';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma.service';
import type { CreateInvitationDto } from './dto';
import type { OrgContext } from './org-access.guard';
import { linkableTeams, lockMembers } from './members.service';
import { canGrantRole, roleFitsOrgType } from './role-grants';
import { hasTeamRole } from './team-access';

export const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** base64url of 32 random bytes. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export interface InvitationView {
  id: string;
  organisationId: string;
  email: string;
  role: Role;
  expiresAt: Date;
  createdAt: Date;
}

export interface AcceptResult {
  organisationId: string;
  role: Role;
}

const INVITATION_SELECT = {
  id: true,
  organisationId: true,
  email: true,
  role: true,
  expiresAt: true,
  createdAt: true,
} as const;

export function hashInvitationToken(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

@Injectable()
export class InvitationsService {
  private readonly logger = new Logger(InvitationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * Create an invitation in the guarded org and email its link. The raw token
   * exists only in the email; the DB keeps its sha256. If the email can't be
   * sent the invitation is deleted again and the caller gets 502.
   */
  async create(
    org: OrgContext,
    db: TenantPrismaClient,
    inviterId: string,
    dto: CreateInvitationDto,
  ): Promise<InvitationView> {
    if (!roleFitsOrgType(dto.role, org.type)) {
      throw new BadRequestException({ message: 'orgs.roleNotAllowedForOrgType' });
    }
    if (!canGrantRole(org.roles, dto.role)) {
      throw new ForbiddenException({ message: 'orgs.roleNotGrantable' });
    }
    const teams = dto.teamIds ?? [];
    if (teams.length > 0 && !hasTeamRole([dto.role])) {
      throw new BadRequestException({ message: 'orgs.teamsNotForRole' });
    }
    const teamIds = await linkableTeams(db, teams);
    const token = randomBytes(32).toString('base64url');
    const invitation = await db.invitation.create({
      data: {
        organisationId: org.id, // pinned by the tenant client regardless
        email: normaliseEmail(dto.email),
        role: dto.role,
        teamIds,
        tokenHash: hashInvitationToken(token),
        expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
      },
      select: INVITATION_SELECT,
    });

    try {
      await this.sendInviteEmail(org, invitation.email, invitation.role, token);
    } catch (err) {
      // `deleteMany`: it may be gone already, with the invitee's role.
      await db.invitation.deleteMany({ where: { id: invitation.id } });
      this.logger.warn(
        `invitation email failed for invitation ${invitation.id}: ${(err as Error).message}`,
      );
      throw new BadGatewayException({ message: 'orgs.inviteEmailFailed' });
    }

    await db.auditLog.create({
      data: {
        actorUserId: inviterId,
        action: 'invitation.create',
        entity: 'Invitation',
        entityId: invitation.id,
        data: { email: invitation.email, role: invitation.role, teamIds },
      },
    });
    return invitation;
  }

  /**
   * Accept for the logged-in user. Only the invited email may accept (403
   * otherwise); unknown -> 404; used or expired -> 410. The conditional update
   * on `acceptedAt IS NULL` makes concurrent accepts yield exactly one success.
   * What it gives is read under the members' lock: removing a role or a link
   * also cancels it on the invitations that are still open.
   */
  async accept(rawToken: string, userId: string): Promise<AcceptResult> {
    if (!TOKEN_PATTERN.test(rawToken))
      throw new NotFoundException({ message: 'invitations.notFound' });

    // Lookup by unguessable token precedes any tenant: the token names the org.
    const invitation = await this.prisma.invitation.findUnique({
      where: { tokenHash: hashInvitationToken(rawToken) },
      select: {
        id: true,
        organisationId: true,
        email: true,
        expiresAt: true,
        acceptedAt: true,
      },
    });
    if (!invitation) throw new NotFoundException({ message: 'invitations.notFound' });

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true },
    });
    if (!user || normaliseEmail(user.email) !== normaliseEmail(invitation.email)) {
      throw new ForbiddenException({ message: 'invitations.emailMismatch' });
    }
    if (invitation.acceptedAt) throw new GoneException({ message: 'invitations.used' });
    if (invitation.expiresAt.getTime() <= Date.now()) {
      throw new GoneException({ message: 'invitations.expired' });
    }

    const db = this.prisma.forOrg(invitation.organisationId);
    return db.$transaction(async (tx) => {
      await lockMembers(tx, invitation.organisationId);
      const now = new Date();
      const claimed = await tx.invitation.updateMany({
        where: { id: invitation.id, acceptedAt: null, expiresAt: { gt: now } },
        data: { acceptedAt: now },
      });
      const current = await tx.invitation.findUnique({
        where: { id: invitation.id },
        select: { role: true, teamIds: true },
      });
      if (!current) throw new NotFoundException({ message: 'invitations.notFound' });
      if (claimed.count !== 1) throw new GoneException({ message: 'invitations.used' });
      const { role, teamIds } = current;
      // ON CONFLICT DO NOTHING: holding the role already is fine, and a
      // P2002 here would abort the Postgres transaction.
      await tx.membership.createMany({
        data: [{ userId, organisationId: invitation.organisationId, role }],
        skipDuplicates: true,
      });
      // A team that was archived or deleted since the invitation is left out.
      const teams = await tx.team.findMany({
        where: { id: { in: teamIds }, archivedAt: null },
        select: { id: true },
      });
      await tx.teamAssignment.createMany({
        data: teams.map(({ id: teamId }) => ({
          organisationId: invitation.organisationId,
          teamId,
          userId,
        })),
        skipDuplicates: true,
      });
      await tx.auditLog.create({
        data: {
          actorUserId: userId,
          action: 'invitation.accept',
          entity: 'Invitation',
          entityId: invitation.id,
          data: { role },
        },
      });
      return { organisationId: invitation.organisationId, role };
    });
  }

  private async sendInviteEmail(
    org: OrgContext,
    to: string,
    role: Role,
    token: string,
  ): Promise<void> {
    const orgRow = await this.prisma.organisation.findUnique({
      where: { id: org.id },
      select: { defaultLocale: true },
    });
    const locale = orgRow && isLocale(orgRow.defaultLocale) ? orgRow.defaultLocale : DEFAULT_LOCALE;
    const t = createTranslator(locale);
    const link = `${this.config.WEB_ORIGIN.replace(/\/+$/, '')}/invite/${token}`;
    await this.mail.send({
      to,
      subject: t('orgs.invite.subject', { org: org.name }),
      text: t('orgs.invite.body', { org: org.name, role: t(`roles.${role}`), link }),
    });
  }
}
