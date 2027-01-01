-- Migration 001: Safe for both fresh installations and databases with existing published hearings
BEGIN;

ALTER TABLE IF EXISTS dispatch ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0;
ALTER TABLE IF EXISTS dispatch ADD COLUMN IF NOT EXISTS quarantined boolean NOT NULL DEFAULT false;
ALTER TABLE IF EXISTS dispatch ADD COLUMN IF NOT EXISTS "traceId" varchar;
ALTER TABLE IF EXISTS dispatch ADD COLUMN IF NOT EXISTS "lastError" varchar;

CREATE INDEX IF NOT EXISTS idx_decision_hearing_version ON decision (hearing, version);

CREATE TABLE IF NOT EXISTS permit_job (
  id varchar PRIMARY KEY,
  hearing varchar NOT NULL,
  status varchar NOT NULL,
  "fencingToken" integer NOT NULL DEFAULT 0,
  "leaseHolder" varchar,
  "leaseExpiresAt" varchar,
  "charterSnapshot" text NOT NULL,
  progress text NOT NULL,
  result text,
  "failureReason" varchar,
  "createdAt" varchar NOT NULL
);

CREATE TABLE IF NOT EXISTS session_record (
  id varchar PRIMARY KEY,
  actor varchar NOT NULL,
  "refreshTokenHash" varchar NOT NULL,
  "expiresAt" varchar NOT NULL,
  revoked boolean NOT NULL DEFAULT false
);

COMMIT;
