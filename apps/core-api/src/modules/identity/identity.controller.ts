import type { Response } from 'express';
import {
  clearSessionCookie,
  setSessionCookie,
  type AuthContext,
  type AuthenticatedRequest,
} from './auth-cookie';
import {
  IdentityService,
  parseLoginInput,
  type LoginInput,
} from './identity.service';
import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { InputValidationPipe } from '../../common/http/input-validation.pipe';
import { SessionAuthGuard } from './session-auth.guard';

@Controller('api/v1/auth')
export class IdentityController {
  constructor(
    @Inject(IdentityService) private readonly identityService: IdentityService,
  ) {}

  @Post('login')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async login(
    @Body(new InputValidationPipe(parseLoginInput)) payload: LoginInput,
    // 防坑：必须传{ passthrough: true },否则Nest以为你要手动response.json(),会忽略return导致请求一直挂死
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthContext> {
    const { rawToken, auth } = await this.identityService.login(payload);
    setSessionCookie(response, rawToken);

    // 返回脱敏后的用户和会话元信息，绝不在JSON里回传rawToken或passwordHash
    return auth;
  }

  @Get('me')
  @UseGuards(SessionAuthGuard)
  @Header('Cache-Control', 'no-store')
  me(@Req() request: AuthenticatedRequest): AuthContext {
    if (!request.auth) {
      throw new UnauthorizedException();
    }

    return request.auth;
  }

  @Post('logout')
  @HttpCode(200)
  @UseGuards(SessionAuthGuard)
  @Header('Cache-Control', 'no-store')
  async logout(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ status: 'logged_out' }> {
    if (!request.auth) {
      throw new UnauthorizedException();
    }
    await this.identityService.logout(request.auth.session.id);
    clearSessionCookie(response);
    return { status: 'logged_out' };
  }
}
