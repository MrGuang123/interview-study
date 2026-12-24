import {
  Inject,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { readSessionCookie, type AuthenticatedRequest } from './auth-cookie';
import { IdentityService } from './identity.service';

@Injectable()
export class SessionAuthGuard implements CanActivate {
  constructor(
    @Inject(IdentityService) private readonly identityService: IdentityService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const rawToken = readSessionCookie(request);
    if (!rawToken) {
      throw new UnauthorizedException();
    }

    const auth = await this.identityService.authenticateSession(rawToken);
    if (!auth) {
      throw new UnauthorizedException();
    }

    // 把服务端查出来的可信身份挂到本次请求上， 后续Controller/Service绝不信任请求体里的userId
    request.auth = auth;
    return true;
  }
}
