/**
 * Shapes mirroring the API's JSON responses (apps/api). Dates arrive as ISO
 * strings over the wire, so they are typed as `string` here.
 */

export const ROLES = [
  'OWNER',
  'LEAGUE_ADMIN',
  'CLUB_ADMIN',
  'TEAM_MANAGER',
  'SCORER',
  'REFEREE',
  'PLAYER',
  'FAN',
] as const;
export type Role = (typeof ROLES)[number];

export const ORG_TYPES = ['FEDERATION', 'LEAGUE', 'CLUB'] as const;
export type OrgType = (typeof ORG_TYPES)[number];

export interface PublicUser {
  id: string;
  email: string;
  displayName: string;
  locale: string;
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

export interface AuthResult extends TokenPair {
  user: PublicUser;
}

export interface Me extends PublicUser {
  memberships: { organisationId: string; role: Role }[];
}

export interface Org {
  id: string;
  type: OrgType;
  name: string;
  slug: string;
  countryCode: string;
  parentId: string | null;
  logoUrl: string | null;
  primaryColor: string | null;
  defaultLocale: string;
  createdAt: string;
}

export interface OrgWithRoles extends Org {
  roles: Role[];
}

export interface Invitation {
  id: string;
  organisationId: string;
  email: string;
  role: Role;
  expiresAt: string;
  createdAt: string;
}

export interface AcceptInvitationResult {
  organisationId: string;
  role: Role;
}

export interface RegisterInput {
  email: string;
  password: string;
  displayName: string;
  locale?: string;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface CreateOrgInput {
  type: OrgType;
  name: string;
  slug: string;
  countryCode: string;
  parentId?: string;
}

export interface CreateInvitationInput {
  email: string;
  role: Role;
}
