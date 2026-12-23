import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { PrismaClient, tenantScoped, type TenantPrismaClient } from '@ss/db';
import { CONFIG, type AppConfig } from './config';

/**
 * The API's single Prisma client (one pool, configured from CONFIG). Tenant
 * clients are derived from it with forOrg(); never use @ss/db's global
 * `prisma`/`tenantPrisma` in the API.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor(@Inject(CONFIG) config: AppConfig) {
    super({ datasourceUrl: config.DATABASE_URL });
  }

  /** A client whose tenant-model queries are confined to `organisationId`, on this pool. */
  forOrg(organisationId: string): TenantPrismaClient {
    return tenantScoped(this, organisationId);
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
