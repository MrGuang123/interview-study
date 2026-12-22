import {
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  normalizeEmail,
  verifyPassword,
} from './auth-crypto';

describe('auth-crypto', () => {
  it('hashes passwords with a random salt and verifies matches', async () => {
    const hash1 = await hashPassword('Correct-Horse-Battery-1!');
    const hash2 = await hashPassword('Correct-Horse-Battery-1!');

    // 同一明文两次哈希结果必须不同（证明每次盐都是随机的）
    expect(hash1).not.toBe(hash2);
    expect(hash1.startsWith('scrypt$16384$8$1$')).toBe(true);
    // 确保不超过数据库password_credentials.password_hash VARCHAR(255)
    expect(hash1.length).toBeLessThanOrEqual(255);

    await expect(
      verifyPassword('Correct-Horse-Battery-1!', hash1),
    ).resolves.toBe(true);
    await expect(verifyPassword('Wrong-Password-1!', hash1)).resolves.toBe(
      false,
    );
  });

  it('returns false instead of throwing on malformed stored hashes', async () => {
    await expect(verifyPassword('any-password', 'plain-text')).resolves.toBe(
      false,
    );
    await expect(
      verifyPassword('any-password', 'scrypt$bad$8$1$abcd$1234'),
    ).resolves.toBe(false);
  });

  it('generates unique session tokens and hashes them into 64-char hex', () => {
    const token1 = generateSessionToken();
    const token2 = generateSessionToken();

    expect(token1).not.toBe(token2);

    const digest1 = hashSessionToken(token1);
    // 必须符合数据库CHECK("token_hash" ~ '^[0-9a-f]{64}$')
    expect(digest1).toMatch(/^[0-9a-f]{64}$/);
    // 同一token每次hash结果必须稳定一致，后续查库才能命中
    expect(hashSessionToken(token1)).toBe(digest1);
    expect(hashSessionToken(token2)).not.toBe(digest1);
  });

  it('normalizes email by trimming whitespace and lowercasing', () => {
    expect(normalizeEmail('  Alice@interview-Forge.Local  ')).toBe(
      'alice@interview-forge.local',
    );
  });
});
