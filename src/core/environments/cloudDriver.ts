import type { CloudProvider } from "@shared/runsIn";
import { CloudDriver } from "../../../worker-environments/drivers/cloud/driver.ts";
import { ExecGate } from "../../../worker-environments/drivers/cloud/gate.ts";
import type { WithKey } from "../../../worker-environments/drivers/cloud/provider.ts";
import { PROVIDERS } from "../../../worker-environments/drivers/cloud/providers.ts";
import { FileLedger, ledgerFolder } from "../../../worker-environments/drivers/container/ledger.ts";
import { hostEnv } from "../hostEnv";
import type { CloudSpendingStore } from "../storage/cloudSpendingStore";
import { CloudMachines, type MachineHooks } from "./cloudMachines";
import { handled } from "./containerDriver";
import { DriverHost, type HostSpec } from "./driverHost";
import { taskOfEnvironment } from "./environmentId";

/** The ways into one environment. A container's are one and the same, since it runs until it is closed. */
export type Hosts = {
  /** The crewmate's own commands, and every call about the environment itself. */
  work: DriverHost;
  /** The app's reading of what is inside. */
  look: DriverHost;
  /** What only accompanies one that runs, such as git's relay. */
  quiet: DriverHost;
};

export type CloudHostsOptions = {
  provider: CloudProvider;
  /** Where the driver keeps its record of each id, and boat.dev's and Agent37's SSH keys. */
  stateDir: string;
  execScript: string;
  owner: string;
  withKey: WithKey;
  spending: CloudSpendingStore;
  /** The project of a task. */
  repoOf: (taskId: string) => string | undefined;
  hooks: MachineHooks;
  /** Answers in the provider's place in a test. */
  address?: string;
  log?: (line: string) => void;
};

export type CloudHosts = Hosts & {
  /** The exec face and its words, for a command of the crewmate's own. */
  enter: readonly string[];
  /** What a new environment starts from, and the lease its project has. */
  spec: (id: string) => Pick<HostSpec, "base" | "lease">;
  close(): Promise<void>;
};

/**
 * A cloud provider's driver behind the same host as a container's. It runs in
 * this process, which alone holds the person's key; each command's shell
 * reaches it by a gate only this user can open.
 */
export function cloudHosts(options: CloudHostsOptions): CloudHosts {
  const { provider: name, stateDir, execScript, owner, log, address } = options;
  const folder = ledgerFolder(name, { WORKENV_DRIVER_STATE: stateDir });
  const provider = PROVIDERS[name]({
    withKey: options.withKey,
    folder,
    env: () => hostEnv(),
    ...(address === undefined ? {} : { address }),
  });
  const machines = new CloudMachines({
    driver: new CloudDriver(provider, new FileLedger(folder)),
    spending: options.spending,
    repoOf: (id) => options.repoOf(taskOfEnvironment(id)),
    hooks: options.hooks,
    ...(log ? { log } : {}),
  });
  const connection = handled(machines.handlers());
  const gates: ExecGate[] = [];
  const gate = (exec: CloudDriver["exec"]) => {
    const made = new ExecGate({ exec });
    gates.push(made);
    return made;
  };
  const host = (gate: ExecGate) => {
    let opened: Promise<void> | undefined;
    return new DriverHost({
      driver: { command: "/bin/sh", args: [execScript, gate.path] },
      owner,
      ...(log ? { log } : {}),
      connect: () => ({
        ...connection,
        // A host asks its driver who it is before its first command, so the gate is open by then.
        request: async (method, params) => {
          opened ??= gate.open();
          await opened;
          return connection.request(method, params);
        },
      }),
    });
  };
  const work = gate((...given) => machines.work(...given));
  return {
    work: host(work),
    look: host(gate((id, words) => machines.look(id, words))),
    quiet: host(gate((id, words) => machines.quiet(id, words))),
    enter: [execScript, work.path],
    spec: (id) => ({
      base: { template: provider.template },
      lease: { seconds: machines.leaseSeconds(id) },
    }),
    close: async () => {
      machines.dispose();
      await Promise.all(gates.map((one) => one.close()));
    },
  };
}
