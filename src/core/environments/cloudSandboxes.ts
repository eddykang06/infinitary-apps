import { join } from "node:path";
import type {
  CloudAccounts,
  CloudChoice,
  CloudKeyAdded,
  CloudProject,
} from "@shared/cloudSandboxes";
import { formatUsd } from "@shared/costLimit";
import { type CloudProvider, RUNTIME_NAMES } from "@shared/runsIn";
import { PROVIDERS } from "../../../worker-environments/drivers/cloud/providers.ts";
import { type SaidPart, saidPart } from "../../shared/i18n/said";
import { hostEnv } from "../hostEnv";
import { CloudKeyStore } from "../storage/cloudKeyStore";
import { CloudSpendingStore } from "../storage/cloudSpendingStore";
import type { AppDatabase } from "../storage/db";
import { type CloudHosts, cloudHosts } from "./cloudDriver";
import { type CloudKeysDeps, cloudKeys } from "./cloudKeys";
import { GRANT_MS, type MachineHooks } from "./cloudMachines";
import { containerOwner, ENVIRONMENTS_DIR } from "./environmentFolders";

/** The cloud providers of the person's first mate, on the one computer that holds their keys. */
export type CloudSandboxes = {
  /** The ways into a provider's machines, for `TaskEnvironments`. */
  hosts(provider: CloudProvider, hooks: MachineHooks): CloudHosts;
  /** What a person has to do before this task can start there; undefined when nothing. */
  refusal(provider: CloudProvider, taskId: string): SaidPart | undefined;
  accounts(): CloudAccounts;
  addKey(provider: CloudProvider, key: string): Promise<CloudKeyAdded>;
  removeKey(provider: CloudProvider): Promise<void>;
  project(repoId: string): CloudProject;
  /** The person's own click, and nothing else, calls it. */
  choose(repoId: string, choice: CloudChoice): CloudProject;
};

export function cloudSandboxes(options: {
  db: AppDatabase;
  secrets: CloudKeysDeps["secrets"];
  dataDir: string;
  resourcesDir: string;
  /** The project of a task. */
  repoOf: (taskId: string) => string | undefined;
  /** Answers in every provider's place in a development run. */
  address?: string | undefined;
  log: (line: string) => void;
}): CloudSandboxes {
  const { db, secrets, dataDir, resourcesDir, repoOf, address, log } = options;
  const spending = new CloudSpendingStore(db);
  const store = new CloudKeyStore(db);
  const keys = cloudKeys({ secrets, store, address });
  const stateDir = join(dataDir, ENVIRONMENTS_DIR);
  return {
    hosts: (provider, hooks) =>
      cloudHosts({
        provider,
        stateDir,
        execScript: join(resourcesDir, "worker-environments", "drivers", "cloud", "exec.sh"),
        owner: containerOwner(dataDir),
        withKey: keys.withKey(provider),
        spending,
        repoOf,
        hooks,
        log,
        ...(address ? { address } : {}),
      }),
    refusal(kind, taskId) {
      const provider = RUNTIME_NAMES[kind];
      const key = store.stateOf(kind);
      if (key === "none") return saidPart("crewmateCloudNoKey", { provider });
      if (key === "refused") return saidPart("crewmateCloudKeyRefused", { provider });
      const repoId = repoOf(taskId);
      const terms = repoId === undefined ? undefined : spending.view(repoId);
      if (!terms?.allowed.includes(kind)) return saidPart("crewmateCloudNotAllowed", { provider });
      const { price, size } = PROVIDERS[kind]({
        withKey: keys.withKey(kind),
        folder: stateDir,
        env: () => hostEnv(),
      });
      const { hour, afterLease } = price(size({}));
      const hours = (terms.leaseMinutes * 60_000 + GRANT_MS) / 3_600_000;
      if (terms.usedUsd + hour * hours + afterLease > terms.limitUsd)
        return saidPart("crewmateCloudLimit", { limit: formatUsd(terms.limitUsd) });
      return undefined;
    },
    accounts: keys.accounts,
    addKey: keys.add,
    removeKey: keys.remove,
    project: (repoId) => spending.view(repoId),
    choose(repoId, { allow, ...limits }) {
      spending.setTerms(repoId, limits, allow);
      return spending.view(repoId);
    },
  };
}
