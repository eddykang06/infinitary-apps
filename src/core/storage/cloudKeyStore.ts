import type { CloudKey } from "@shared/cloudSandboxes";
import type { CloudProvider } from "@shared/runsIn";
import type { AppDatabase } from "./db";
import { prepared } from "./statements";

type Row = { provider: string; ref: string; refused: number };

/** Which entry in Secrets holds each cloud provider's key (docs/saved-data/cloud-sandboxes.md), never the key. */
export class CloudKeyStore {
  constructor(private readonly db: AppDatabase) {}

  /** Every key kept, those of a provider only a newer build knows among them, so that Secrets forgets none of them. */
  all(): { provider: string; ref: string }[] {
    // i18n-exempt: SQL, never shown
    return prepared(this.db, "SELECT provider, ref, refused FROM cloud_keys").all() as Row[];
  }

  refOf(provider: CloudProvider): string | undefined {
    return this.row(provider)?.ref;
  }

  stateOf(provider: CloudProvider): CloudKey {
    const row = this.row(provider);
    if (!row) return "none";
    return row.refused ? "refused" : "kept";
  }

  /** Answers the entry it replaced, for its caller to forget. */
  set(provider: CloudProvider, ref: string): string | undefined {
    const replaced = this.refOf(provider);
    prepared(
      this.db,
      // i18n-exempt: SQL, never shown
      "INSERT OR REPLACE INTO cloud_keys (provider, ref, refused) VALUES (?, ?, 0)",
    ).run(provider, ref);
    return replaced === ref ? undefined : replaced;
  }

  /** Answers the entry it named, for its caller to forget. */
  remove(provider: CloudProvider): string | undefined {
    const ref = this.refOf(provider);
    // i18n-exempt: SQL, never shown
    prepared(this.db, "DELETE FROM cloud_keys WHERE provider = ?").run(provider);
    return ref;
  }

  /** Whether the provider turned down the key under `ref`; one replaced since is left alone. */
  mark(ref: string, refused: boolean): void {
    prepared(
      this.db,
      // i18n-exempt: SQL, never shown
      "UPDATE cloud_keys SET refused = ? WHERE ref = ? AND refused <> ?",
    ).run(Number(refused), ref, Number(refused));
  }

  private row(provider: CloudProvider): Row | undefined {
    return prepared(
      this.db,
      // i18n-exempt: SQL, never shown
      "SELECT provider, ref, refused FROM cloud_keys WHERE provider = ?",
    ).get(provider) as Row | undefined;
  }
}
