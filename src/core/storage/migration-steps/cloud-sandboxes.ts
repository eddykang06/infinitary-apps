import type { Migration } from "../migration";

/**
 * What a person allows a project at cloud providers, and what its machines
 * there cost, and which entry in Secrets holds each provider's key
 * (docs/saved-data/cloud-sandboxes.md). Empty on every existing install,
 * where no project has a yes. `CloudSpendingStore` alone writes the first two
 * and `CloudKeyStore` the third; no published view reads them. Dropping the
 * three tables reverses it.
 */
// i18n-exempt: SQL, never shown
export const migration: Migration = `
  CREATE TABLE IF NOT EXISTS cloud_terms (
    repo_id TEXT NOT NULL PRIMARY KEY,
    allowed_json TEXT NOT NULL,
    limit_usd REAL NOT NULL,
    lease_minutes INTEGER NOT NULL
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS cloud_spending (
    environment TEXT NOT NULL,
    from_at INTEGER NOT NULL,
    until_at INTEGER NOT NULL,
    repo_id TEXT NOT NULL,
    month TEXT NOT NULL,
    hour_micros INTEGER NOT NULL,
    after_micros INTEGER NOT NULL,
    PRIMARY KEY (environment, from_at)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS cloud_spending_month ON cloud_spending (repo_id, month);
  CREATE TABLE IF NOT EXISTS cloud_keys (
    provider TEXT NOT NULL PRIMARY KEY,
    ref TEXT NOT NULL,
    refused INTEGER NOT NULL
  ) WITHOUT ROWID;
`;
