import type { WorkShape } from "@shared/routingPolicy";
import type { RunsIn } from "@shared/runsIn";
import { describe, expect, it } from "vitest";
import type { QuotaService } from "../quota/quotaService";
import { openInMemoryDatabase } from "../storage/db";
import { DecisionStore } from "../storage/decisionStore";
import { SettingsStore } from "../storage/settingsStore";
import { Router } from "./router";

const UNCLEAR: WorkShape = { kind: "unclear", kind_source: "none" };

const CATALOG_PROVIDER = {
  "google-antigravity": "antigravity",
  "anthropic-claude": "claude",
  "openai-codex": "codex",
} as const;

type Offered = { provider: keyof typeof CATALOG_PROVIDER; id: string; left: number };

/** What the router chooses for a task whose commands run in `runsIn`. */
function chosen(runsIn: RunsIn, offered: Offered[], shape: WorkShape = UNCLEAR) {
  const db = openInMemoryDatabase();
  const router = new Router({
    decisions: new DecisionStore(db),
    settings: new SettingsStore(db),
    quota: {
      latest: () => undefined,
      latestModels: () => ({
        generatedAt: "now",
        models: offered.map(({ provider, id, left }) => ({
          provider: CATALOG_PROVIDER[provider],
          id,
          label: id,
          effectivePercentRemaining: left,
        })),
      }),
    } as unknown as QuotaService,
    availableModels: () => offered.map(({ provider, id }) => ({ provider, id })),
    contained: () => runsIn,
  });
  const placed = { work: [], samples: [], charges: {} };
  return router.decide("t-1", "summarize the notes", shape, { placed })?.choice?.id;
}

describe("a task whose commands run in an environment", () => {
  // INF-18976's goal: "Antigravity runs its own commands on the computer, so such a project
  // refuses its crewmates by name": the start refuses a named one, so it is never swapped here.
  it("gets no Antigravity model of its own accord, and one the captain named stays named", () => {
    const offered: Offered[] = [
      { provider: "google-antigravity", id: "gemini-3-pro", left: 90 },
      { provider: "openai-codex", id: "gpt-5.5", left: 20 },
    ];
    expect(chosen("docker", offered)).toBe("gpt-5.5");
    expect(chosen(null, offered)).toBe("gemini-3-pro");
    expect(chosen("docker", offered, { ...UNCLEAR, override_model_id: "gemini-3-pro" })).toBe(
      "gemini-3-pro",
    );
  });

  // docs/worker-environments.md, "In the app": Claude's own file tools reach no virtual machine.
  it("gets no Claude model in a virtual machine, and may in a container", () => {
    const offered: Offered[] = [
      { provider: "anthropic-claude", id: "claude-sonnet-5-5", left: 90 },
      { provider: "openai-codex", id: "gpt-5.5", left: 20 },
    ];
    expect(chosen("docker", offered)).toBe("claude-sonnet-5-5");
    expect(chosen("tart-linux", offered)).toBe("gpt-5.5");
    expect(chosen("tart-macos", offered)).toBe("gpt-5.5");
  });
});
