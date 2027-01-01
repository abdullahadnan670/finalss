CREATE TABLE IF NOT EXISTS hearing (
  id varchar PRIMARY KEY,
  state text NOT NULL
);

CREATE TABLE IF NOT EXISTS decision (
  seq serial PRIMARY KEY,
  hearing varchar NOT NULL REFERENCES hearing(id),
  version integer NOT NULL,
  actor varchar NOT NULL,
  key varchar NOT NULL,
  command text NOT NULL,
  snapshot text NOT NULL,
  "at" varchar NOT NULL,
  UNIQUE(hearing, version),
  UNIQUE(hearing, key)
);

CREATE INDEX IF NOT EXISTS idx_decision_hearing_version ON decision (hearing, version);

CREATE TABLE IF NOT EXISTS margin_note (
  uid varchar PRIMARY KEY,
  hearing varchar NOT NULL,
  actor varchar NOT NULL,
  payload text NOT NULL
);

CREATE TABLE IF NOT EXISTS dispatch (
  uid varchar PRIMARY KEY,
  hearing varchar NOT NULL,
  version integer NOT NULL,
  sent boolean NOT NULL DEFAULT false,
  attempts integer NOT NULL DEFAULT 0,
  quarantined boolean NOT NULL DEFAULT false,
  "traceId" varchar,
  "lastError" varchar
);

CREATE TABLE IF NOT EXISTS bulletin (
  uid varchar PRIMARY KEY,
  hearing varchar NOT NULL,
  version integer NOT NULL,
  summary text NOT NULL
);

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
