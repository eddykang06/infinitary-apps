import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { providerFailed } from "../../lib/protocol.ts";
import type { Stream } from "./provider.ts";

export type SshAddress = {
  host: string;
  port: number;
  user: string;
  /** The machine's own key, for a provider that tells it over its control address. */
  hostKey?: string;
};

/** The environment `ssh` and `ssh-keygen` run in. */
export type ChildEnv = () => NodeJS.ProcessEnv;

/** What `ssh` itself ends with when its connection failed, though a command can end with it too. */
const SSH_LOST = 255;
/**
 * A provider's word for a machine or its host becomes a word of `ssh`'s and a
 * file's name here. One that starts with a dash would be an option, which can
 * name a program to run on this computer.
 */
const PLAIN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
/** An unused connection ends by itself, so that nothing holds a machine awake. */
const IDLE_SECONDS = 60;

/**
 * The system's own `ssh` with one key pair for each provider's folder. Its
 * commands share one connection to each machine, so only the first waits for
 * the handshake.
 */
export class Ssh {
  readonly #folder: string;
  readonly #env: ChildEnv;
  #sockets: Promise<string> | undefined;
  #key: Promise<string> | undefined;

  constructor(folder: string, env: ChildEnv) {
    this.#folder = folder;
    this.#env = env;
  }

  get #keyFile(): string {
    return join(this.#folder, "ssh-key");
  }

  /** The public half, made with its pair the first time. */
  publicKey(): Promise<string> {
    this.#key ??= this.#readKey().catch((error: unknown) => {
      this.#key = undefined;
      throw error;
    });
    return this.#key;
  }

  async #readKey(): Promise<string> {
    const read = () => readFile(`${this.#keyFile}.pub`, "utf8").then((text) => text.trim());
    const kept = await read().catch(() => undefined);
    if (kept) return kept;
    await mkdir(this.#folder, { recursive: true, mode: 0o700 });
    // `ssh-keygen` refuses to write over a file, so of two callers one makes the pair.
    const words = ["-q", "-t", "ed25519", "-N", "", "-C", "worker-environments", "-f"];
    const child = spawn("ssh-keygen", [...words, this.#keyFile], {
      env: this.#env(),
      stdio: "ignore",
    });
    await new Promise<void>((resolve, reject) => {
      child.once("error", (error) => reject(providerFailed(`ssh-keygen: ${error.message}`, false)));
      child.once("close", () => resolve());
    });
    return read();
  }

  /**
   * The same for every process that uses this folder, so that they share a
   * machine's connection. A socket's path has room for about a hundred
   * characters, so it is not in the folder itself.
   */
  #socketFolder(): Promise<string> {
    this.#sockets ??= (async () => {
      const name = createHash("sha256").update(this.#folder).digest("hex").slice(0, 16);
      const path = join(tmpdir(), `we-ssh-${name}`);
      await mkdir(path, { mode: 0o700 }).catch(() => {});
      const found = await lstat(path);
      // The system's temporary folder can be everyone's, and this name is no secret.
      const own = found.isDirectory() && found.uid === process.getuid?.() && !(found.mode & 0o077);
      return own ? path : mkdtemp(join(tmpdir(), "we-ssh-"));
    })();
    return this.#sockets;
  }

  async open(machine: string, address: SshAddress, script: string): Promise<Stream> {
    if (![machine, address.host].every((word) => PLAIN.test(word)) || !isPort(address.port)) {
      throw providerFailed("the provider gave an address that is none", false);
    }
    await this.publicKey();
    const known = join(this.#folder, `known-${machine}`);
    if (address.hostKey) await writeFile(known, `${machine} ${address.hostKey}\n`, { mode: 0o600 });
    const options = {
      IdentityFile: `"${this.#keyFile}"`,
      IdentitiesOnly: "yes",
      IdentityAgent: "none",
      BatchMode: "yes",
      ForwardAgent: "no",
      UserKnownHostsFile: `"${known}"`,
      GlobalKnownHostsFile: "/dev/null",
      HostKeyAlias: machine,
      StrictHostKeyChecking: address.hostKey ? "yes" : "accept-new",
      ConnectTimeout: "20",
      ControlMaster: "auto",
      ControlPath: join(await this.#socketFolder(), "%C"),
      ControlPersist: String(IDLE_SECONDS),
      LogLevel: "ERROR",
    };
    const child = spawn(
      "ssh",
      [
        "-F",
        "/dev/null",
        "-T",
        ...Object.entries(options).flatMap(([name, value]) => ["-o", `${name}=${value}`]),
        "-p",
        String(address.port),
        "-l",
        address.user,
        address.host,
        `${address.user === "root" ? "" : "sudo -n "}/bin/sh -c ${quoted(script)}`,
      ],
      { env: this.#env(), stdio: ["pipe", "pipe", "pipe"] },
    );
    child.stdin.on("error", () => {});
    const ended = endOf(child);
    ended.catch(() => {});
    return {
      stdin: child.stdin,
      stdout: child.stdout,
      stderr: child.stderr,
      ended,
      drop: () => void child.kill("SIGKILL"),
    };
  }

  /** A machine that starts again can have another host key, and one that is gone needs none. */
  async forget(machine: string): Promise<void> {
    if (!PLAIN.test(machine)) return;
    await rm(join(this.#folder, `known-${machine}`), { force: true });
  }
}

const isPort = (port: number) => Number.isInteger(port) && port > 0 && port < 65_536;

function endOf(child: ChildProcess): Promise<number> {
  return new Promise((resolve, reject) => {
    child.once("error", (error) => reject(providerFailed(`ssh: ${error.message}`, false)));
    child.once("close", (code) => {
      if (code === null || code === SSH_LOST) reject(new LostOrOwn());
      else resolve(code);
    });
  });
}

/** `ssh` ended with the code it uses for its own failures, which a command inside can also give. */
export class LostOrOwn extends Error {
  readonly code = SSH_LOST;
}

export const quoted = (word: string) => `'${word.replaceAll("'", "'\\''")}'`;
