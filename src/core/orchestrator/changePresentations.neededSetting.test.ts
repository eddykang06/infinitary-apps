import { fullStory, type ShortStory, shortStorySchema } from "@shared/changePresentation";
import { RISK_DIMENSIONS } from "@shared/risk";
import { describe, expect, it } from "vitest";
import { arrange, HEAD, TASK } from "../../../tests/helpers/changePresentationsHarness";
import { stageChangePresentation } from "../pi/changePresentation";

/**
 * Intent: INF-16976's approved plan, part 3: "A change story gains an
 * optional typed field naming one app setting by its action catalog name
 * that the change needs before it acts".
 */
async function prepared(needsSetting?: string) {
  const at = await arrange();
  const short = shortStorySchema.parse({
    title: "feat(devices): give each computer its hours",
    why: "Work the app starts on its own ran at any hour.",
    changed: ["A computer takes such work only in its hours."],
    checked: [{ check: "Placement tests", result: "14 passed." }],
    risk: Object.fromEntries(RISK_DIMENSIONS.map((dimension) => [dimension, "low"])),
    open: [],
    ...(needsSetting === undefined ? {} : { needsSetting }),
  }) as ShortStory;
  const staged = await stageChangePresentation(
    { ...fullStory(short, { base: HEAD, head: HEAD }), publishable: true },
    { taskId: TASK, worktree: at.worktree, dir: at.media },
  );
  await at.service.prepare(TASK, staged, at.forge);
  return at.tasks.delivery.changePresentation(TASK)?.revisions.at(-1);
}

describe("the setting a change needs, in its story", () => {
  it("is kept with the saved story from the short form", async () => {
    expect((await prepared("device-hours"))?.needsSetting).toBe("device-hours");
    expect(await prepared()).not.toHaveProperty("needsSetting");
  });

  it("may name a setting only the change's own build knows", async () => {
    expect((await prepared("quiet-weekends"))?.needsSetting).toBe("quiet-weekends");
  });

  it("is refused when no merged change can wait on it, naming those that can", async () => {
    await expect(prepared("theme")).rejects.toThrow(/theme.*kept by each window.*device-hours/);
    await expect(prepared("project-settings")).rejects.toThrow(/project-settings.*each project/);
  });
});
