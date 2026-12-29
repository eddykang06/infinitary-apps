import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeHost } from "../../tests/helpers/bootedCore";
import { fakeSessionFactory } from "../../tests/helpers/fakeSession";
import { helperHomeFixture, join_, person } from "../../tests/helpers/helperHome";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { startConversations } from "./helper/conversations";
import { startHelper } from "./helper/run";
import { JOINING_FILE } from "./homeMove/joinHere";
import { configureSettingsPath } from "./hostEnv";
import { startCore } from "./index";

// The rule: once the quit begins, the app asks no container app anything new and ends what it was
// asking (docs/worker-environments.md). A quit's other steps can take seconds, so each stop here
// is held at one of them while the question must already be over.
const { home, runs } = helperHomeFixture();

/** A Docker that never answers, asked by the start's sweep of the profile at `dataDir`. */
function silentDocker(dataDir: string) {
  const bin = scratchDir("quit-container-asks-bin-");
  const pids = join(bin, "pids");
  const docker = join(bin, "docker");
  writeFileSync(docker, `#!/bin/sh\nsleep 60 &\necho "$$ $!" >>"${pids}"\nwait\n`);
  chmodSync(docker, 0o755);
  configureSettingsPath([bin]);
  mkdirSync(join(dataDir, "environments", "docker"), { recursive: true });
  return {
    running: () =>
      existsSync(pids)
        ? readFileSync(pids, "utf8")
            .split(/\s+/)
            .filter((pid) => pid && alive(Number(pid)))
        : [],
    asked: () => readFileSync(pids, "utf8").trim().split("\n").length,
  };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Holds a step of a stop until it is opened. */
function gate(): { opened: Promise<void>; open: () => void } {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open: () => open() };
}

let docker: ReturnType<typeof silentDocker> | undefined;
afterEach(() => {
  vi.restoreAllMocks();
  for (const pid of docker?.running() ?? []) process.kill(Number(pid), "SIGKILL");
  docker = undefined;
  // The Claude SDK sets this as it is imported (tests/helpers/pureProject.ts).
  delete process.env.NoDefaultCurrentDirectoryInExePath;
});

describe.skipIf(process.platform === "win32")("a container app's question as a stop begins", () => {
  it("is over at the home while the quit still waits for its other work", async () => {
    const { host } = fakeHost(scratchDir("quit-container-asks-home-"));
    const asks = silentDocker(host.app.userDataDir);
    docker = asks;
    const core = await startCore(host);
    const held = gate();
    vi.spyOn(core.services.placed, "answersWritten").mockReturnValue(held.opened);
    let quit: Promise<unknown> | undefined;
    try {
      await vi.waitFor(() => expect(asks.running()).toHaveLength(2), { timeout: 30_000 });
      quit = Promise.resolve(core.dispose());
      await vi.waitFor(() => expect(asks.running()).toEqual([]), { timeout: 10_000 });
      expect(asks.asked()).toBe(1);
    } finally {
      held.open();
      await (quit ?? core.dispose());
    }
  }, 60_000);

  it("is over on a computer that runs work while its stop still saves the work", async () => {
    const at = await home();
    const dataDir = join(scratchDir("quit-container-asks-work-"), "work");
    mkdirSync(dataDir);
    const joined = await join_(await at.link(), dataDir, person().io);
    if (!joined.ok) throw new Error(joined.reason);
    // A conversation an earlier run left here, so the conversations load at start, and a join noted
    // beside it, so the stop saves the work before anything closes.
    mkdirSync(join(dataDir, "tasks", "t-left"), { recursive: true });
    writeFileSync(join(dirname(dataDir), JOINING_FILE), "{}\n");
    const asks = silentDocker(dataDir);
    docker = asks;
    const saving = gate();
    const started = startHelper({
      dataDir,
      say: () => {},
      retryMs: [20],
      conversations: async (start) => {
        const held = await startConversations({
          ...start,
          resourcesDir: dataDir,
          watchFactories: () => ({ claude: fakeSessionFactory("claude") }),
        });
        vi.spyOn(held.host, "saveForHandOver").mockReturnValue(saving.opened);
        return held;
      },
    });
    if (!started.ok) throw new Error(started.reason);
    runs.push(started.run);
    await vi.waitFor(() => expect(asks.running()).toHaveLength(2), { timeout: 30_000 });
    const stopped = started.run.stop();
    try {
      await vi.waitFor(() => expect(asks.running()).toEqual([]), { timeout: 10_000 });
      expect(asks.asked()).toBe(1);
    } finally {
      saving.open();
      await stopped;
    }
  }, 60_000);
});
