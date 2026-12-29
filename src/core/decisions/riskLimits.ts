import { RISK_DIMENSIONS, type RiskDeclaration, type RiskDimension } from "@shared/cards";
import type { DecisionQuestion } from "@shared/decisions";
import { RISK_WORDS, ratingLimits } from "@shared/risk";
import { type MergeWords, permitsMerging } from "./mergeWords";

export const READING_QUESTION_VERSION = "reading13";

/**
 * The highest a rating may be under a direction's words before they leave the
 * change to the person: `any` sets no limit, and `unsure` is a limit whose
 * level the words, or the model reading them, leave unclear.
 */
export const RISK_ALLOWED = ["any", "medium", "low", "unsure"] as const;
export type RiskLimit = (typeof RISK_ALLOWED)[number];

/**
 * What the words make of a passed Careful review: nothing, a must for every
 * merge, or a raise of every limit to medium or to any rating.
 */
export const REVIEW_EFFECTS = ["nothing", "needed", "medium", "any", "unsure"] as const;
export type ReviewEffect = (typeof REVIEW_EFFECTS)[number];

export type RiskRule = {
  limits: Readonly<Record<RiskDimension, RiskLimit>>;
  review: ReviewEffect;
};

/**
 * What one direction's words say about a change's risk, as it is kept: `none`
 * sets no limit and asks no review, `unsure` could not be read, and anything
 * else is one limit per rating in `RISK_DIMENSIONS` order and the review's
 * effect (`riskReading`, `riskRule`).
 *
 * The parts are general on purpose. An earlier build offered whole rules to
 * pick from, such as "all low, or none high once reviewed", and each such rule
 * was one person's: other people's words fitted none of them and read as
 * unsure, which asks about every merge.
 */
export type RadarReading = "none" | "unsure" | `limits ${string}`;

export function riskReading({ limits, review }: RiskRule): RadarReading {
  const levels = RISK_DIMENSIONS.map((dimension) => limits[dimension]);
  if (levels.every((level) => level === "any") && review === "nothing") return "none";
  // i18n-exempt: how the decisions ledger keeps a reading
  return `limits ${levels.join(" ")} review ${review}`;
}

/** The rule a kept reading states; undefined for one that states none or that this build cannot read. */
export function riskRule(reading: string | undefined): RiskRule | undefined {
  const match = reading?.match(/^limits (.+) review (\S+)$/);
  if (!match) return undefined;
  const levels = (match[1] as string).split(" ");
  const review = match[2] as ReviewEffect;
  if (
    levels.length !== RISK_DIMENSIONS.length ||
    !levels.every((level) => (RISK_ALLOWED as readonly string[]).includes(level)) ||
    !REVIEW_EFFECTS.includes(review)
  )
    return undefined;
  return {
    limits: Object.fromEntries(
      RISK_DIMENSIONS.map((dimension, i) => [dimension, levels[i]]),
    ) as RiskRule["limits"],
    review,
  };
}

const RANK = { low: 0, medium: 1, high: 2, any: 2 } as const;

/**
 * Whether a merge the words permit keeps within their rule. Read strictly
 * where the words are unclear: an unsure limit counts as low, since no rating
 * is lower and words that let any change merge by its risk let that one, and
 * an unsure review as needed. A rating nobody declared keeps within no limit.
 */
export function withinRiskRule(
  rule: RiskRule,
  risk: RiskDeclaration | undefined,
  carefulPass: boolean,
): boolean {
  if ((rule.review === "needed" || rule.review === "unsure") && !carefulPass) return false;
  const raised =
    carefulPass && (rule.review === "medium" || rule.review === "any") ? RANK[rule.review] : 0;
  return RISK_DIMENSIONS.every((dimension) => {
    const limit = rule.limits[dimension];
    if (limit === "any") return true;
    const level = risk?.[dimension].level;
    return !!level && RANK[level] <= Math.max(raised, limit === "medium" ? RANK.medium : RANK.low);
  });
}

/**
 * Whether words that permit no merge ask about this change by its ratings: one
 * is above a limit they plainly set, or none was declared. An unsure limit
 * forces nothing, so the merge question still judges those words.
 */
export function asksByRisk(rule: RiskRule, risk: RiskDeclaration | undefined): boolean {
  return RISK_DIMENSIONS.some((dimension) => {
    const limit = rule.limits[dimension];
    if (limit === "any" || limit === "unsure") return false;
    const level = risk?.[dimension].level;
    return !level || RANK[level] > RANK[limit];
  });
}

const label = (dimension: RiskDimension) => RISK_WORDS[dimension].label;

/** The ratings a rule limits, grouped by limit, as a served fact. */
function limitWords(levelOf: (dimension: RiskDimension) => "any" | "medium" | "low"): string {
  const at = (level: string) => RISK_DIMENSIONS.filter((dimension) => levelOf(dimension) === level);
  const [low, medium] = [at("low"), at("medium")];
  const all = RISK_DIMENSIONS.length;
  // i18n-exempt: facts served to the decision model
  if (low.length === all) return "every dimension is rated low";
  // i18n-exempt: facts served to the decision model
  if (medium.length === all) return "no dimension is rated high";
  return [
    // i18n-exempt: facts served to the decision model
    ...(low.length ? [`${low.map(label).join(", ")} rated low`] : []),
    // i18n-exempt: facts served to the decision model
    ...(medium.length ? [`${medium.map(label).join(", ")} not rated high`] : []),
  ].join(" and ");
}

/**
 * A direction's rule beside its words, already compared with the declared
 * ratings and the review, so the merge question judges only the other
 * conditions: held-out scoring showed a low-tier model answering unsure on a
 * direction whose ratings it had to compare itself. Its form follows what the
 * words do: one that permits says when it merges, any other when it asks.
 */
export function riskCondition(
  reading: RadarReading | undefined,
  words: MergeWords | undefined,
  risk: RiskDeclaration | undefined,
  carefulPass: boolean,
): { risk_condition?: string; risk_condition_met?: boolean } {
  const rule = riskRule(reading);
  if (!rule) return {};
  if (!permitsMerging(words)) {
    const plain = RISK_DIMENSIONS.filter((d) => ["medium", "low"].includes(rule.limits[d]));
    if (!plain.length) return {};
    const over = (level: "medium" | "low") => plain.filter((d) => rule.limits[d] === level);
    const all = RISK_DIMENSIONS.length;
    const name = (dimensions: RiskDimension[]) =>
      // i18n-exempt: facts served to the decision model
      dimensions.length === all ? "any dimension" : dimensions.map(label).join(" or ");
    const parts = [
      // i18n-exempt: facts served to the decision model
      ...(over("medium").length ? [`${name(over("medium"))} is rated high`] : []),
      // i18n-exempt: facts served to the decision model
      ...(over("low").length ? [`${name(over("low"))} is rated medium or high`] : []),
    ];
    return {
      // i18n-exempt: facts served to the decision model
      risk_condition: `asks when ${parts.join(", or ")}`,
      risk_condition_met: asksByRisk(rule, risk),
    };
  }
  const strict = (dimension: RiskDimension) => {
    const limit = rule.limits[dimension];
    return limit === "unsure" ? "low" : limit;
  };
  const limited = RISK_DIMENSIONS.some((dimension) => rule.limits[dimension] !== "any");
  // i18n-exempt: facts served to the decision model
  const reviewed = "a Careful review passed for this version";
  const conditions = [
    ...(limited ? [limitWords(strict)] : []),
    ...(rule.review === "needed" || rule.review === "unsure" ? [reviewed] : []),
  ].join(" and ");
  const raised =
    limited && rule.review === "any"
      ? // i18n-exempt: facts served to the decision model
        `, and also at any rating when ${reviewed}`
      : limited && rule.review === "medium"
        ? // i18n-exempt: facts served to the decision model
          `, reviewed or not, and also when ${limitWords((d) => (strict(d) === "any" ? "any" : "medium"))} and ${reviewed}`
        : "";
  if (!conditions) return {};
  return {
    // i18n-exempt: facts served to the decision model
    risk_condition: `merges when ${conditions}${raised}`,
    risk_condition_met: withinRiskRule(rule, risk, carefulPass),
  };
}

/** What each rating is about, in the words a person without the app's names for them would use. */
const ABOUT: Readonly<Record<RiskDimension, string>> = {
  // i18n-exempt: served to the decision model
  blast: "how much of the project it touches",
  // i18n-exempt: served to the decision model
  behavior: "how much it changes what people using the project get",
  // i18n-exempt: served to the decision model
  undo: "how hard it is to take back",
  // i18n-exempt: served to the decision model
  evidence: "how well it was shown to work",
  // i18n-exempt: served to the decision model
  sensitivity: "how much it puts security, privacy or money at stake",
  // i18n-exempt: served to the decision model
  novelty: "how new it is here",
  // i18n-exempt: served to the decision model
  deps: "what outside packages it brings in",
};

/**
 * What a side's own question answers: a limit the words set on that rating by
 * itself, or `unnamed`, where only what they say of the risk as a whole holds.
 */
type SideAnswer = "unnamed" | RiskLimit;

/**
 * One direction's risk rule, asked on that direction's words alone: one
 * question on a change's risk as a whole, one on what the words say about risk
 * at all, one on each rating by itself and one on a review. Every question
 * offers the same few levels to every person, so no answer states one person's
 * rule, and code puts the answers together (`composeRiskReading`).
 *
 * The whole and the single ratings are asked apart because one question for
 * both spread a word on one side, such as "if it can be undone", over the
 * others. What the words are about is asked by itself because Jev, asked about
 * one side alone, abstained on kinds of change that side could also describe,
 * such as documentation or package updates.
 */
export function readingQuestions(direction: {
  id: string;
}): Record<"risk" | "about" | RiskDimension | "review", DecisionQuestion> {
  const id = `d:${direction.id}`;
  const common = {
    type: "choice",
    version: READING_QUESTION_VERSION,
    abstain: "unsure",
    explicitAbstention: true,
  } as const;
  // i18n-exempt: served to the decision model
  const app =
    "A person gives an app's assistant lasting directions about changes to their projects, in their own words. The app can merge a finished change into a project's main version by itself, or leave it to the person.";
  // i18n-exempt: served to the decision model
  const what =
    "what to ask about or leave alone, such as a file, a feature, payments, bookings, photos, a machine, a project, a person or a time";
  // i18n-exempt: served to the decision model
  const unreviewed =
    "When a review lets a change pass at a higher rating, give the limit without the review.";
  const sides = RISK_DIMENSIONS.map((dimension): [RiskDimension, DecisionQuestion] => {
    const { label: name, levels } = RISK_WORDS[dimension];
    const about = ABOUT[dimension];
    // i18n-exempt: served to the decision model
    return [
      dimension,
      {
        ...common,
        instructions: [
          `${app} One of a change's risk ratings is ${name}: ${about}. Low is ${levels.low}. Medium is ${levels.medium}. High is ${levels.high}.`,
          `Do the words of direction ${id} single out this rating, by its name or by speaking of ${about}, and how high may it then be before they leave the change to the person?`,
          `Answer unnamed when they do not single it out: when they speak of a change's risk as a whole or of all its ratings together, of another rating, of tests or a review, or of ${what}.`,
          `When they single it out without a level, the limit is low. ${unreviewed}`,
        ].join("\n"),
        criteria: {
          unnamed: `The words of ${id} do not single out ${name}: what they say is about all the ratings, another one or none.`,
          any: `The words of ${id} single out ${name} and say that any rating of it is fine.`,
          medium: `The words of ${id} single out ${name}, let low and medium go by, and keep only high for the person.`,
          low: `The words of ${id} single out ${name} and let only low go by, or name no level.`,
          unsure: `The words of ${id} single out ${name}, but contradict themselves on its level.`,
        } satisfies Record<SideAnswer, string>,
      },
    ];
  });
  // i18n-exempt: served to the decision model
  const names = RISK_DIMENSIONS.map(label).join(", ");
  return {
    // i18n-exempt: served to the decision model
    risk: {
      ...common,
      instructions: [
        `${app} Every change is rated low, medium or high on seven sides of its risk: ${names}.`,
        `Do the words of direction ${id} speak of a change's risk as a whole, and how high may its ratings be before they leave the change to the person?`,
        "Words speak of the risk as a whole when they say how risky, scary, dangerous, safe, serious or important a change may be, whatever it is about, or how its ratings may stand together. The limit is the level they name. Most people name none, as in nothing risky or ask me when it matters: then the limit is low. Leave out what they say of single ratings, such as one that must be low or may be high, and give the limit for all the others.",
        `Answer any when they do not speak of it: when they speak only of one rating or one side of risk, such as whether a change can be undone, of tests or a review, or of ${what}.`,
        unreviewed,
      ].join("\n"),
      criteria: {
        any: `The words of ${id} do not say how risky a change may be as a whole, or say that any risk may go by.`,
        medium: `The words of ${id} say medium is fine, or that a change goes by unless something about it is rated high, whatever kind of change they are about and whatever they say of single ratings.`,
        low: `The words of ${id} let only low go by, whatever kind of change they are about and whatever they say of single ratings, or keep risky, scary or important changes for the person without naming a level.`,
        unsure: `The words of ${id} name levels for a change's risk as a whole that contradict each other.`,
      } satisfies Record<RiskLimit, string>,
    },
    // i18n-exempt: served to the decision model
    about: {
      ...common,
      instructions: [
        `${app} The person may say which kinds of changes merge, how risky a change may be, or both.`,
        `What do the words of direction ${id} say about risk?`,
        `One side of risk is how a change does on one of these alone: ${RISK_DIMENSIONS.map((dimension) => `${label(dimension)}, ${ABOUT[dimension]}`).join("; ")}. A kind of change, such as documents, tests, an update, a page or payments, is not a side of risk.`,
      ].join("\n"),
      criteria: {
        nothing: `The words of ${id} say nothing about risk: they go by the kind of change, by ${what}, by tests, a review or someone's approval, or they are about something else.`,
        whole: `The words of ${id} speak of how risky, scary, safe or important a change is as a whole, or of all its ratings together.`,
        sides: `The words of ${id} speak of one or some sides of risk alone, by name or by what they rate, such as whether a change can be undone.`,
        both: `The words of ${id} speak of risk as a whole and also treat one or some sides apart.`,
        unsure: `The words of ${id} contradict themselves on it.`,
      },
    },
    ...(Object.fromEntries(sides) as Record<RiskDimension, DecisionQuestion>),
    // i18n-exempt: served to the decision model
    review: {
      ...common,
      instructions: [
        `${app} The person can have a change go through a careful review: an independent reviewer checks its final version.`,
        `What do the words of direction ${id} make depend on such a review?`,
        "Any words for someone other than the person and the assistant checking or approving a change count as a review, unless they want one named person. The person's own look and automatic tests do not count.",
        "Answer nothing when the words want a review only for some changes, such as one kind of change or one project: each change is held to that elsewhere.",
      ].join("\n"),
      criteria: {
        nothing: `The words of ${id} speak of no such review, or want one only for some changes.`,
        needed: `The words of ${id} want a review passed, or someone else's approval, before any change merges without the person, even one rated low.`,
        medium: `The words of ${id} let a change rated low merge without a review, and once a review passed also one rated medium, or one with nothing rated high.`,
        any: `The words of ${id} let some changes merge without a review, and once a review passed also one rated high.`,
        unsure: `The words of ${id} contradict themselves on what a review changes.`,
      } satisfies Record<ReviewEffect, string>,
    },
  };
}

/** What a model that answers the set in one call works out first (`DecisionCaller.working`). */
// i18n-exempt: served to the decision model
export const READING_WORKING =
  "say, in your own words, what the direction asks of a change's risk and of a review, if anything.";

/**
 * The reading the answers state together (`ratingLimits`). Unsure when no
 * limit could be read, since a merge may then never go on without the person.
 */
export function composeRiskReading(answers: Readonly<Record<string, string>>): RadarReading {
  const limits = ratingLimits(answers) as RiskRule["limits"];
  if (RISK_DIMENSIONS.every((dimension) => limits[dimension] === "unsure")) return "unsure";
  return riskReading({ limits, review: answers.review as ReviewEffect });
}
