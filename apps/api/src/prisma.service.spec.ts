import * as db from '@ss/db';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { AppConfig } from './config';
import { PrismaService } from './prisma.service';

describe('PrismaService.forOrg', () => {
  // Never connects: no query is run.
  const service = new PrismaService({
    DATABASE_URL: 'postgresql://u:p@127.0.0.1:1/none',
  } as AppConfig);

  afterEach(() => jest.restoreAllMocks());

  it('builds the tenant client on this PrismaService (one pool, one config)', () => {
    const spy = jest.spyOn(db, 'tenantScoped');
    const scoped = service.forOrg('org_1');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0]).toBe(service);
    expect(spy.mock.calls[0]?.[1]).toBe('org_1');
    expect(scoped).toBe(spy.mock.results[0]?.value);
  });

  it('refuses an empty organisationId', () => {
    expect(() => service.forOrg('')).toThrow(db.TenantScopeError);
  });
});

describe('API source', () => {
  function tsFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return tsFiles(path);
      return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
    });
  }

  it("never uses @ss/db's process-wide prisma or tenantPrisma", () => {
    const offenders = tsFiles(__dirname).filter((file) => {
      const src = readFileSync(file, 'utf8');
      const imports = [...src.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+'@ss\/db'/g)];
      return imports.some((m) =>
        (m[1] ?? '')
          .split(',')
          .map((s) => s.trim().replace(/^type\s+/, ''))
          .some((name) => name === 'prisma' || name === 'tenantPrisma'),
      );
    });
    expect(offenders).toEqual([]);
  });
});
