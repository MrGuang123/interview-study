BEGIN;
-- CreateTable
CREATE TABLE "core"."password_credentials" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "password_hash" VARCHAR(255) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "password_credentials_pkey" PRIMARY KEY ("id"),
    -- 强制邮箱已转小写且无首尾空格，防止大小写绕过唯一索引
    CONSTRAINT "password_credentials_email_normalized"
      CHECK ("email" = lower(btrim("email")) AND char_length("email") > 0),
    -- 防止写入空字符串hash
    CONSTRAINT "password_credentials_hash_not_blank"
      CHECK (char_length(btrim("password_hash")) > 0)
);

-- CreateTable
CREATE TABLE "core"."device_sessions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "device_label" VARCHAR(120),
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "device_sessions_pkey" PRIMARY KEY ("id"),
    -- 必须是64位小写十六进制SHA-256，防止误存明文token
    CONSTRAINT "device_sessions_token_hash_hex"
      CHECK ("token_hash" ~ '^[0-9a-f]{64}$'),
    -- 到期时间必须晚于创建时间
    CONSTRAINT "device_sessions_expires_after_created"
      CHECK ("expires_at" > "created_at")
);

-- CreateIndex
CREATE UNIQUE INDEX "password_credentials_user_id_key" ON "core"."password_credentials"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "password_credentials_email_key" ON "core"."password_credentials"("email");

-- CreateIndex
CREATE UNIQUE INDEX "device_sessions_token_hash_key" ON "core"."device_sessions"("token_hash");

-- CreateIndex
CREATE INDEX "device_sessions_user_id_revoked_at_idx" ON "core"."device_sessions"("user_id", "revoked_at");

-- AddForeignKey
ALTER TABLE "core"."password_credentials" ADD CONSTRAINT "password_credentials_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "core"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core"."device_sessions" ADD CONSTRAINT "device_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "core"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

GRANT SELECT, INSERT, UPDATE
ON TABLE "core"."password_credentials"
TO forge_app;
GRANT SELECT, INSERT, UPDATE
ON TABLE "core"."device_sessions"
TO forge_app;

COMMIT;
