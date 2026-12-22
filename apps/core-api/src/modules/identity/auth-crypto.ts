import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

// 本项目约定的scrypt参数（OWASP推荐基线：N=2^14=16384，内存占用约16M）
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEY_LENGTH = 64; // 导出秘钥64字节（128位16进制）
const SALT_BYTES = 16; // 每次生成16字节随机盐，防止相同密码算出相同hash
const SESSION_TOKEN_BYTES = 32; // 256bit高熵随机会话令牌

const positiveIntPattern = /^\d+$/;
const hexPattern = /^[0-9a-f]+$/i;

type ScryptParams = {
  N: number;
  r: number;
  p: number;
};

// 将Node原生回调式scrypt封装成Promise，避免用scriptSync阻塞事件循环
function deriveKey(
  password: string,
  salt: Buffer,
  keyLength: number,
  params: ScryptParams,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keyLength, params, (error, derivedKey) => {
      if (error) {
        reject(error);
        return;
      }

      resolve(derivedKey);
    });
  });
}

// 邮箱规范化：必须与数据库CHECK ("email" = lower(btrim("email")))规则完全一致
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

// 生成带参数和随机盐的密码哈希串，本项目约定格式：scrypt$N$r$p$<saltHex>$<keyHex>
// 把参数一起存进字符串，以后升级更强参数时旧账号仍能用原参数正常验证
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const derivedKey = await deriveKey(password, salt, SCRYPT_KEY_LENGTH, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });

  return [
    'scrypt',
    SCRYPT_N,
    SCRYPT_R,
    SCRYPT_P,
    salt.toString('hex'),
    derivedKey.toString('hex'),
  ].join('$');
}

// 验证明文密码是否匹配数据库里存的哈希串；遇到格式损坏的哈希串返回false而不抛异常
export async function verifyPassword(
  password: string,
  storedHash: string,
): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    return false;
  }

  const [, nText, rText, pText, saltHex, keyHex] = parts;
  if (
    !positiveIntPattern.test(nText) ||
    !positiveIntPattern.test(rText) ||
    !positiveIntPattern.test(pText) ||
    !hexPattern.test(saltHex) ||
    !hexPattern.test(keyHex) ||
    saltHex.length % 2 !== 0 ||
    keyHex.length % 2 !== 0
  ) {
    return false;
  }

  const N = Number(nText);
  const r = Number(rText);
  const p = Number(pText);
  // 参数上限保护：防止损坏或恶意构造的超大参数耗尽内存
  if (N < 1024 || N > 131072 || r < 1 || r > 16 || p < 1 || p > 4) {
    return false;
  }

  const salt = Buffer.from(saltHex, 'hex');
  const expectedKey = Buffer.from(keyHex, 'hex');
  if (salt.length < 8 || expectedKey.length < 32) {
    return false;
  }

  try {
    const actualKey = await deriveKey(password, salt, expectedKey.length, {
      N,
      r,
      p,
    });
    if (actualKey.length !== expectedKey.length) {
      return false;
    }
    return timingSafeEqual(actualKey, expectedKey);
  } catch {
    return false;
  }
}

// 生成下发给浏览器Cookie的原始会话令牌（base64url 不含+ / =, 适合放进Cookie
export function generateSessionToken(): string {
  return randomBytes(SESSION_TOKEN_BYTES).toString('base64url');
}

// 计算存进device_session.token_hash的64位小写16进制SHA-256摘要
export function hashSessionToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}
