import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import type { CloudAccounts, CloudKeyAdded } from "@shared/cloudSandboxes";
import * as m from "@shared/i18n/messages.generated";
import {
  CLOUD_PROVIDERS,
  type CloudProvider,
  isCloudProvider,
  RUNTIME_NAMES,
} from "@shared/runsIn";
import type { SecretConsumer } from "@shared/secrets";
import type { WithKey } from "../../../worker-environments/drivers/cloud/provider.ts";
import { ORIGINS, PROVIDERS } from "../../../worker-environments/drivers/cloud/providers.ts";
import { providerFailed } from "../../../worker-environments/lib/protocol.ts";
import { hostEnv } from "../hostEnv";
import type { IntegrationKeys } from "../integrations/secrets";
import type { SecretBroker } from "../secrets/brokers";
import { canonical, sha256 } from "../secrets/custody";
import type { KeyPlace } from "../secrets/keyPlaces";
import type { CloudKeyStore } from "../storage/cloudKeyStore";

/** The broker every use of a cloud provider's key goes through (docs/secrets.md, "App sign-ins"). */
export const CLOUD_BROKER = "cloud-sandboxes";
const CLOUD_CONSUMER = "cloud-sandboxes" satisfies SecretConsumer;

export type CloudKeysDeps = {
  secrets: Pick<
    IntegrationKeys,
    "shown" | "keepHidden" | "forgetHidden" | "registerBroker" | "registerPlace" | "use"
  >;
  store: CloudKeyStore;
  /** Answers in every provider's place in a development run or a test. */
  address?: string | undefined;
};

export type CloudKeys = {
  accounts(): CloudAccounts;
  /** Tries the key with its provider, then keeps it in Secrets. */
  add(provider: CloudProvider, key: string): Promise<CloudKeyAdded>;
  remove(provider: CloudProvider): Promise<void>;
  /** The one way the driver uses the key, which stays in this process. */
  withKey(provider: CloudProvider): WithKey;
};

/** One use of the key as it waits for Secrets to apply it. */
type Waiting = { provider: CloudProvider; ref: string; apply: (key: string) => Promise<void> };

/**
 * The key of each cloud provider a person has an account with
 * (docs/worker-environments.md, "Cloud sandboxes"): a hidden entry of the
 * `cloud-sandboxes` consumer, spent only through this broker for the
 * driver's own requests to that provider. No environment, program or agent
 * is ever given one.
 */
export function cloudKeys(deps: CloudKeysDeps): CloudKeys {
  const { secrets, store } = deps;
  const waiting = new Map<string, Waiting>();
  secrets.registerBroker(broker(deps, waiting));
  secrets.registerPlace?.(place(deps));
  return {
    accounts: () => ({
      canKeep: secrets.shown(),
      keys: Object.fromEntries(
        CLOUD_PROVIDERS.map((provider) => [provider, store.stateOf(provider)]),
      ) as CloudAccounts["keys"],
    }),
    async add(provider, given) {
      const key = given.trim();
      if (!key) return "empty";
      if (!secrets.shown()) return "no-secrets";
      if ((await tried(deps, provider, key)) === "refused") return "refused";
      const ref = await secrets.keepHidden({
        label: m.settingsCloudKeyLabel({ provider: RUNTIME_NAMES[provider] }),
        value: Buffer.from(key, "utf8"),
        consumer: CLOUD_CONSUMER,
      });
      if (!ref) return "locked";
      const replaced = store.set(provider, ref);
      if (replaced) await secrets.forgetHidden(replaced).catch(() => false);
      return "added";
    },
    async remove(provider) {
      const ref = store.remove(provider);
      // A forget refused now leaves the entry unnamed: Secrets forgets it when it next opens.
      if (ref) await secrets.forgetHidden(ref).catch(() => false);
    },
    withKey:
      (provider) =>
      async <T>(use: (key: string) => Promise<T>, refused?: (answer: T) => boolean) => {
        const name = RUNTIME_NAMES[provider];
        const ref = store.refOf(provider);
        // i18n-exempt: a command's own failure, which its crewmate reads in English
        if (!ref) throw providerFailed(`${name} has no key in Settings`, false);
        let came: { answer: T } | { error: unknown } | undefined;
        const call = randomUUID();
        waiting.set(call, {
          provider,
          ref,
          apply: async (key) => {
            came = await use(key).then(
              (answer) => ({ answer }),
              (error: unknown) => ({ error }),
            );
          },
        });
        try {
          await secrets.use({
            id: call,
            reason: m.settingsCloudUseReason({ provider: name }),
            broker: CLOUD_BROKER,
            input: { call },
          });
        } finally {
          waiting.delete(call);
        }
        // i18n-exempt: a command's own failure, which its crewmate reads in English
        if (!came) throw providerFailed(`${name}'s key could not be read from Secrets`, true);
        if ("error" in came) throw came.error;
        // An answer that says nothing of the key leaves its mark as it is.
        if (refused) store.mark(ref, refused(came.answer));
        return came.answer;
      },
  };
}

/** Asks the provider what the key's account holds, which costs nothing and changes nothing. */
async function tried(
  { address }: CloudKeysDeps,
  provider: CloudProvider,
  key: string,
): Promise<"taken" | "refused" | "unanswered"> {
  let refusal = false;
  const asked = PROVIDERS[provider]({
    withKey: async (use, refused) => {
      const answer = await use(key);
      refusal = refused?.(answer) ?? false;
      return answer;
    },
    // A list opens no connection to a machine, so nothing is written there.
    folder: tmpdir(),
    env: () => hostEnv(),
    ...(address ? { address } : {}),
  });
  try {
    await asked.list("environment", "none");
    return "taken";
  } catch {
    return refusal ? "refused" : "unanswered";
  }
}

/** A kept secret given as a provider's key (docs/secrets.md, "The other places a key goes"). */
function place(deps: CloudKeysDeps): KeyPlace {
  const { secrets, store } = deps;
  return {
    id: "cloud-sandboxes",
    // i18n-exempt: served to the asking agent, which reads English
    takes: `name, a cloud provider: ${CLOUD_PROVIDERS.join(", ")}`,
    reads: ["name"],
    find({ name }) {
      // i18n-exempt: served to the asking agent, which reads English
      if (!isCloudProvider(name)) return { refused: "it needs one of its providers as name" };
      const label = RUNTIME_NAMES[name];
      const url = deps.address ?? ORIGINS[name];
      return {
        name: label,
        field: m.accountsCustomApiKeyLabel(),
        sentTo: [new URL(url).origin],
        adds: false,
        replaces: Boolean(store.refOf(name)),
        at: () => ({ provider: name, url, key: store.refOf(name) ?? null }),
        async give({ value, keep }) {
          if ((await tried(deps, name, value.toString("utf8"))) !== "taken")
            // i18n-exempt: never shown; a give that throws says only that the service did not take the key
            throw new Error("The provider did not take the key.");
          const replaced = store.set(
            name,
            await keep(m.settingsCloudKeyLabel({ provider: label }), CLOUD_CONSUMER),
          );
          if (replaced) await secrets.forgetHidden(replaced).catch(() => false);
        },
      };
    },
    holding: (refs) =>
      CLOUD_PROVIDERS.filter((provider) => refs.includes(store.refOf(provider) ?? "")).map(
        (provider) => RUNTIME_NAMES[provider],
      ),
    // The refusal was of the earlier value.
    replaced(refs) {
      for (const ref of refs) store.mark(ref, false);
    },
  };
}

/** One request of the driver's, its key applied inside Secrets; the journal keeps only which provider it was for. */
function broker(
  { store, address }: CloudKeysDeps,
  waiting: ReadonlyMap<string, Waiting>,
): SecretBroker {
  return {
    id: CLOUD_BROKER,
    signIn: true,
    keeps: { consumer: CLOUD_CONSUMER, named: () => store.all().map(({ ref }) => ref) },
    async prepare(input) {
      const asked = input && typeof input === "object" && !Array.isArray(input) ? input : undefined;
      const call = asked?.call;
      const use = typeof call === "string" ? waiting.get(call) : undefined;
      if (!use) return undefined;
      const { provider, ref } = use;
      const name = RUNTIME_NAMES[provider];
      return {
        facts: {
          broker: CLOUD_BROKER,
          label: m.settingsCloudHeading(),
          destination: new URL(address ?? ORIGINS[provider]).origin,
          operation: m.settingsCloudUseOperation({ provider: name }),
          inputDigest: sha256(canonical({ provider })),
          read: false,
          result: m.settingsCloudUseResult(),
          secrets: { key: ref },
        },
        async run({ key }) {
          // i18n-exempt: never shown; the driver says the key could not be read
          if (!key) throw new Error("Credential unavailable.");
          await use.apply(key.toString("utf8"));
          return null;
        },
      };
    },
  };
}
