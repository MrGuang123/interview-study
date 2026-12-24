import { CookieOptions, Request, Response } from 'express';

// 本项目约定的会话Cookie名称(Interview Forge session)
export const SESSION_COOKIE_NAME = 'if_session';
// 会话有效期：7天（毫秒），同时用于数据库expires_at与浏览器Cookie maxAge
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type AuthContext = {
  user: {
    id: string;
    displayName: string;
  };
  session: {
    id: string;
    deviceLabel: string | null;
    expiresAt: string;
  };
};

// 拓展Express Request类型：Guard鉴权通过后，把可信身份挂到request.auth
export type AuthenticatedRequest = Request & {
  auth?: AuthContext;
};

// 生成环境强制HTTPS才发Cookie；本地http://127.0.0.1调试时关闭secure才能收发
function buildBaseCookieOptions(): CookieOptions {
  return {
    httpOnly: true, // 禁止前端JS通过document.cookie读取，防XSS窃取会话
    sameSite: 'lax', // 阻止跨站POST自动带Cookie，提供基础CSRF防护
    secure: process.env.NODE_ENV === 'production',
    path: '/',
  };
}

// 登录成功时写入HttpOnly Cookie(res.cookie是Express原生方法)
export function setSessionCookie(response: Response, rawToken: string): void {
  response.cookie(SESSION_COOKIE_NAME, rawToken, {
    ...buildBaseCookieOptions(),
    maxAge: SESSION_TTL_MS,
  });
}

// 退出登录时清除Cookie
// 防坑：clearCookie必须传和写入时完全一致的path/sameSite/secure，否则浏览器可能删不掉
export function clearSessionCookie(response: Response): void {
  response.clearCookie(SESSION_COOKIE_NAME, buildBaseCookieOptions());
}

// 直接解析原生HTTP Cookie请求头（格式如"a=1; if_session=xxx"），避免依赖额外的cookie-parser中间件
export function readSessionCookie(request: Request): string | undefined {
  const header = request.headers.cookie;
  if (!header) {
    return undefined;
  }

  for (const part of header.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }

    const name = part.slice(0, eqIndex).trim();
    if (name !== SESSION_COOKIE_NAME) {
      continue;
    }

    const value = part.slice(eqIndex + 1).trim();
    if (value.length === 0 || value.length > 256) {
      return undefined;
    }

    return value;
  }

  return undefined;
}
