-- Better Auth SQLite core tables (v1.7.30)
CREATE TABLE IF NOT EXISTS "user" (
  "id" text NOT NULL PRIMARY KEY,
  "name" text NOT NULL,
  "email" text NOT NULL UNIQUE,
  "emailVerified" integer NOT NULL,
  "image" text,
  "createdAt" date NOT NULL,
  "updatedAt" date NOT NULL
);

CREATE TABLE IF NOT EXISTS "session" (
  "id" text NOT NULL PRIMARY KEY,
  "expiresAt" date NOT NULL,
  "token" text NOT NULL UNIQUE,
  "createdAt" date NOT NULL,
  "updatedAt" date NOT NULL,
  "ipAddress" text,
  "userAgent" text,
  "userId" text NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "session_userId_idx" ON "session" ("userId");

CREATE TABLE IF NOT EXISTS "account" (
  "id" text NOT NULL PRIMARY KEY,
  "accountId" text NOT NULL,
  "providerId" text NOT NULL,
  "userId" text NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  "accessToken" text,
  "refreshToken" text,
  "idToken" text,
  "accessTokenExpiresAt" date,
  "refreshTokenExpiresAt" date,
  "scope" text,
  "password" text,
  "createdAt" date NOT NULL,
  "updatedAt" date NOT NULL
);
CREATE INDEX IF NOT EXISTS "account_userId_idx" ON "account" ("userId");

CREATE TABLE IF NOT EXISTS "verification" (
  "id" text NOT NULL PRIMARY KEY,
  "identifier" text NOT NULL,
  "value" text NOT NULL,
  "expiresAt" date NOT NULL,
  "createdAt" date NOT NULL,
  "updatedAt" date NOT NULL
);
CREATE INDEX IF NOT EXISTS "verification_identifier_idx" ON "verification" ("identifier");

-- Lectern pilot invites and credit metering
CREATE TABLE IF NOT EXISTS "invites" (
  "code_hash" text NOT NULL PRIMARY KEY,
  "code_prefix" text NOT NULL,
  "label" text NOT NULL,
  "initial_microcredits" integer NOT NULL,
  "max_uses" integer NOT NULL DEFAULT 1,
  "uses" integer NOT NULL DEFAULT 0,
  "created_at" integer NOT NULL,
  "expires_at" integer,
  "revoked_at" integer
);
CREATE INDEX IF NOT EXISTS "invites_prefix_idx" ON "invites" ("code_prefix");

CREATE TABLE IF NOT EXISTS "credit_accounts" (
  "user_id" text NOT NULL PRIMARY KEY REFERENCES "user" ("id") ON DELETE CASCADE,
  "invite_hash" text,
  "balance_microcredits" integer NOT NULL,
  "initial_microcredits" integer NOT NULL,
  "suspended" integer NOT NULL DEFAULT 0,
  "created_at" integer NOT NULL,
  "updated_at" integer NOT NULL
);

CREATE TABLE IF NOT EXISTS "credit_reservations" (
  "id" text NOT NULL PRIMARY KEY,
  "user_id" text NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  "amount_microcredits" integer NOT NULL,
  "expires_at" integer NOT NULL
);
CREATE INDEX IF NOT EXISTS "credit_reservations_user_idx" ON "credit_reservations" ("user_id", "expires_at");

CREATE TABLE IF NOT EXISTS "usage_events" (
  "id" text NOT NULL PRIMARY KEY,
  "user_id" text NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  "endpoint" text NOT NULL,
  "model" text NOT NULL,
  "input_tokens" integer NOT NULL DEFAULT 0,
  "cached_input_tokens" integer NOT NULL DEFAULT 0,
  "output_tokens" integer NOT NULL DEFAULT 0,
  "service_tier" text,
  "cost_usd" real NOT NULL DEFAULT 0,
  "credits_microcredits" integer NOT NULL DEFAULT 0,
  "http_status" integer NOT NULL,
  "created_at" integer NOT NULL
);
CREATE INDEX IF NOT EXISTS "usage_events_user_idx" ON "usage_events" ("user_id", "created_at");
CREATE INDEX IF NOT EXISTS "usage_events_created_idx" ON "usage_events" ("created_at");
