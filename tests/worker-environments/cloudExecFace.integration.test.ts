import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { type AddressInfo, connect } from "node:net";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { text } from "node:stream/consumers";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { Agent37 } from "../../worker-environments/drivers/cloud/agent37.ts";
import type { CloudDriver, Running } from "../../worker-environments/drivers/cloud/driver.ts";
import { ExecGate } from "../../worker-environments/drivers/cloud/gate.ts";
import { Ssh, type SshAddress } from "../../worker-environments/drivers/cloud/ssh.ts";
import { providerFailed } from "../../worker-environments/lib/protocol.ts";
import { scratchDir } from "../helpers/scratchDirs";

/**
 * Intent: "E2B uses its own process stream. boat.dev and Agent37 use SSH for
 * live input" (INF-18980) on the standard's exec face
 * (worker-environments/README.md, "The exec face"): the way from a process
 * here to a command at a provider, whose far end these tests hold.
 */

const over: (() => unknown)[] = [];
afterEach(async () => {
  for (const end of over.splice(0).reverse()) await end();
});

type Inside = {
  id: string;
  words: readonly string[];
  values: Readonly<Record<string, string>>;
  stdin: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
  stopped: boolean;
  end(code: number | Error): void;
};

/** The exec face, and the command as the machine would see it once it runs there. */
async function face(refusal?: Error) {
  let arrived = (_: Inside) => {};
  const inside = new Promise<Inside>((resolve) => {
    arrived = resolve;
  });
  const exec: CloudDriver["exec"] = async (id, words, values = {}) => {
    if (refusal) throw refusal;
    const [stdin, stdout, stderr] = [new PassThrough(), new PassThrough(), new PassThrough()];
    let end: Inside["end"] = () => {};
    const ended = new Promise<number>((resolve, reject) => {
      end = (code) => {
        stdout.end();
        stderr.end();
        if (typeof code === "number") resolve(code);
        else reject(code);
      };
    });
    ended.catch(() => {});
    const one: Inside = { id, words, values, stdin, stdout, stderr, stopped: false, end };
    arrived(one);
    const stop = async () => {
      one.stopped = true;
      end(143);
    };
    return { stdin, stdout, stderr, ended, drop: () => {}, stop } satisfies Running;
  };
  const gate = new ExecGate({ exec } as CloudDriver);
  over.push(() => gate.close());
  await gate.open();
  const socket = gate.path;
  const run = (args: string[], env: Record<string, string> = {}): ChildProcess => {
    const script = resolve("worker-environments/drivers/cloud/exec.sh");
    const child = spawn("/bin/sh", [script, socket, "exec", ...args], {
      env: { PATH: "/usr/bin:/bin", ...env },
    });
    over.push(() => child.kill("SIGKILL"));
    return child;
  };
  return { run, inside };
}

const codeOf = (child: ChildProcess) =>
  new Promise<number | null>((resolve) => child.once("close", resolve));
const chunk = (from: NodeJS.ReadableStream) =>
  new Promise<string>((resolve) => from.once("data", (data) => resolve(String(data))));

describe.skipIf(process.platform === "win32")("the cloud driver's exec", () => {
  it("hands on every word and value as given, both outputs apart, and the command's own code", async () => {
    const { run, inside } = await face();
    const words = ["printf", "", "two words", "line\nline", "$HOME `x` '\"", "é"];
    const given = { user: "a b", tag: "line\nline\n", code: "", API_KEY: "s3cret=$x", words: "w" };
    const names = Object.keys(given).flatMap((name) => ["--env", name]);
    const child = run([...names, "an-environment", "--", ...words], given);
    const [out, err, code] = [
      text(child.stdout as NodeJS.ReadableStream as never),
      text(child.stderr as NodeJS.ReadableStream as never),
      codeOf(child),
    ];
    const command = await inside;
    expect(command).toMatchObject({ id: "an-environment", words, values: given });
    command.stdout.write("out");
    command.stderr.write("err");
    command.end(7);
    expect([await out, await err, await code]).toEqual(["out", "err", 7]);
  });

  it("carries a line each way while both the command and its input stay open", async () => {
    const { run, inside } = await face();
    const child = run(["an-environment", "--", "cat"]);
    const command = await inside;
    child.stdin?.write("a question\n");
    expect(await chunk(command.stdin)).toBe("a question\n");
    command.stdout.write("an answer\n");
    expect(await chunk(child.stdout as NodeJS.ReadableStream)).toBe("an answer\n");
    const code = codeOf(child);
    command.end(0);
    expect(await code).toBe(0);
  });

  it("ends the command at the provider when it is told to end", async () => {
    const { run, inside } = await face();
    const child = run(["an-environment", "--", "sleep", "60"]);
    const command = await inside;
    command.stdout.write("started");
    await chunk(child.stdout as NodeJS.ReadableStream);
    const code = codeOf(child);
    child.kill("SIGTERM");
    expect(await code).toBe(143);
    expect(command.stopped).toBe(true);
  });

  it("tells a command that never started, and one whose machine went away, as a failure and not as its code", async () => {
    const failure = { kind: "provider", message: "the environment has stopped", retry: false };
    const lost = providerFailed(failure.message, failure.retry);
    const file = join(scratchDir("exec-face-"), "failure");

    const never = await face(lost);
    expect(await codeOf(never.run(["--failure-file", file, "gone", "--", "true"]))).toBe(125);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(failure);

    const cut = await face();
    const code = codeOf(cut.run(["--failure-file", `${file}-2`, "an-environment", "--", "true"]));
    (await cut.inside).end(lost);
    expect(await code).toBe(125);
    expect(JSON.parse(readFileSync(`${file}-2`, "utf8"))).toEqual(failure);
  });
});

it("reaches an Agent37 machine's SSH server with the key on the connection alone", async () => {
  const seen: (string | undefined)[] = [];
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  over.push(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  server.on("connection", (way, request) => {
    seen.push(`${request.url} ${request.headers["x-agent37-key"]}`);
    // As a real SSH server does, it speaks first, in binary, and waits for no message to be whole.
    way.send(Buffer.from("SSH-2.0-far\r\n"));
    way.on("message", (data: Buffer) => way.send(Buffer.concat([Buffer.from([0, 255]), data])));
  });
  let met: Buffer | undefined;
  class Client extends Ssh {
    override async open(_machine: string, address: SshAddress): Promise<never> {
      const socket = connect(address.port, address.host);
      over.push(() => socket.destroy());
      const parts: Buffer[] = [];
      met = await new Promise<Buffer>((resolve) => {
        socket.on("data", (data) => {
          if (parts.length === 0) socket.write(Buffer.from([1, 128]));
          parts.push(data);
          const all = Buffer.concat(parts);
          if (all.length >= 17) resolve(all);
        });
      });
      throw new Error("seen");
    }
  }
  const address = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const agent37 = new Agent37(
    (use) => use("the-key"),
    new Client(scratchDir("agent37-"), () => ({})),
    { machine: (handle) => `${address}/${handle}` },
  );
  over.push(() => agent37.forget("m1"));
  await expect(agent37.open("m1", "true")).rejects.toThrow("seen");
  expect(seen).toEqual(["/m1 the-key"]);
  expect(met).toEqual(
    Buffer.concat([Buffer.from("SSH-2.0-far\r\n"), Buffer.from([0, 255, 1, 128])]),
  );
});

it("runs no program on this computer that a provider's address for a machine names", async () => {
  // A bug found reading the driver: a host that starts with a dash was an option of `ssh`'s.
  const folder = scratchDir("ssh-address-");
  const ran = join(folder, "ran");
  const ssh = new Ssh(join(folder, "state"), () => ({ PATH: process.env.PATH }));
  const open = (machine: string, host: string) =>
    ssh
      .open(machine, { host, port: 9, user: "user", hostKey: "ssh-ed25519 AAAA" }, "true")
      .then(({ ended }) => ended);
  await expect(open("m1", `-oProxyCommand=touch ${ran}`)).rejects.toThrow(
    "the provider gave an address that is none",
  );
  await expect(open("x/../../ran", "127.0.0.1")).rejects.toThrow(
    "the provider gave an address that is none",
  );
  expect(existsSync(ran)).toBe(false);
});
