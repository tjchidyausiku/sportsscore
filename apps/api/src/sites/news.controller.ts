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
import { Ctx, type ClubCtx } from '../club/common';
import { OrgAccessGuard } from '../orgs/org-access.guard';
import { ADMIN_ROLES } from '../orgs/role-grants';
import { Roles } from '../orgs/roles.decorator';
import { CreateNewsPostDto, UpdateNewsPostDto } from './dto';
import { NewsService, type NewsPostView } from './news.service';

@Controller('orgs/:orgId/news')
@UseGuards(JwtGuard, OrgAccessGuard)
export class NewsController {
  constructor(private readonly news: NewsService) {}

  @Get()
  list(@Ctx() ctx: ClubCtx): Promise<NewsPostView[]> {
    return this.news.list(ctx);
  }

  @Post()
  @Roles(...ADMIN_ROLES)
  create(@Ctx() ctx: ClubCtx, @Body() dto: CreateNewsPostDto): Promise<NewsPostView> {
    return this.news.create(ctx, dto);
  }

  @Get(':postId')
  get(@Ctx() ctx: ClubCtx, @Param('postId') postId: string): Promise<NewsPostView> {
    return this.news.get(ctx, postId);
  }

  @Patch(':postId')
  @Roles(...ADMIN_ROLES)
  update(
    @Ctx() ctx: ClubCtx,
    @Param('postId') postId: string,
    @Body() dto: UpdateNewsPostDto,
  ): Promise<NewsPostView> {
    return this.news.update(ctx, postId, dto);
  }

  @Delete(':postId')
  @Roles(...ADMIN_ROLES)
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@Ctx() ctx: ClubCtx, @Param('postId') postId: string): Promise<void> {
    return this.news.remove(ctx, postId);
  }
}
