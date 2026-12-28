import { presentationContentHash } from "../../src/core/forge/presentation";
import type { TaskDelivery } from "../../src/core/storage/taskRecords";
import { changePresentationSchema } from "../../src/shared/changePresentation";
import { RISK_DIMENSIONS } from "../../src/shared/risk";

/** A merged change's saved story, naming the setting its change needs. */
export function mergedStory(
  taskId: string,
  head: string,
  needsSetting?: string,
): NonNullable<TaskDelivery["presentation"]> {
  const story = changePresentationSchema.parse({
    version: 1,
    taskId,
    revision: 1,
    title: "feat(devices): give each computer its hours",
    destination: { kind: "local", project: "shop" },
    base: head,
    head,
    why: ["Work the app starts on its own ran at any hour."],
    whatChanged: ["A computer takes such work only in its hours."],
    before: ["It ran at any hour."],
    after: ["It waits for the computer's hours."],
    views: [],
    noPicture: "The hours are set in Settings, which this leaves alone.",
    verification: ["Ran the placement tests."],
    risk: Object.fromEntries(
      RISK_DIMENSIONS.map((dimension) => [dimension, { level: "low", why: "Off until set." }]),
    ),
    requiredActions: [],
    unfinished: [],
    ...(needsSetting ? { needsSetting } : {}),
    projectText: "",
    assets: [],
    pictures: [],
  });
  return {
    revisions: [story],
    receipts: [],
    completion: { revision: 1, head, contentHash: presentationContentHash(story) },
  };
}
