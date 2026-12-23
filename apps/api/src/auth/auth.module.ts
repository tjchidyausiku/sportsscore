import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtGuard } from './jwt.guard';
import { TokensService } from './tokens.service';

/** Secrets are passed per call in TokensService, so JwtModule needs no config. */
@Module({
  imports: [JwtModule.register({})],
  controllers: [AuthController],
  providers: [AuthService, TokensService, JwtGuard],
  exports: [TokensService, JwtGuard],
})
export class AuthModule {}
