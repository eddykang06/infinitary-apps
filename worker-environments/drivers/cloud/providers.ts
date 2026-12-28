import { Agent37 } from "./agent37.ts";
import { Boat } from "./boat.ts";
import { E2b } from "./e2b.ts";
import type { Provider, ProviderName, WithKey } from "./provider.ts";
import { type ChildEnv, Ssh } from "./ssh.ts";

export type Setting = {
  withKey: WithKey;
  /** Where this provider's SSH key and known machines are kept. */
  folder: string;
  env: ChildEnv;
};

export const PROVIDERS: Record<ProviderName, (setting: Setting) => Provider> = {
  e2b: ({ withKey }) => new E2b(withKey),
  boat: ({ withKey, folder, env }) => new Boat(withKey, new Ssh(folder, env)),
  agent37: ({ withKey, folder, env }) => new Agent37(withKey, new Ssh(folder, env)),
};
