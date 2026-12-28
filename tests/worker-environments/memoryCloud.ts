import { PassThrough } from "node:stream";
import type {
  Found,
  NewMachine,
  Provider,
  Stream,
} from "../../worker-environments/drivers/cloud/provider.ts";
import { providerFailed } from "../../worker-environments/lib/protocol.ts";
import { MemoryComputer } from "./memoryRuntime";

type Machine = Found & { key: string; leases: number };

/** One account at a cloud provider, and the computer whose driver processes share it and one ledger. */
export class MemoryCloud extends MemoryComputer {
  readonly machines = new Map<string, Machine>();
  /** Every machine ever made, which is what a provider bills for. */
  bought = 0;

  /** One driver process's provider. `step` runs before each operation and again before its answer arrives. */
  provider(
    by: string,
    step: () => Promise<void> = async () => {},
    lease: Provider["lease"] = "provider",
  ): Provider {
    const saw = (did: "create" | "start" | "remove" | "run", handle: string) =>
      this.events.push({ by, did, handle });
    const running = (handle: string): Machine => {
      const one = this.machines.get(handle);
      if (!one?.running) throw providerFailed("not running", true);
      return one;
    };
    const found = ({ handle, tags, running }: Machine): Found => ({ handle, tags, running });
    return {
      name: "e2b",
      title: "Memory",
      template: "base",
      platform: { os: "linux", arch: "amd64" },
      isolation: "vm",
      lease,
      longestLeaseSeconds: 3600,
      size: () => ({ cpus: 2, memoryMiB: 4096 }),
      price: () => ({ hour: 1, afterLease: 0 }),
      create: async ({ key, tags }: NewMachine) => {
        await step();
        let one = [...this.machines.values()].find((machine) => machine.key === key);
        if (!one) {
          const handle = `m${++this.bought}`;
          one = { handle, key, tags, running: true, leases: 1 };
          this.machines.set(handle, one);
          saw("create", handle);
        }
        const answer = found(one);
        await step();
        return answer;
      },
      inspect: async (handle) => {
        await step();
        const one = this.machines.get(handle);
        return one && found(one);
      },
      list: async (tag, value) => {
        await step();
        return [...this.machines.values()].filter(({ tags }) => tags[tag] === value).map(found);
      },
      remove: async (handle) => {
        await step();
        if (this.machines.delete(handle)) saw("remove", handle);
      },
      start: async (handle) => {
        await step();
        const one = this.machines.get(handle);
        if (!one) throw providerFailed("no such machine", false);
        one.running = true;
        one.leases++;
        saw("start", handle);
      },
      renew: async (handle) => {
        await step();
        running(handle).leases++;
      },
      open: async (handle): Promise<Stream> => {
        await step();
        running(handle);
        saw("run", handle);
        const [stdin, stdout, stderr] = [new PassThrough(), new PassThrough(), new PassThrough()];
        stdin.resume();
        stdout.end();
        stderr.end();
        return { stdin, stdout, stderr, ended: Promise.resolve(0), drop: () => {} };
      },
    };
  }
}
