import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Duplex } from "node:stream";
import {
  CLOUD_PROVIDERS,
  type CloudProvider,
  CONTAINER_RUNTIMES,
  type ContainerRuntime,
  type EnvironmentKind,
  isCloudProvider,
  RUNTIME_NAMES,
  type RuntimeFact,
} from "@shared/runsIn";
import {
  DEFAULT_CPUS,
  DEFAULT_MEMORY_MIB,
} from "../../../worker-environments/drivers/container/driver.ts";
import { carryServices } from "../../../worker-environments/lib/carry.ts";
import type { Exec, ExecValues } from "../../../worker-environments/lib/client.ts";
import { type Start, scriptInside } from "../../../worker-environments/lib/files.ts";
import { type Environment, EnvironmentError } from "../../../worker-environments/lib/protocol.ts";
import type { SaidPart } from "../../shared/i18n/said";
import type { AnswerReading, InsideLoopback } from "../browser/pageAnswers";
import { environmentGitRoute } from "../hostEnv";
import { KeyedTurns } from "../keyedTurns";
import type { TaskLoad } from "../placed/loadLine";
import { hostPlatform } from "../platform";
import type { LeftoverSweep } from "../tasks/leftoverPrograms";
import { enterInside, forgetInside, type InsideCopy } from "../workspace/insideCopy";
import { syncTaskClone, withCloneTurn } from "../workspace/taskClone";
import { pathExists } from "../workspace/worktreeLink";
import type { CloudHosts, Hosts } from "./cloudDriver";
import type { CloudSandboxes } from "./cloudSandboxes";
import { containerHost } from "./containerDriver";
import { type ContainerRoom, holdRoom } from "./containerRoom";
import { dialInside } from "./dialInside";
import type { DriverHost, HostSpec } from "./driverHost";
import { newEnvironmentId, taskOfEnvironment } from "./environmentId";
import { gitCarrier } from "./gitCarrier";
import { projectBase } from "./projectBase";
import { RELAY_MISSING, RelayInside } from "./relayInside";
import { runtimeFact, runtimeRefusal } from "./runtimeFacts";
import { TaskFiles } from "./taskFiles";

/** What the app keeps of a task's environment, beside its other files and outside every folder shared with it. */
type Kept = {
  runtime: EnvironmentKind;
  id: string;
  spec: HostSpec;
  /** The working copy and these folders are inside, and count there. Until it is written, those on this computer do. */
  entered?: { kept: readonly string[]; lent: readonly string[] };
  /** All that only it held came here, and no command ran in it since (`#rest`). */
  home?: boolean;
};
const KEPT_FILE = "environment.json";
/** Which bytes of the task's files both sides have (`TaskFiles`). */
const CROSSED_FILE = "environment-files.json";

const RELAY_READY_MS = 15_000;
const RELAY_AGAIN_MS = 1_000;
/** As long as the same question of this computer's own loopback, and the start of the program that asks it. */
const PROBE_MS = 5_000;

/** What crosses into a command's variables, when the caller has it. Never a key, a sign-in or a path. */
const CROSSES = [
  "GIT_AUTHOR_NAME",
  "GIT_AUTHOR_EMAIL",
  "GIT_COMMITTER_NAME",
  "GIT_COMMITTER_EMAIL",
  "GIT_EDITOR",
  "GIT_TERMINAL_PROMPT",
  "GIT_CONFIG_PARAMETERS",
  "CARGO_NET_GIT_FETCH_WITH_CLI",
] as const;

// i18n-exempt: said to the first mate and an agent beside a failure's kind and field
const WORDS = {
  windows:
    "A container cannot hold a Windows computer's folders at their own paths, so its projects run in a working copy or on another computer",
  noCloud: "Only the first mate's computer runs work at a cloud provider, since it holds the key",
  gone: "This task's container is gone",
  closed: "This task has closed",
  noRelay:
    "The container's image has neither perl nor BusyBox's nc, and git inside needs one of them to reach the code host",
  noGitRoute: "Infinitary's git endpoint is not open",
  needsShared:
    "This environment keeps the working copy inside (workspace.mode), and Claude's own tools read and write it on the computer. Start this task with another provider's model, or set its project to run in a working copy",
  noClone: "This task has no working copy of its own to put inside its container",
};

export type TaskEnvironmentsOptions = {
  /** The app's own folder for the driver's record, one for each profile. */
  stateDir: string;
  /** The `worker-environments` folder, outside the app's archive so that a shell can read it. */
  scriptsDir: string;
  /** This app profile, so that two of them on one computer never touch each other's containers. */
  owner: string;
  /** A task's own folder on this computer. Nothing directly in it is shared. */
  folderOf: (taskId: string) => string;
  /** Whether the task's commands run in a container, as its own record says, whether or not one is open. */
  runsInside: (taskId: string) => boolean;
  /** The computer's line of heavy runs, which counts each container once; none where it has no line. */
  load?: (taskId: string) => Pick<TaskLoad, "claim"> | undefined;
  /** Asks this computer for the reading a waiting container's place needs (`holdRoom`). */
  reading?: () => void;
  log?: (line: string) => void;
  /** Keeps every copy inside that can be, though the runtime could share it (`StandIns.copyInside`). */
  copyInside?: boolean;
  /** Stands in for a container's driver host in a test. */
  hostOf?: (runtime: ContainerRuntime) => DriverHost;
  /** The ways into a cloud provider's machines, on the first mate's computer, which holds the keys. */
  cloud?: Pick<CloudSandboxes, "hosts" | "refusal">;
};

export type OpenTask = {
  taskId: string;
  runtime: EnvironmentKind;
  /** Its clone, where every command starts. */
  cwd: string;
  /** The task's folders beside the clone, each at its own path inside too. */
  folders: readonly string[];
  /** Those the app reads only the files of that a command names (`FilesPlace`). */
  lent?: readonly string[];
  /** The session's own tools read and write the clone on this computer, so it cannot be anywhere else. */
  needsShared?: boolean;
};

/** A task's open container. `enter` stands in for `bash`: `enter -c <command>` runs the command inside. */
export type TaskEnvironment = {
  runtime: EnvironmentKind;
  enter: string;
  size: Environment["size"];
  /** How its files are reached when the working copy is inside; none for one shared with it. */
  inside?: { start: Start; files: TaskFiles };
};

/** A task's environment by the name a person knows, whose machines it is on when they are not theirs, and its exec. */
export type InsideTask = {
  name: string;
  provider?: string;
  exec: (command: readonly string[], values?: ExecValues) => Promise<Exec>;
};

type Live = TaskEnvironment & { hosts: Hosts; id: string; stopRelay: () => void };

/**
 * The environments of this computer's tasks (docs/worker-environments.md):
 * containers here, and machines at a cloud provider. One task has one, made
 * when its conversation opens and destroyed when the task closes. The
 * conversation, the app's commands and every key stay outside.
 *
 * A cloud machine stops when nobody works in it (`CloudMachines`), so before
 * that all it holds comes here, and what only reads the task then finds it
 * here without starting the machine.
 */
export class TaskEnvironments {
  readonly #options: TaskEnvironmentsOptions;
  readonly #hosts = new Map<ContainerRuntime, Hosts>();
  readonly #clouds = new Map<CloudProvider, CloudHosts>();
  /** Those whose work comes home now, before they stop: a command for it neither starts nor keeps one. */
  readonly #resting = new Set<string>();
  /** One change of a task's record at a time, between a command that starts and the work that came home. */
  readonly #records = new KeyedTurns();
  readonly #live = new Map<string, Live>();
  readonly #rooms = new Map<string, ContainerRoom>();
  readonly #closing = new Set<string>();
  /** One for each environment, so that every reading and writing of its files takes its turn. */
  readonly #files = new Map<string, TaskFiles>();
  readonly #probes = new Map<string, Promise<AnswerReading>>();
  /** One open or close at a time for each task, so that a close never leaves what an open was making. */
  readonly #turns = new Map<string, Promise<unknown>>();

  readonly #inside: RelayInside;

  constructor(options: TaskEnvironmentsOptions) {
    this.#options = options;
    this.#inside = new RelayInside(join(options.scriptsDir, "helpers"));
  }

  #newHost(runtime: ContainerRuntime): DriverHost {
    const { stateDir, owner, log, hostOf } = this.#options;
    return (
      hostOf?.(runtime) ??
      containerHost({
        runtime,
        stateDir,
        execScript: this.#execScript("container"),
        owner,
        ...(log ? { log } : {}),
      })
    );
  }

  #execScript(driver: "container" | "cloud"): string {
    return join(this.#options.scriptsDir, "drivers", driver, "exec.sh");
  }

  #cloud(provider: CloudProvider): CloudHosts {
    let cloud = this.#clouds.get(provider);
    if (!cloud) {
      if (!this.#options.cloud) throw new Error(WORDS.noCloud);
      cloud = this.#options.cloud.hosts(provider, {
        woke: (id) => this.#woke(id),
        rest: (id, still) => this.#rest(id, still),
        works: (id) => this.#works(id),
      });
      this.#clouds.set(provider, cloud);
    }
    return cloud;
  }

  #host(runtime: EnvironmentKind): Hosts {
    if (isCloudProvider(runtime)) return this.#cloud(runtime);
    let hosts = this.#hosts.get(runtime);
    if (!hosts) {
      const host = this.#newHost(runtime);
      hosts = { work: host, look: host, quiet: host };
      this.#hosts.set(runtime, hosts);
    }
    return hosts;
  }

  /** What a runtime here says of itself now (`runtimeFact`). */
  fact(runtime: ContainerRuntime): Promise<RuntimeFact> {
    // A driver's own start is kept by its host, so a runtime that did not answer is asked anew.
    return runtimeFact(runtime, () => this.#newHost(runtime).facts());
  }

  /** What a person has to do before a task's environment can open here; undefined when nothing they can. */
  async refusal(runtime: EnvironmentKind, taskId: string): Promise<SaidPart | undefined> {
    if (isCloudProvider(runtime)) return this.#options.cloud?.refusal(runtime, taskId);
    return runtimeRefusal(await this.fact(runtime), null);
  }

  #inTurn<T>(taskId: string, work: () => Promise<T>): Promise<T> {
    const before = this.#turns.get(taskId) ?? Promise.resolve();
    const turn = before.then(work, work);
    const settled = turn.catch(() => undefined);
    this.#turns.set(taskId, settled);
    void settled.then(() => {
      if (this.#turns.get(taskId) === settled) this.#turns.delete(taskId);
    });
    return turn;
  }

  /**
   * The task's container, made now or found again after a restart. One that
   * stopped, as with its computer, is replaced: the clone and the task's
   * folders are outside it, and only what a command installed is lost. One
   * that holds the working copy is started again instead: a container now, a
   * cloud machine with its next command.
   */
  open(task: OpenTask): Promise<TaskEnvironment> {
    return this.#inTurn(task.taskId, async () => {
      try {
        return await this.#open(task);
      } catch (error) {
        this.#letGo(task.taskId);
        throw error;
      }
    });
  }

  #takeRoom({ taskId, runtime }: OpenTask, { resources }: HostSpec): ContainerRoom | undefined {
    // It takes no processor of this computer's.
    if (isCloudProvider(runtime)) return undefined;
    const load = this.#options.load?.(taskId);
    if (!load) return undefined;
    const { cpus = DEFAULT_CPUS, memoryMiB = DEFAULT_MEMORY_MIB } = resources ?? {};
    const demand = { cpu: cpus, memoryBytes: memoryMiB * 2 ** 20 };
    const room = holdRoom(taskId, load, demand, this.#options.reading);
    this.#rooms.set(taskId, room);
    return room;
  }

  async #open(task: OpenTask): Promise<TaskEnvironment> {
    if (hostPlatform() === "win32") throw new Error(WORDS.windows);
    const route = environmentGitRoute(task.taskId);
    if (!route) throw new Error(WORDS.noGitRoute);
    this.#letGo(task.taskId);
    const hosts = this.#host(task.runtime);
    const file = this.#keptFile(task.taskId);
    const mode = await this.#copyMode(hosts.work, task);
    let kept = await readKept(file);
    const asKept = kept?.runtime === task.runtime && kept.spec.workspace?.mode === mode;
    let environment = kept && asKept ? await found(hosts.work, kept) : undefined;
    if (kept && environment) {
      // It already has its processors and memory, so it takes its place in the line and waits for nothing.
      this.#takeRoom(task, kept.spec);
    } else {
      if (kept) await this.#end(task.taskId, kept);
      const id = newEnvironmentId(task.taskId);
      const spec: HostSpec = {
        network: { egress: "open" },
        ...(await projectBase(task.cwd)),
        ...(isCloudProvider(task.runtime) ? this.#cloud(task.runtime).spec(id) : {}),
        ...(mode === "shared"
          ? {
              workspace: { mode, path: task.cwd, source: task.cwd },
              folders: await sharedFolders(task),
            }
          : { workspace: { mode, path: task.cwd } }),
        labels: { task: task.taskId },
      };
      const room = this.#takeRoom(task, spec);
      // A close that came first found no place in line to give up.
      if (this.#closing.has(task.taskId)) throw new Error(WORDS.closed);
      await room?.given;
      kept = { runtime: task.runtime, id, spec };
      // Written first: a container made just before the app ends is still found by its close.
      await writeKept(file, kept);
      environment = await hosts.work.create(kept.id, kept.spec);
    }
    const { id } = kept;
    // Opening a conversation is no work, so it leaves a machine that has stopped as it is.
    const asleep = isCloudProvider(task.runtime) && environment.state === "stopped";
    const inside = mode === "inside" ? await this.#moveIn(task, kept, asleep) : undefined;
    const enter = await this.#writeEnter(task, id, route.parameters);
    const stopRelay = asleep ? () => {} : await this.#carryGit(hosts.quiet, id, route);
    const opened = {
      runtime: task.runtime,
      enter,
      size: environment.size,
      ...(inside ? { inside } : {}),
    };
    this.#live.set(task.taskId, { ...opened, hosts, id, stopRelay });
    return opened;
  }

  /** Shared where the driver can: a person then sees the files as they change. */
  async #copyMode(host: DriverHost, task: OpenTask): Promise<"shared" | "inside"> {
    const { workspace } = (await host.facts()).capabilities;
    const canShare = workspace.includes("shared");
    if (canShare && (task.needsShared || !this.#options.copyInside)) return "shared";
    if (task.needsShared) throw new Error(WORDS.needsShared);
    return "inside";
  }

  /** The working copy and the task's folders are inside after this, whatever was before. */
  async #moveIn(
    task: OpenTask,
    kept: Kept,
    asleep: boolean,
  ): Promise<NonNullable<TaskEnvironment["inside"]>> {
    const { cwd, taskId, folders, lent = [] } = task;
    const { start, address } = this.#copyIn(kept);
    if (asleep) return { start, files: this.#filesIn(taskId, kept) };
    // i18n-exempt: a shell script run inside
    await scriptInside(start, 'mkdir -p -- "$@"', folders);
    if (!kept.entered) {
      kept.entered = { kept: folders.filter((folder) => !lent.includes(folder)), lent };
      const entered = await withCloneTurn(cwd, async () => {
        await enterInside(cwd, { id: kept.id, path: cwd, start, address });
        await writeKept(this.#keptFile(taskId), kept);
        return true;
      });
      if (!entered) throw new Error(WORDS.noClone);
    }
    const files = this.#filesIn(taskId, kept);
    await files.give();
    return { start, files };
  }

  #copyIn({ runtime, id, spec, home }: Kept): InsideCopy {
    const hosts = this.#host(runtime);
    const host = () => (this.#resting.has(id) ? hosts.quiet : hosts.look);
    const path = spec.workspace?.path as string;
    return {
      id,
      path,
      start: (command) => host().exec(id, command),
      address: (options) => host().gitAddress(id, path, options),
      ...(home ? { home } : {}),
    };
  }

  #filesIn(taskId: string, kept: Kept): TaskFiles {
    let files = this.#files.get(kept.id);
    if (!files) {
      const { id, runtime, spec } = kept;
      const hosts = this.#host(runtime);
      const path = spec.workspace?.path as string;
      files = new TaskFiles({
        id,
        // The app's commands are the crewmate's work too, such as one that reads a page served inside.
        start: (command) => (this.#resting.has(id) ? hosts.quiet : hosts.work).exec(id, command),
        cwd: path,
        ...(kept.entered ?? { kept: [], lent: [] }),
        note: join(this.#options.folderOf(taskId), CROSSED_FILE),
      });
      this.#files.set(kept.id, files);
    }
    return files;
  }

  /**
   * The task's working copy inside its container, for the app to bring its
   * work from, or nothing while the clone on this computer is the copy that
   * counts: a task with none inside, or whose container is gone for good. A
   * runtime that does not answer throws, since that says nothing of either.
   */
  async copyInside(taskId: string): Promise<InsideCopy | undefined> {
    const kept = await readKept(this.#keptFile(taskId));
    if (!kept?.entered || !(await found(this.#host(kept.runtime).work, kept))) return undefined;
    return this.#copyIn(kept);
  }

  /**
   * Destroys a container once everything inside that only it holds is here:
   * the work, and the task's folders. One that cannot be read, or that holds
   * a file git there cannot, is not destroyed.
   */
  async #end(taskId: string, kept: Kept): Promise<void> {
    const host = this.#host(kept.runtime).work;
    if (kept.entered && !kept.home && (await found(host, kept))) {
      const copy = this.#copyIn(kept);
      await this.#filesIn(taskId, kept).bringKept();
      await syncTaskClone(copy.path, { copy, whole: true });
    }
    await host.destroy(kept.id);
    this.#files.delete(kept.id);
    forgetInside(kept.id);
  }

  /** Brings all that only a machine holds here before it stops, and notes it when no command has run since. */
  async #rest(id: string, still: () => boolean): Promise<void> {
    const taskId = taskOfEnvironment(id);
    const file = this.#keptFile(taskId);
    const kept = await readKept(file);
    if (kept?.id !== id || !kept.entered || kept.home) return;
    this.#resting.add(id);
    try {
      const copy = this.#copyIn(kept);
      await this.#filesIn(taskId, kept).bringKept();
      await syncTaskClone(copy.path, { copy, whole: true });
    } finally {
      this.#resting.delete(id);
    }
    await this.#records.run(id, async () => {
      const now = await readKept(file);
      if (now?.id === id && still()) await writeKept(file, { ...now, home: true });
    });
  }

  /** A command is about to run in it, so what came home may no longer be all it holds. */
  #works(id: string): Promise<void> {
    return this.#records.run(id, async () => {
      const file = this.#keptFile(taskOfEnvironment(id));
      const kept = await readKept(file);
      if (kept?.id !== id || !kept.home) return;
      const { home: _, ...rest } = kept;
      await writeKept(file, rest);
    });
  }

  /** A machine that stopped lost its streams, git's among them, though a relay inside can run on. */
  async #woke(id: string): Promise<void> {
    const taskId = taskOfEnvironment(id);
    const live = this.#live.get(taskId);
    const route = environmentGitRoute(taskId);
    if (live?.id !== id || !route) return;
    live.stopRelay();
    live.stopRelay = await this.#carryGit(live.hosts.quiet, id, route).catch((error: unknown) => {
      // The command that started it may need no code host, and git says so itself where one does.
      // i18n-exempt: a log line
      this.#options.log?.(`${id}: ${String(error)}`);
      return () => {};
    });
  }

  #keptFile(taskId: string): string {
    return join(this.#options.folderOf(taskId), KEPT_FILE);
  }

  #enterPath(taskId: string): string {
    return join(this.#options.stateDir, "enter", taskId);
  }

  /**
   * The one way a command enters: a file outside every shared folder, so that
   * no command inside can change what the computer runs.
   */
  async #writeEnter(
    task: Pick<OpenTask, "taskId" | "runtime">,
    id: string,
    parameters: readonly string[],
  ): Promise<string> {
    const path = this.#enterPath(task.taskId);
    await mkdir(join(this.#options.stateDir, "enter"), { recursive: true, mode: 0o700 });
    const { runtime } = task;
    const text = enterScript({
      driver: isCloudProvider(runtime)
        ? this.#cloud(runtime).enter
        : [this.#execScript("container"), runtime, join(this.#options.stateDir, runtime)],
      id,
      // The clone is the person's, and a command inside can run as root.
      parameters: [...parameters, "'safe.directory=*'"],
    });
    const draft = `${path}.${randomUUID().slice(0, 8)}`;
    await writeFile(draft, text, { mode: 0o700 });
    await chmod(draft, 0o700);
    await rename(draft, path);
    return path;
  }

  /** Holds the exec stream git's connections cross, and starts it again when it ends by itself. */
  async #carryGit(
    host: DriverHost,
    id: string,
    route: { port: number; keyFile: string },
  ): Promise<() => void> {
    const carrier = gitCarrier(route);
    let stopped = false;
    let running: { kill: (signal: NodeJS.Signals) => boolean } | undefined;
    let last: number | null | undefined;
    let heard = 0;
    const connect = () => {
      heard += 1;
      return carrier.connect();
    };
    const hold = async () => {
      while (!stopped) {
        const { child, ended } = await host.exec(id, await this.#inside.carry("git", route.port));
        running = child;
        if (stopped) child.kill("SIGTERM");
        child.stderr?.setEncoding("utf8").on("data", (text: string) => {
          // i18n-exempt: a log line
          this.#options.log?.(`git relay: ${text.trim()}`);
        });
        if (child.stdout && child.stdin)
          await carryServices({ output: child.stdout, input: child.stdin }, { git: connect });
        const end = await ended;
        last = end.code;
        // No environment left, or an image that has nothing to relay with: trying again changes neither.
        if ((end.failure && end.failure.retry !== true) || end.code === RELAY_MISSING) return;
        await pause(RELAY_AGAIN_MS);
      }
    };
    const holding = hold().catch((error: unknown) => {
      // i18n-exempt: a log line
      this.#options.log?.(`git relay: ${error instanceof Error ? error.message : String(error)}`);
    });
    const stop = () => {
      stopped = true;
      running?.kill("SIGTERM");
      carrier.close();
    };
    const deadline = Date.now() + RELAY_READY_MS;
    let over = false;
    void holding.then(() => {
      over = true;
    });
    while (!over && Date.now() < deadline) {
      const before = heard;
      if (await answersInside(this.#dial(host, id, route.port))) {
        // A relay from before a wake can hold the port and answer, and its connections reach nobody.
        for (let turn = 0; turn < 10 && heard === before; turn++) await pause(100);
        if (heard > before) return stop;
      }
      await pause(100);
    }
    stop();
    throw new Error(
      last === RELAY_MISSING ? WORDS.noRelay : `${WORDS.gone}, or its git relay did not start`,
    );
  }

  /**
   * What a task's close does with its container, or nothing for a task in a
   * working copy. It reads the task's own record, so one whose conversation
   * was never opened since a restart is closed the same way.
   */
  async closing(taskId: string): Promise<LeftoverSweep["environment"]> {
    const kept = await readKept(this.#keptFile(taskId));
    if (!kept) return undefined;
    const enter = this.#enterPath(taskId);
    // Nothing runs in a machine that stopped, and a stop would start it.
    const runs = !kept.home && (await pathExists(enter));
    if (runs && isCloudProvider(kept.runtime) && !this.#live.has(taskId)) {
      // The file names a gate that ended with the app that wrote it, and a gate opens with the driver's first answer.
      await this.#host(kept.runtime).work.facts();
      const { parameters = [] } = environmentGitRoute(taskId) ?? {};
      await this.#writeEnter({ taskId, runtime: kept.runtime }, kept.id, parameters);
    }
    return {
      name: RUNTIME_NAMES[kept.runtime],
      ...(runs ? { enter } : {}),
      close: () => this.close(taskId),
    };
  }

  /**
   * The program that runs this task's commands inside, for a command the app
   * starts itself, or nothing for a task in a working copy. It throws for a
   * container that is not open now, so such a command never runs here instead.
   */
  enterOf(taskId: string): string | undefined {
    const live = this.#live.get(taskId);
    if (!live && this.#options.runsInside(taskId)) throw new Error(WORDS.gone);
    return live?.enter;
  }

  /**
   * The task's open environment for a program the app starts there itself with
   * values in its variables (docs/secrets.md, "In a task's environment"), or
   * nothing for a task in a working copy. It throws as `enterOf` does.
   */
  async insideOf(taskId: string): Promise<InsideTask | undefined> {
    const live = this.#live.get(taskId);
    if (!live && this.#options.runsInside(taskId)) throw new Error(WORDS.gone);
    if (!live) return undefined;
    const { provider } = await live.hosts.work.facts();
    return {
      name: RUNTIME_NAMES[live.runtime],
      ...(provider === null ? {} : { provider }),
      exec: (command, values) => live.hosts.work.exec(live.id, command, values),
    };
  }

  /**
   * The loopback the task's browser reaches in place of this computer's, or
   * nothing for a task in a working copy. A container that is not open now
   * answers nothing, and is never replaced by whatever listens on that port
   * here.
   */
  async loopback(taskId: string): Promise<InsideLoopback | undefined> {
    if (!this.#live.has(taskId) && !this.#options.runsInside(taskId)) return undefined;
    const connect = (port: number): Duplex => {
      const live = this.#live.get(taskId);
      return live ? this.#dial(live.hosts.quiet, live.id, port) : nothingThere();
    };
    return {
      connect,
      // A wait for a page asks several times a second, and each ask starts a program inside.
      probe: (_host, port) => {
        const key = `${taskId}:${port}`;
        const asked = this.#probes.get(key) ?? reads(connect(port));
        this.#probes.set(key, asked);
        void asked.then(() => this.#probes.delete(key));
        return asked;
      },
    };
  }

  #dial(host: DriverHost, id: string, port: number): Duplex {
    return dialInside(
      this.#inside.dial(port).then((words) => host.exec(id, words)),
      port,
    );
  }

  #letGo(taskId: string): void {
    this.#live.get(taskId)?.stopRelay();
    this.#live.delete(taskId);
    this.#rooms.get(taskId)?.free();
    this.#rooms.delete(taskId);
  }

  /**
   * Destroys the task's container, if it has one, and nothing else, once what
   * only it holds is here (`#end`). The task's stops have run by then, and its
   * folders stay for their own cleanup. A runtime that does not answer throws,
   * and the record stays for a later close.
   */
  close(taskId: string): Promise<void> {
    // An open still waiting for room would otherwise hold this close's turn.
    this.#closing.add(taskId);
    this.#rooms.get(taskId)?.free();
    return this.#inTurn(taskId, async () => {
      this.#closing.delete(taskId);
      this.#letGo(taskId);
      const kept = await readKept(this.#keptFile(taskId));
      if (!kept) return;
      await this.#end(taskId, kept);
      await this.#forget(taskId);
    });
  }

  /** Removes what the app keeps of a container that is gone. */
  async #forget(taskId: string): Promise<void> {
    await rm(this.#keptFile(taskId), { force: true });
    await rm(join(this.#options.folderOf(taskId), CROSSED_FILE), { force: true });
    await rm(this.#enterPath(taskId), { force: true });
  }

  /**
   * Destroys what this app's closed tasks left, such as a container whose
   * runtime did not answer its close. `isOpen` is asked for each one just
   * before, so a task that opens meanwhile keeps its own. A runtime no task
   * here has used is not asked: Podman's first answer makes a store of its own
   * in the person's home folder. Answers with the runtimes that did not say
   * what they hold; one no longer installed holds nothing.
   */
  async sweep(isOpen: (taskId: string) => boolean): Promise<EnvironmentKind[]> {
    const unanswered: EnvironmentKind[] = [];
    for (const runtime of [...CONTAINER_RUNTIMES, ...CLOUD_PROVIDERS]) {
      if (!(await pathExists(join(this.#options.stateDir, runtime)))) continue;
      const state = isCloudProvider(runtime) ? "ready" : (await this.fact(runtime)).state;
      if (state === "stopped") unanswered.push(runtime);
      if (state !== "ready") continue;
      let left: Environment[];
      try {
        left = await this.#host(runtime).work.list();
      } catch (error) {
        // No key, or a provider that does not answer. Its machines stop by their own leases.
        if (!isCloudProvider(runtime)) throw error;
        unanswered.push(runtime);
        continue;
      }
      const host = this.#host(runtime).work;
      for (const { id } of left) {
        const taskId = taskOfEnvironment(id);
        await this.#inTurn(taskId, async () => {
          if (isOpen(taskId)) return;
          const kept = await readKept(this.#keptFile(taskId));
          try {
            if (kept?.id !== id) return await host.destroy(id);
            await this.#end(taskId, kept);
            await this.#forget(taskId);
          } catch (error) {
            // It may still hold work, and the next start tries again.
            unanswered.push(runtime);
            // i18n-exempt: a log line
            this.#options.log?.(`${id} stays: ${String(error)}`);
          }
        });
      }
    }
    return unanswered;
  }

  /** Lets every relay go when the app quits. Environments stay, for their tasks to find again. */
  dispose(): void {
    for (const taskId of new Set([...this.#live.keys(), ...this.#rooms.keys()]))
      this.#letGo(taskId);
    for (const cloud of this.#clouds.values()) void cloud.close();
  }
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Whether a connection opened; it is closed either way. */
export function answersInside(connection: Duplex): Promise<boolean> {
  return new Promise((resolve) => {
    connection.once("connect", () => {
      resolve(true);
      connection.destroy();
    });
    connection.once("error", () => resolve(false));
    connection.once("close", () => resolve(false));
  });
}

/** What a connection's own end says of the port it was for; it is closed either way. */
function reads(connection: Duplex): Promise<AnswerReading> {
  return new Promise((resolve) => {
    const late = setTimeout(() => done("unknown"), PROBE_MS);
    const done = (reading: AnswerReading) => {
      clearTimeout(late);
      resolve(reading);
      connection.destroy();
    };
    connection.once("connect", () => done("answered"));
    connection.once("error", (error: NodeJS.ErrnoException) =>
      done(error.code === "ECONNREFUSED" ? "refused" : "unknown"),
    );
  });
}

function nothingThere(): Duplex {
  const none = new Duplex({ read() {}, write: (_chunk, _encoding, done) => done() });
  return none.destroy(new Error(WORDS.gone));
}

/**
 * The task's folders at their own paths, and behind a link at the real one
 * too: Claude's client writes the folder a command left its shell in to its
 * scratch folder's real path, and a `cd` would otherwise end with its command.
 */
async function sharedFolders({ cwd, folders }: OpenTask): Promise<HostSpec["folders"]> {
  const own = folders.map((folder) => ({ path: folder, source: folder }));
  const real = await Promise.all(
    [cwd, ...folders].map(async (folder) => ({ path: await realpath(folder), source: folder })),
  );
  return [...own, ...real.filter(({ path, source }) => path !== source)];
}

async function found(
  host: DriverHost,
  { id, spec, entered }: Kept,
): Promise<Environment | undefined> {
  if (entered) return holding(host, id);
  try {
    // Creating again finishes what an app that ended in between had begun.
    const environment = await host.create(id, spec);
    return environment.state === "ready" ? environment : undefined;
  } catch (error) {
    // Its own runtime not answering is no reason to give up a container that may hold work.
    if (error instanceof EnvironmentError && error.failure.retry === true) throw error;
    return undefined;
  }
}

/**
 * The environment that holds a task's working copy, running unless it costs
 * something to run, or nothing once it is gone for good. Anything else throws,
 * so that no failure is taken for an empty hand and another environment made
 * beside the one with the work.
 */
async function holding(host: DriverHost, id: string): Promise<Environment | undefined> {
  let environment: Environment;
  try {
    environment = await host.get(id);
  } catch (error) {
    // A driver refuses to tell of an id it no longer has.
    if (error instanceof EnvironmentError && error.failure.kind === "spec") return undefined;
    throw error;
  }
  if (environment.state !== "stopped") return environment;
  const { capabilities } = await host.facts();
  // A paid one costs from its start, and its next command starts it (`CloudMachines`).
  return capabilities.paid ? environment : host.start(id);
}

async function readKept(file: string): Promise<Kept | undefined> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  return JSON.parse(text) as Kept;
}

async function writeKept(file: string, kept: Kept): Promise<void> {
  const draft = `${file}.${randomUUID().slice(0, 8)}`;
  await writeFile(draft, JSON.stringify(kept), { mode: 0o600 });
  await rename(draft, file);
}

const quoted = (word: string) => `'${word.replaceAll("'", "'\\''")}'`;

function enterScript(of: {
  /** The driver's exec face and its own words. */
  driver: readonly string[];
  id: string;
  parameters: readonly string[];
}): string {
  // i18n-exempt: a shell script
  const inside = [
    // A folder that is not shared is not there; the command then starts in the clone.
    'cd -- "$1" 2>/dev/null',
    'if command -v bash >/dev/null 2>&1; then exec bash -c "$2"; fi',
    'exec sh -c "$2"',
  ].join("\n");
  return `#!/bin/sh
# Written by Infinitary: runs a command in this task's environment, as bash -c
# would on the computer. enter -c <command>
if [ "$1" != -c ] || [ $# -ne 2 ]; then
  echo "enter -c <command>" >&2
  exit 64
fi
command=$2
GIT_TERMINAL_PROMPT=0
GIT_CONFIG_PARAMETERS=${quoted(of.parameters.join(" "))}
export GIT_TERMINAL_PROMPT GIT_CONFIG_PARAMETERS
set --
for name in ${CROSSES.join(" ")}; do
  eval "[ -z \\"\\\${$name+set}\\" ]" || set -- "$@" --env "$name"
done
exec /bin/sh ${of.driver.map(quoted).join(" ")} exec "$@" ${quoted(of.id)} -- \\
  /bin/sh -c ${quoted(inside)} workenv "$PWD" "$command"
`;
}
