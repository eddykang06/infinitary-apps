import { arch } from "node:os";
import { backendForProvider } from "@shared/providers";
import { servedProviderOf } from "@shared/quota";
import { type ContainerRuntime, isGuest, RUNTIME_APPS, type RuntimeFact } from "@shared/runsIn";
import { type SaidPart, saidPart } from "../../shared/i18n/said";
import { SaidError } from "../../shared/i18n/saidError";
import { hostEnv } from "../hostEnv";
import { hostPlatform } from "../platform";
import { onSearchPath } from "../userBin";
import { PROGRAMS } from "./containerDriver";

/** How long a runtime's own program may take to say how it is before it counts as not answering. */
export const FACT_MS = 10_000;

/** What a runtime of this computer says of itself now. Podman's first answer in a home makes its store there. */
export async function runtimeFact(
  runtime: ContainerRuntime,
  ask: () => Promise<unknown> = () => PROGRAMS[runtime].runtime("").host(),
  env: NodeJS.ProcessEnv = hostEnv(),
  processor: string = arch(),
): Promise<RuntimeFact> {
  const holds = isGuest(runtime)
    ? hostPlatform() === "darwin" && processor === "arm64"
    : hostPlatform() !== "win32";
  if (!holds) return { runtime, state: "unsupported" };
  if (!onSearchPath(PROGRAMS[runtime].command, env, hostPlatform()))
    return { runtime, state: "missing" };
  let limit: NodeJS.Timeout | undefined;
  const late = new Promise<"stopped">((resolve) => {
    limit = setTimeout(() => resolve("stopped"), FACT_MS);
  });
  const state = await Promise.race([
    ask().then(
      () => "ready" as const,
      () => "stopped" as const,
    ),
    late,
  ]);
  clearTimeout(limit);
  return { runtime, state };
}

/**
 * Refuses a task its runtime cannot hold, before anything of it is made: a
 * provider whose program cannot work there, or a runtime not ready here.
 * Without `environments`, another computer answers for its own runtime.
 */
export async function refuseUncontained(
  runtime: ContainerRuntime,
  provider: string | undefined,
  environments: { fact: (runtime: ContainerRuntime) => Promise<RuntimeFact> } | undefined,
): Promise<void> {
  const kept = provider && backendRefusal(runtime, backendForProvider(servedProviderOf(provider)));
  if (kept) throw new SaidError(kept);
  const refused = environments && runtimeRefusal(await environments.fact(runtime), null);
  if (refused) throw new SaidError(refused);
}

/**
 * Why a backend cannot work in this runtime. Antigravity's program runs its
 * own commands, and the file tools of Claude's work on this computer's files,
 * which a virtual machine does not share (docs/worker-environments.md, "The
 * copy inside").
 */
export function backendRefusal(runtime: ContainerRuntime, backend: string): SaidPart | undefined {
  const guest = isGuest(runtime);
  if (backend === "antigravity")
    return saidPart(guest ? "crewmateGuestNoAntigravity" : "crewmateContainerNoAntigravity");
  return guest && backend === "claude" ? saidPart("crewmateGuestNoClaude") : undefined;
}

/**
 * Why a task whose commands run in this runtime cannot start on a computer,
 * and what lets it; undefined where it can. `there` names another computer,
 * null is the one saying it.
 */
export function runtimeRefusal(
  { runtime: name, state }: RuntimeFact,
  there: string | null,
): SaidPart | undefined {
  const runtime = RUNTIME_APPS[name];
  const computer = there ?? "";
  switch (state) {
    case "ready":
      return undefined;
    case "missing":
      return there === null
        ? saidPart("crewmateContainerMissingHere", { runtime })
        : saidPart("crewmateContainerMissing", { computer, runtime });
    case "stopped":
      return there === null
        ? saidPart("crewmateContainerStoppedHere", { runtime })
        : saidPart("crewmateContainerStopped", { computer, runtime });
    case "unsupported":
      if (isGuest(name))
        return there === null
          ? saidPart("crewmateGuestUnsupportedHere")
          : saidPart("crewmateGuestUnsupported", { computer });
      return there === null
        ? saidPart("crewmateContainerWindowsHere")
        : saidPart("crewmateContainerWindows", { computer });
  }
}
