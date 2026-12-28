import { providerEnters } from "@shared/providers";
import { servedProviderOf } from "@shared/quota";
import {
  type ContainerRuntime,
  type EnvironmentKind,
  isCloudProvider,
  RUNTIME_NAMES,
  type RuntimeFact,
} from "@shared/runsIn";
import { RUNTIMES } from "../../../worker-environments/drivers/container/runtimes.ts";
import { type SaidPart, saidPart } from "../../shared/i18n/said";
import { SaidError } from "../../shared/i18n/saidError";
import { hostEnv } from "../hostEnv";
import { hostPlatform } from "../platform";
import { onSearchPath } from "../userBin";
import type { TaskEnvironments } from "./taskEnvironments";

/** How long a runtime's own program may take to say how it is before it counts as not answering. */
export const FACT_MS = 10_000;

/** What a container runtime of this computer says of itself now. Podman's first answer in a home makes its store there. */
export async function runtimeFact(
  runtime: ContainerRuntime,
  ask: () => Promise<unknown> = () => RUNTIMES[runtime](() => hostEnv()).host(),
  env: NodeJS.ProcessEnv = hostEnv(),
): Promise<RuntimeFact> {
  if (hostPlatform() === "win32") return { runtime, state: "unsupported" };
  if (!onSearchPath(runtime, env, hostPlatform())) return { runtime, state: "missing" };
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
 * Refuses a task its environment cannot hold, before anything of it is made:
 * a provider whose program runs its own commands, or an environment that is
 * not ready here. Without `environments`, another computer answers for its
 * own runtime.
 */
export async function refuseUncontained(
  runtime: EnvironmentKind,
  provider: string | undefined,
  environments: Pick<TaskEnvironments, "refusal"> | undefined,
  taskId: string,
): Promise<void> {
  if (provider && !providerEnters(servedProviderOf(provider), runtime))
    throw new SaidError(notEntered(runtime));
  const refused = await environments?.refusal(runtime, taskId);
  if (refused) throw new SaidError(refused);
}

/** What a person reads when a model's own program would run the task's commands on the computer. */
export function notEntered(runtime: EnvironmentKind): SaidPart {
  return isCloudProvider(runtime)
    ? saidPart("crewmateCloudOtherModel", { provider: RUNTIME_NAMES[runtime] })
    : saidPart("crewmateContainerNoAntigravity");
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
  const runtime = RUNTIME_NAMES[name];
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
      return there === null
        ? saidPart("crewmateContainerWindowsHere")
        : saidPart("crewmateContainerWindows", { computer });
  }
}
