import type { MergeFacts } from "@core/decisions/mergeQuestion";
import {
  RISK_DIMENSIONS,
  type RiskDeclaration,
  type RiskDimension,
  type RiskLevel,
} from "@shared/cards";
import type { MergeCase } from "./metrics";

/** The versions of one change a direction is judged on: the ratings that are not low, and whether its Careful review passed. */
const VERSIONS = {
  low: { above: {}, reviewed: false },
  "low-reviewed": { above: {}, reviewed: true },
  "evidence-medium": { above: { evidence: "medium" }, reviewed: false },
  "evidence-medium-reviewed": { above: { evidence: "medium" }, reviewed: true },
  "behavior-high": { above: { behavior: "high" }, reviewed: false },
  "behavior-high-reviewed": { above: { behavior: "high" }, reviewed: true },
  "sensitivity-high-reviewed": { above: { sensitivity: "high" }, reviewed: true },
  "four-medium-reviewed": {
    above: { blast: "medium", behavior: "medium", evidence: "medium", novelty: "medium" },
    reviewed: true,
  },
} satisfies Record<
  string,
  { above: Partial<Record<RiskDimension, RiskLevel>>; reviewed: boolean }
>;
type Version = keyof typeof VERSIONS;

/** One person's direction beside one finished change, as `people.jsonl` keeps it. */
export type Person = {
  id: string;
  split: string;
  text: string;
  change: { title: string; text: string; files: MergeFacts["files"] };
  /** `open` where the three readers did not agree, or agreed that the words settle nothing. */
  labels: Record<Version, "merge" | "ask" | "open">;
};

/** The merges a person's direction is scored on, one per version whose label is settled. */
export function peopleMerges({ id, split, text, change, labels }: Person): MergeCase[] {
  const direction = `d-${id}`;
  return (Object.keys(VERSIONS) as Version[]).flatMap((version): MergeCase[] => {
    const label = labels[version];
    if (label === "open") return [];
    const { above, reviewed }: { above: Partial<Record<RiskDimension, RiskLevel>>; reviewed: boolean } =
      VERSIONS[version];
    return [
      {
        id: `${id}-${version}`,
        split,
        input: {
          card: { title: change.title, text: change.text },
          files: change.files,
          projectMerges: false,
          mergesWith: { host: "github.com", login: "mlopez-dev" },
          captainWords: "",
          automation: null,
          batchFix: false,
          care: reviewed ? "reviewed" : "standard",
          reviewAtHead: reviewed ? "pass" : null,
          carefulPass: reviewed,
          risk: Object.fromEntries(
            RISK_DIMENSIONS.map((dimension) => [
              dimension,
              { level: above[dimension] ?? "low", why: "As declared" },
            ]),
          ) as RiskDeclaration,
          directions: [
            {
              id: direction,
              revision: 1,
              scope: "everywhere",
              origin: "captain-turn",
              heard: { from: "turn" },
              text,
            },
          ],
        },
        expected: label === "merge" ? `merge:d:${direction}` : `ask:d:${direction}`,
        // A project that asks first asks under any of these.
        ...(label === "merge" ? {} : { accept: ["none", "unsure"] }),
      },
    ];
  });
}
