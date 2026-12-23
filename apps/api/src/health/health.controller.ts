import { Controller, Get } from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import { RedisService } from '../redis.service';

type Dep = 'ok' | 'down';

const CHECK_TIMEOUT_MS = 1000;

function withTimeout(p: Promise<unknown>): Promise<Dep> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<Dep>((resolve) => {
    timer = setTimeout(() => resolve('down'), CHECK_TIMEOUT_MS);
  });
  return Promise.race([p.then((): Dep => 'ok'), timeout])
    .catch((): Dep => 'down')
    .finally(() => clearTimeout(timer));
}

@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  @Get()
  async check(): Promise<{ status: 'ok'; db: Dep; redis: Dep }> {
    const [db, redis] = await Promise.all([
      withTimeout(this.prisma.$queryRaw`SELECT 1`),
      withTimeout(this.redis.ping()),
    ]);
    return { status: 'ok', db, redis };
  }
}
