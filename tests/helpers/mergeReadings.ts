import { RISK_DIMENSIONS, type RiskDeclaration, type RiskLevel } from "@shared/cards";
import type { DecisionAnswer, DecisionQuestion } from "@shared/decisions";
import { nativeServing } from "../../src/core/decisions/decisionModel";
import { type MergeWords, WORDS_QUESTION_VERSION } from "../../src/core/decisions/mergeWords";
import { type RadarReading, READING_QUESTION_VERSION } from "../../src/core/decisions/riskLimits";
import type { AppDatabase } from "../../src/core/storage/db";

/** A kept risk reading in one word per rating limit, in `RISK_DIMENSIONS` order, and the review's effect. */
export const limits = (levels: string, review = "nothing"): RadarReading => {
  const each = levels.split(" ");
  return `limits ${(each.length === 1 ? RISK_DIMENSIONS.map(() => each[0]) : each).join(" ")} review ${review}`;
};

/** Rules as different people word them, each with words that give it. */
export const RISK_RULES: RadarReading[] = [
  // "Merge whatever's done." / "Every rating low, or leave it to me."
  "none",
  limits("low"),
  // "Nothing rated high." / "Only things you can take back, and nothing near the payments."
  limits("medium"),
  limits("any any low any low any any"),
  // "Medium is fine, but sensitivity has to be low, and novelty can be anything."
  limits("medium medium medium medium low any medium"),
  // "All low; or none high, if a review passed." / "Risky ones too, once someone has reviewed them."
  limits("low", "medium"),
  limits("low", "any"),
  // "Only what a reviewer passed." / "Reviewed, and nothing high."
  limits("any", "needed"),
  limits("medium", "needed"),
  // Words that speak of payments, or of a review, without saying how far that goes.
  limits("any any any any unsure any any"),
  limits("low", "unsure"),
  "unsure",
];

const ALLOWED: Record<string, RiskLevel[]> = {
  any: ["low", "medium", "high"],
  medium: ["low", "medium"],
  low: ["low"],
  // Words that limit a rating without a level let only the lowest through.
  unsure: ["low"],
};

/** Whether words that permit merging let this change by, worked out from the rule alone. */
export function letsBy(
  reading: RadarReading,
  risk: RiskDeclaration | undefined,
  reviewed: boolean,
): boolean {
  const { each, review } = rule(reading);
  if (reading === "unsure") return false;
  if (!reviewed && (review === "needed" || review === "unsure")) return false;
  const raised = reviewed && (review === "medium" || review === "any") ? ALLOWED[review] : [];
  return RISK_DIMENSIONS.every((dimension, i) => {
    const limit = each[i] as string;
    const level = risk?.[dimension].level;
    if (!level) return limit === "any";
    return ALLOWED[limit]?.includes(level) || raised?.includes(level);
  });
}

/** Whether words that permit no merge ask about this change by its ratings, worked out from the rule alone. */
export function asksAbout(reading: RadarReading, risk: RiskDeclaration | undefined): boolean {
  const { each } = rule(reading);
  return RISK_DIMENSIONS.some((dimension, i) => {
    const limit = each[i] as string;
    const level = risk?.[dimension].level;
    return (limit === "low" || limit === "medium") && (!level || !ALLOWED[limit]?.includes(level));
  });
}

/** The limit a reading sets on each rating, and the review's effect. */
function rule(reading: RadarReading): { each: string[]; review: string } {
  const [levels = "", review = ""] =
    reading === "none"
      ? [RISK_DIMENSIONS.map(() => "any").join(" "), "nothing"]
      : reading === "unsure"
        ? [RISK_DIMENSIONS.map(() => "unsure").join(" "), "unsure"]
        : reading.slice("limits ".length).split(" review ");
  return { each: levels.split(" "), review };
}

/**
 * What a model answers to each risk question when a direction's words read as
 * `reading`: the limit most ratings share as the one on the risk as a whole,
 * and only the others singled out. Words that let medium by once reviewed say
 * that only low goes by without a review, so there the whole is low.
 */
export function riskAnswers(reading: RadarReading): Record<string, string> {
  const { each, review } = rule(reading);
  const shared = (level: string) => each.filter((other) => other === level).length;
  const most = each.reduce((best, level) => (shared(level) > shared(best) ? level : best));
  const risk = review === "medium" ? "low" : most;
  const sides = each.map((level) => (level === risk ? "unnamed" : level));
  return {
    risk,
    about: sides.every((side) => side === "unnamed")
      ? risk === "any"
        ? "nothing"
        : "whole"
      : risk === "any"
        ? "sides"
        : "both",
    ...Object.fromEntries(RISK_DIMENSIONS.map((dimension, i) => [dimension, sides[i] ?? ""])),
    review,
  };
}

/**
 * The answers to a request asking what a direction's words say about risk, as
 * a reading or as each question's own answer; undefined for any other.
 */
export function riskRead(
  questions: Record<string, DecisionQuestion>,
  reading: RadarReading | "failed" | "abstained" | Record<string, string>,
): Record<string, DecisionAnswer> | undefined {
  if (!Object.hasOwn(questions, "review")) return undefined;
  const versions = nativeServing(questions, "risk-stand-in").versions;
  const answers =
    typeof reading !== "string"
      ? reading
      : reading === "failed" || reading === "abstained"
        ? undefined
        : riskAnswers(reading);
  return Object.fromEntries(
    Object.keys(questions).map((id): [string, DecisionAnswer] => [
      id,
      {
        value: answers?.[id] ?? "unsure",
        outcome: answers ? "answered" : (reading as "failed" | "abstained"),
        version: versions[id] ?? "",
      },
    ]),
  );
}

/**
 * A merge offer asks the merge question and, one request each per direction
 * with no kept reading, what that direction's words say about risk and about
 * merging (`readMergeQuestion`, `MergeReadings`). This answers them as
 * directions that permit merging, or say `words` about it, and set no risk
 * rule, so a stand-in written for the merge question alone keeps its meaning;
 * it returns undefined for the merge question's own request.
 */
export function readingsNone(
  questions: Record<string, DecisionQuestion>,
  words?: MergeWords,
): Record<string, DecisionAnswer> | undefined {
  return wordsRead(questions, words) ?? riskRead(questions, "none");
}

/** The answer to a request asking what a direction's words say about merging; undefined for any other. */
export function wordsRead(
  questions: Record<string, DecisionQuestion>,
  words: MergeWords | "failed" | "abstained" = "permits",
): Record<string, DecisionAnswer> | undefined {
  if (!Object.hasOwn(questions, "words")) return undefined;
  const version = nativeServing(questions, "words-stand-in").versions.words ?? "";
  return {
    words:
      words === "failed" || words === "abstained"
        ? { value: "unsure", outcome: words, version }
        : { value: words, outcome: "answered", version },
  };
}

/** How many of a stand-in's calls asked the merge question itself. */
export function mergeAsks(decide: {
  mock: { calls: [unknown, unknown, Record<string, DecisionQuestion>, ...unknown[]][] };
}): number {
  return decide.mock.calls.filter(([, , questions]) => Object.hasOwn(questions, "merge")).length;
}

/**
 * Leaves the ledger as an update to the words question finds it: no reading of
 * what a direction's words say about merging, and answers that name no version
 * of that question. With `otherFacts` they read other facts than a merge reads
 * now, as answers do when an update adds one.
 */
export function beforeWordsQuestion(db: AppDatabase, otherFacts: boolean): void {
  db.prepare("DELETE FROM decisions WHERE kind='merge-reading' AND rule LIKE ?").run(
    `%${WORDS_QUESTION_VERSION}`,
  );
  db.prepare(
    `UPDATE decisions SET facts_json=json_set(facts_json,
       '$.version',replace(json_extract(facts_json,'$.version'),?,''),
       '$.contextSha',CASE WHEN ? THEN 'other facts' ELSE json_extract(facts_json,'$.contextSha') END)
     WHERE kind='merge' AND facts_json IS NOT NULL`,
  ).run(`+${WORDS_QUESTION_VERSION}`, otherFacts ? 1 : 0);
}

/**
 * Leaves the ledger as an update to the risk reading question finds it: no
 * reading of any direction's risk rule, and answers an earlier version of that
 * question gave.
 */
export function beforeReadingQuestion(db: AppDatabase): void {
  db.prepare("DELETE FROM decisions WHERE kind='merge-reading' AND rule LIKE ?").run(
    `%${READING_QUESTION_VERSION}`,
  );
  db.prepare(
    `UPDATE decisions SET facts_json=json_set(facts_json,
       '$.version',replace(json_extract(facts_json,'$.version'),?,'reading1'))
     WHERE kind='merge' AND facts_json IS NOT NULL`,
  ).run(READING_QUESTION_VERSION);
}
