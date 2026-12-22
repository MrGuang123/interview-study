const { resolve } = require('node:path');
const { config } = require('dotenv');

// 加载core-api自己的本地.env（不会覆盖命令行显示传入的环境变量，如NODE_ENV=production）
config({ path: resolve(__dirname, '../.env') });

const { PrismaService } = require('../dist/database/prisma.service');
const { UserStatus } = require('../dist/generated/prisma/client');
const {
  hashPassword,
  normalizeEmail,
} = require('../dist/modules/identity/auth-crypto');

// 强制要求密码从本地环境变量传入，避免默认测试密码写死进代码库
function readSeedPassword(envName) {
  const value = process.env[envName];
  if (!value || value.length < 10) {
    throw new Error(`${envName} must be set and at least 10 characters long`);
  }

  return value;
}

async function seedAccount(prisma, account) {
  const email = normalizeEmail(account.email);
  const passwordHash = await hashPassword(account.password);

  // 放进同一事务：如果创建凭据失败，新建的User也会一起回滚，不会留下孤儿用户
  return prisma.$transaction(async (tx) => {
    const existing = await tx.passwordCredential.findUnique({
      where: { email },
      select: { id: true, userId: true },
    });

    if (existing) {
      await tx.user.update({
        where: { id: existing.userId },
        data: {
          displayName: account.displayName,
          status: UserStatus.ACTIVE,
        },
      });
      await tx.passwordCredential.update({
        where: { id: existing.id },
        data: { passwordHash },
      });
      return 'updated';
    }

    const user = await tx.user.create({
      data: {
        displayName: account.displayName,
        status: UserStatus.ACTIVE,
      },
      select: { id: true },
    });

    await tx.passwordCredential.create({
      data: {
        userId: user.id,
        email,
        passwordHash,
      },
    });
    return 'created';
  });
}

async function main() {
  // 双重安全门禁：生产环境或未显式允许时直接拒绝执行
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to run dev seed when NODE_ENV=production');
  }
  if (process.env.ALLOW_DEV_SEED !== 'true') {
    throw new Error('Set ALLOW_DEV_SEED=true in local .env to run dev seed');
  }

  const accounts = [
    {
      email: 'alice@interview-forge.local',
      displayName: 'Alice (Dev)',
      password: readSeedPassword('DEV_SEED_ALICE_PASSWORD'),
    },
    {
      email: 'bob@interview-forge.local',
      displayName: 'Bob (Dev)',
      password: readSeedPassword('DEV_SEED_BOB_PASSWORD'),
    },
  ];

  const prisma = new PrismaService();
  try {
    await prisma.$connect();

    const results = [];
    for (const account of accounts) {
      const action = await seedAccount(prisma, account);
      // 只打印邮箱和操作结果，绝不打印密码或哈希
      results.push(`${account.email} (${action})`);
    }

    console.log(`Dev seed completed: ${results.join(', ')}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error('Dev seed failed');
  console.error(error instanceof Error ? error.message : 'Unknown error');
  process.exitCode = 1;
});
