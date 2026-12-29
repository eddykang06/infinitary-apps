import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { integrationKeys } from "../../../tests/helpers/integrationKeys";
import { type KeyedService, keyedService } from "../../../tests/helpers/keyedServices";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { PROVIDERS } from "../../../worker-environments/drivers/cloud/providers.ts";
import { wordSaid } from "../../shared/i18n/said";
import { CloudSpendingStore } from "../storage/cloudSpendingStore";
import { type AppDatabase, openInMemoryDatabase } from "../storage/db";
import { type CloudSandboxes, cloudSandboxes } from "./cloudSandboxes";

/**
 * INF-18980's goal: "Each provider's key is kept in Secrets and never enters
 * the environment", "The app asks once per project before that project's code
 * first leaves the computer" and "Each project has a spending limit"; INF-18770's
 * approved plan: a task that cannot start says why by name. Secrets is the
 * real controller over disposable custody, the settings the real tables, and
 * the provider a local server that takes one key.
 */

const KEY = "e2b_invented-key-for-tests";

let stand: KeyedService;
let secrets: ReturnType<typeof integrationKeys>;
let db: AppDatabase;
let cloud: CloudSandboxes;

beforeEach(async () => {
  stand = await keyedService("e2b", KEY);
  secrets = integrationKeys();
  db = openInMemoryDatabase();
  cloud = cloudSandboxes({
    db,
    secrets: secrets.keys,
    dataDir: scratchDir("cloud-keys-"),
    resourcesDir: ".",
    repoOf: (taskId) => (taskId === "task" ? "website" : undefined),
    address: stand.url,
    log: () => {},
  });
});

afterEach(async () => {
  await stand.close();
  db.close();
});

const MISSING = {
  key: "E2B needs an API key before this task can start there. Add it in the project’s settings, under Runs in, then start the task again.",
  refused:
    "E2B refused its API key. Add a working one in the project’s settings, under Runs in, then start the task again.",
  yes: "This project’s code may not go to E2B yet. Allow it in the project’s settings, under Runs in, then start the task again.",
  room: "This project’s monthly limit of $1 for cloud sandboxes has no room for another one. Raise it in the project’s settings, or wait for next month.",
};

const refused = () => {
  const said = cloud.refusal("e2b", "task");
  return said && wordSaid(said);
};

describe("a cloud provider's key", () => {
  it("is kept in Secrets alone, trimmed, once the provider took it", async () => {
    expect(await cloud.addKey("e2b", `  ${KEY}\n`)).toBe("added");
    expect(stand.asked.map(({ key }) => key)).toEqual([KEY]);
    expect(cloud.accounts()).toEqual({
      canKeep: true,
      keys: { e2b: "kept", boat: "none", agent37: "none" },
    });
    const [entry] = await secrets.entries();
    expect(entry).toMatchObject({ consumer: "cloud-sandboxes" });
    expect(db.serialize().toString("latin1")).not.toContain(KEY);
    // The person's own click on Save was the consent.
    expect(secrets.cards).toEqual([]);
  });

  it("is kept nowhere when the provider refuses it", async () => {
    expect(await cloud.addKey("e2b", "e2b_another-key")).toBe("refused");
    expect(cloud.accounts().keys.e2b).toBe("none");
    expect(await secrets.entries()).toEqual([]);
  });

  it("takes the place of the one before, which Secrets then forgets, and Remove forgets it too", async () => {
    await cloud.addKey("e2b", KEY);
    const [before] = await secrets.entries();
    stand.takes("e2b_a-newer-key");
    await cloud.addKey("e2b", "e2b_a-newer-key");
    const entries = await secrets.entries();
    expect(entries).toHaveLength(1);
    expect(entries[0]?.ref).not.toBe(before?.ref);
    await cloud.removeKey("e2b");
    expect(await secrets.entries()).toEqual([]);
    expect(cloud.accounts().keys.e2b).toBe("none");
  });
});

// Found in review: a window that had read an older limit put it back as it saved the lease.
it("changes one limit and leaves the other as another window set it", () => {
  cloud.choose("website", { allow: "e2b", limitUsd: 40, leaseMinutes: 60 });
  const terms = () => {
    const { allowed, limitUsd, leaseMinutes } = cloud.project("website");
    return { allowed, limitUsd, leaseMinutes };
  };
  cloud.choose("website", { limitUsd: 5 });
  expect(terms()).toEqual({ allowed: ["e2b"], limitUsd: 5, leaseMinutes: 60 });
  cloud.choose("website", { leaseMinutes: 15 });
  expect(terms()).toEqual({ allowed: ["e2b"], limitUsd: 5, leaseMinutes: 15 });
  cloud.choose("website", { allow: "boat" });
  expect(terms()).toEqual({ allowed: ["e2b", "boat"], limitUsd: 5, leaseMinutes: 15 });
});

describe("a task that cannot start at its cloud provider", () => {
  it("names what is missing in turn: a key, the project's yes, then room under its limit", async () => {
    expect(refused()).toBe(MISSING.key);
    await cloud.addKey("e2b", KEY);
    expect(refused()).toBe(MISSING.yes);
    cloud.choose("website", { allow: "boat", limitUsd: 1, leaseMinutes: 60 });
    expect(refused()).toBe(MISSING.yes);
    cloud.choose("website", { allow: "e2b", limitUsd: 1, leaseMinutes: 60 });
    expect(refused()).toBeUndefined();

    // Five hours of a machine as large as E2B's default leave no room for another's first lease.
    const { price, size } = PROVIDERS.e2b({
      withKey: () => Promise.reject(),
      folder: ".",
      env: () => ({}),
    });
    const spent = new CloudSpendingStore(db);
    expect(spent.reserve("website", "infinitary-other-1", price(size({})), 5 * 3_600_000).ok).toBe(
      true,
    );
    expect(refused()).toBe(MISSING.room);
  });

  it("says the provider refused its key, once a request of the app's own came back so", async () => {
    await cloud.addKey("e2b", KEY);
    cloud.choose("website", { allow: "e2b", limitUsd: 10, leaseMinutes: 60 });
    stand.takes("e2b_the-key-was-revoked");
    const hosts = cloud.hosts("e2b", {
      rest: async () => {},
      woke: async () => {},
      works: async () => {},
    });
    await expect(hosts.work.list()).rejects.toThrow();
    await hosts.close();
    expect(cloud.accounts().keys.e2b).toBe("refused");
    expect(refused()).toBe(MISSING.refused);
  });
});
