import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import {
  asPlainObject,
  findUnknownFields,
  readString,
} from '../../common/http/input-validation';
import type { ValidationResult } from '../../common/http/input-validation';
import { PrismaService } from '../../database/prisma.service';
import { UserStatus } from '../../generated/prisma/client';
import { SESSION_TTL_MS } from './auth-cookie';
import type { AuthContext } from './auth-cookie';
import {
  generateSessionToken,
  hashSessionToken,
  normalizeEmail,
  verifyPassword,
} from './auth-crypto';

export type LoginInput = {
  email: string;
  password: string;
  deviceLabel: string | null;
};

export type LoginResult = {
  rawToken: string;
  auth: AuthContext;
};

// 复用03C的纯TS校验器检验登录请求体
export function parseLoginInput(input: unknown): ValidationResult<LoginInput> {
  const record = asPlainObject(input);
  if (!record) {
    return {
      ok: false,
      fieldErrors: [
        { field: '$root', code: 'INVALID_TYPE', message: 'Expected an object' },
      ],
    };
  }

  const errors = findUnknownFields(record, [
    'email',
    'password',
    'deviceLabel',
  ]);
  const email = readString(
    record,
    'email',
    { minLength: 3, maxLength: 254 },
    errors,
  );
  if (email !== undefined && !email.includes('@')) {
    errors.push({
      field: 'email',
      code: 'INVALID_FORMAT',
      message: 'Must be a valid email address',
    });
  }

  // 防坑：密码必须传trim: false，不能擅自删掉用户密码首尾可能包含的空格
  const password = readString(
    record,
    'password',
    { minLength: 1, maxLength: 128, trim: false },
    errors,
  );

  // deviceLabel 可选：不传或传null时存null
  let deviceLabel: string | null = null;
  const rawLabel = Object.hasOwn(record, 'deviceLabel')
    ? record.deviceLabel
    : undefined;
  if (rawLabel !== undefined && rawLabel !== null) {
    const parseLabel = readString(
      record,
      'deviceLabel',
      { minLength: 1, maxLength: 120 },
      errors,
    );
    if (parseLabel !== undefined) {
      deviceLabel = parseLabel;
    }
  }

  if (errors.length > 0 || email === undefined || password === undefined) {
    return { ok: false, fieldErrors: errors };
  }

  return { ok: true, value: { email, password, deviceLabel } };
}

@Injectable()
export class IdentityService {
  // 显示@Inject兼容Vitest（Vitest默认不输出设计期参数类型元数据）
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async login(input: LoginInput): Promise<LoginResult> {
    const email = normalizeEmail(input.email);
    const credential = await this.prisma.passwordCredential.findUnique({
      where: { email },
      select: {
        passwordHash: true,
        user: {
          select: {
            id: true,
            displayName: true,
            status: true,
          },
        },
      },
    });

    // 防账号枚举：邮箱不存在、账号已禁用、密码错误全部统一抛出401，不透露具体哪一步失败
    if (!credential || credential.user.status !== UserStatus.ACTIVE) {
      throw new UnauthorizedException();
    }

    const matched = await verifyPassword(
      input.password,
      credential.passwordHash,
    );
    if (!matched) {
      throw new UnauthorizedException();
    }

    const rawToken = generateSessionToken();
    const tokenHash = hashSessionToken(rawToken);
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

    const session = await this.prisma.deviceSession.create({
      data: {
        userId: credential.user.id,
        tokenHash,
        deviceLabel: input.deviceLabel,
        expiresAt,
      },
      select: {
        id: true,
        deviceLabel: true,
        expiresAt: true,
      },
    });

    return {
      rawToken,
      auth: {
        user: {
          id: credential.user.id,
          displayName: credential.user.displayName,
        },
        session: {
          id: session.id,
          deviceLabel: session.deviceLabel,
          expiresAt: session.expiresAt.toISOString(),
        },
      },
    };
  }

  // 根据原始Cookie令牌验证服务端会话，无效返回null
  async authenticateSession(rawToken: string): Promise<AuthContext | null> {
    const tokenHash = hashSessionToken(rawToken);
    const session = await this.prisma.deviceSession.findUnique({
      where: { tokenHash },
      select: {
        id: true,
        deviceLabel: true,
        expiresAt: true,
        revokedAt: true,
        user: {
          select: {
            id: true,
            displayName: true,
            status: true,
          },
        },
      },
    });

    // 必须同时满足：记录存在、未被撤销、未过期、用户仍处于启用状态
    if (
      !session ||
      session.revokedAt !== null ||
      session.expiresAt.getTime() <= Date.now() ||
      session.user.status !== UserStatus.ACTIVE
    ) {
      return null;
    }

    return {
      user: {
        id: session.user.id,
        displayName: session.user.displayName,
      },
      session: {
        id: session.id,
        deviceLabel: session.deviceLabel,
        expiresAt: session.expiresAt.toISOString(),
      },
    };
  }

  async logout(sessionId: string): Promise<void> {
    await this.prisma.deviceSession.updateMany({
      where: {
        id: sessionId,
        revokedAt: null,
      },
      data: {
        revokedAt: new Date(),
      },
    });
  }
}
