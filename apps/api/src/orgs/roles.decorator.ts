import { SetMetadata } from '@nestjs/common';
import type { Role } from '@ss/db';

export const ROLES_KEY = 'orgRoles';

/**
 * Roles allowed on an org-scoped route guarded by OrgAccessGuard. Without it,
 * any member of the org is allowed.
 */
export const Roles = (...roles: Role[]): MethodDecorator & ClassDecorator =>
  SetMetadata(ROLES_KEY, roles);
