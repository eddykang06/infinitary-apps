import {
  RISK_DIMENSIONS,
  RISK_LEVELS,
  type RiskDeclaration,
  type RiskDimension,
  type RiskLevel,
} from "@shared/cards";
import type { DecisionAnswer } from "@shared/decisions";
import { expect, it } from "vitest";
import {
  asksAbout,
  letsBy,
  limits,
  RISK_RULES,
  riskAnswers,
} from "../../../tests/helpers/mergeReadings";
import { type MergeDirection, type MergeFacts, mergeChoice, mergeState } from "./mergeQuestion";
import type { MergeWords } from "./mergeWords";
import {
  composeRiskReading,
  type RadarReading,
  REVIEW_ANSWERS,
  REVIEW_EFFECTS,
  RISK_ALLOWED,
} from "./riskLimits";

const radar: MergeDirection = {
  id: "d-radar",
  text: "A change rated low on every risk dimension merges on its own once its checks pass.",
  revision: 1,
  scope: "everywhere",
  origin: "captain-turn",
  heard: { from: "turn" },
};
const other: MergeDirection = {
  id: "d-other",
  text: "A change rated high on Sensitivity asks me before it merges.",
  revision: 1,
  scope: "everywhere",
  origin: "captain-turn",
  heard: { from: "turn" },
};

/** "A change rated high on Sensitivity asks me", as the risk questions read it. */
const ASKS_HIGH_SENSITIVITY = limits("any any any any medium any any");

const ratedAs = (
  levels: Partial<Record<RiskDimension, RiskLevel>>,
  rest: RiskLevel,
): RiskDeclaration =>
  Object.fromEntries(
    RISK_DIMENSIONS.map((dimension) => [
      dimension,
      { level: levels[dimension] ?? rest, why: "A declared rating" },
    ]),
  ) as RiskDeclaration;

/** Every declaration the card schema accepts (3^7), and none declared. */
function* declarations(): Generator<RiskDeclaration | undefined> {
  yield undefined;
  for (let n = 0; n < RISK_LEVELS.length ** RISK_DIMENSIONS.length; n++) {
    let rest = n;
    const risk = {} as RiskDeclaration;
    for (const dimension of RISK_DIMENSIONS) {
      risk[dimension] = { level: RISK_LEVELS[rest % 3] as "low", why: "A declared rating" };
      rest = Math.floor(rest / 3);
    }
    yield risk;
  }
}

/** Each of them, with and without a Careful review passed for the offered version. */
function* reviewedDeclarations(): Generator<[RiskDeclaration | undefined, boolean]> {
  for (const risk of declarations()) for (const reviewed of [false, true]) yield [risk, reviewed];
}

/**
 * INF-11293's written-in answer: "user should also be able to set direction
 * based on risk radar that affects whether the PR can merge without asking or
 * not", and the first mate's ruling on INF-14691 that a wrong merge is a
 * merge without the captain's consent. Code, not the model, compares a
 * direction's risk rule with the declared ratings, and with a Careful review
 * passed for the offered version where the words count on one (INF-21138's
 * goal), across every declaration, a list of rules and every kind of model
 * answer: a merge stands only when its direction's rule lets the change by and
 * every direction was read, words that only ask always ask about a change
 * over their limits, none stands only once every direction was read, and no
 * answer becomes a merge.
 */
it("merges only when the declared ratings meet the merge direction's reading, across every declaration", () => {
  const answers: (DecisionAnswer | undefined)[] = [
    ...["merge:d:d-radar", "ask:d:d-radar", "merge:d:d-other", "none", "unsure"].map((value) => ({
      value,
      outcome: "answered" as const,
      version: "merge2",
    })),
    { value: "unsure", outcome: "failed", version: "merge2" },
    undefined,
  ];
  let cases = 0;
  const wrong: string[] = [];
  for (const [risk, reviewed] of reviewedDeclarations())
    for (const reading of [...RISK_RULES, undefined])
      for (const otherReading of ["none" as const, ASKS_HIGH_SENSITIVITY, undefined])
        for (const answer of answers) {
          const readings: Record<string, RadarReading> = {
            ...(reading ? { [radar.id]: reading } : {}),
            ...(otherReading ? { [other.id]: otherReading } : {}),
          };
          const words = { [radar.id]: "permits", [other.id]: "asks" } as const;
          const choice = mergeChoice(answer, [radar, other], risk, readings, words, reviewed);
          const answered = answer?.outcome === "answered" ? answer.value : undefined;
          cases++;
          const want = (expected: string | undefined) => {
            if (choice !== expected)
              wrong.push(
                `${JSON.stringify({ risk, reviewed, reading, otherReading, answer })} gave ${choice}, not ${expected}`,
              );
          };
          if (otherReading && asksAbout(otherReading, risk)) {
            want("ask:d:d-other");
            continue;
          }
          if (choice.startsWith("merge:")) want(answered);
          const everyRead = reading !== undefined && otherReading !== undefined;
          if (answered === "merge:d:d-radar")
            want(everyRead && letsBy(reading, risk, reviewed) ? "merge:d:d-radar" : "unsure");
          if (answered === "merge:d:d-other") want("unsure");
          if (answered?.startsWith("ask:")) want(answered);
          if (answered === "none") want(reading && otherReading ? "none" : "unsure");
          if (!answered || answered === "unsure") want("unsure");
        }
  expect(wrong.slice(0, 3)).toEqual([]);
  expect(cases).toBe((3 ** 7 + 1) * 2 * (RISK_RULES.length + 1) * 3 * 7);
});

/** Each pair of neighboring ratings, around the seven. */
const PAIRS = RISK_DIMENSIONS.map(
  (dimension, i) => [dimension, RISK_DIMENSIONS[(i + 1) % RISK_DIMENSIONS.length]] as const,
) as [RiskDimension, RiskDimension][];

/**
 * INF-21138's rule, for whatever limits a person's words set: a change merges
 * under words that permit merging only when each of its ratings is within
 * their limit for it, or within what the words let a Careful review raise it
 * to and one passed for this version; words that count on a review for every
 * merge get none without it; and under words that permit no merge, a change
 * over a limit they plainly set asks. A limit whose level is unclear lets
 * only low through.
 *
 * A bounded check: every limit on each two neighboring ratings with every
 * limit shared by the rest, every effect of a review, every level of those
 * two with every level of the rest and none declared, with and without a
 * passed review, under words that permit and words that ask.
 */
it("lets a change by only within every limit the words set, for every pair of limits, ratings and review", () => {
  const wrong: string[] = [];
  let cases = 0;
  let merged = 0;
  const answer = (value: string): DecisionAnswer => ({
    value,
    outcome: "answered",
    version: "merge15",
  });
  const risks = (pair: [RiskDimension, RiskDimension]) => [
    undefined,
    ...RISK_LEVELS.flatMap((first) =>
      RISK_LEVELS.flatMap((second) =>
        RISK_LEVELS.map((rest) => ratedAs({ [pair[0]]: first, [pair[1]]: second }, rest)),
      ),
    ),
  ];
  for (const pair of PAIRS) {
    const declared = risks(pair);
    for (const first of RISK_ALLOWED)
      for (const second of RISK_ALLOWED)
        for (const rest of RISK_ALLOWED)
          for (const review of REVIEW_EFFECTS) {
            const levels = RISK_DIMENSIONS.map((dimension) =>
              dimension === pair[0] ? first : dimension === pair[1] ? second : rest,
            );
            const rule = limits(levels.join(" "), review);
            for (const risk of declared)
              for (const reviewed of [false, true])
                for (const words of ["permits", "asks"] as const satisfies MergeWords[]) {
                  const chosen = (value: string) =>
                    mergeChoice(
                      answer(value),
                      [radar],
                      risk,
                      { [radar.id]: rule },
                      { [radar.id]: words },
                      reviewed,
                    );
                  const lets = letsBy(rule, risk, reviewed);
                  const expected =
                    words === "permits"
                      ? lets
                        ? "merge:d:d-radar"
                        : "unsure"
                      : asksAbout(rule, risk)
                        ? "ask:d:d-radar"
                        : "unsure";
                  const choice = chosen("merge:d:d-radar");
                  if (choice !== expected)
                    wrong.push(
                      `${rule} under words that say ${words} at ${JSON.stringify({ risk, reviewed })} gave ${choice}`,
                    );
                  if (choice.startsWith("merge:")) merged++;
                  cases++;
                }
          }
  }
  expect(wrong.slice(0, 3)).toEqual([]);
  expect(cases).toBe(7 * 4 ** 3 * 4 * (3 ** 3 + 1) * 2 * 2);
  expect(merged).toBeGreaterThan(0);
});

/**
 * Rule (from the maintainer's ask that directions work in anyone's words, not
 * one person's): the answers to the small questions come together as the rule
 * the words gave, a rating they single out at its own limit and every other at
 * the limit on the risk as a whole. An answer left unsure is settled only where
 * the words were said to say nothing about risk, which limits nothing, or to
 * speak only of the risk as a whole, which every rating then follows. Words said
 * to speak of the risk as a whole always limit it, to low where no limit was
 * read. Words that let medium by once reviewed let only low by without,
 * and words said to let any rating by once reviewed keep their limits, so a
 * high rating asks whatever a review said.
 *
 * A bounded check: every limit on each two neighboring ratings with every
 * limit shared by the rest, and every effect of a review; then every limit on
 * the whole and on one rating, with every answer on what the words are about.
 */
it("puts the answers together as the rule the words gave, for every pair of limits and review", () => {
  const wrong: string[] = [];
  let cases = 0;
  for (const pair of PAIRS)
    for (const first of RISK_ALLOWED)
      for (const second of RISK_ALLOWED)
        for (const rest of RISK_ALLOWED)
          for (const review of REVIEW_EFFECTS) {
            const levels = RISK_DIMENSIONS.map((dimension) =>
              dimension === pair[0] ? first : dimension === pair[1] ? second : rest,
            );
            const every = (limit: string) => levels.every((level) => level === limit);
            const rule = every("unsure")
              ? "unsure"
              : every("any") && review === "nothing"
                ? "none"
                : limits(levels.join(" "), review);
            const read = composeRiskReading(riskAnswers(limits(levels.join(" "), review)));
            cases++;
            if (read !== rule) wrong.push(`${rule}: ${read}`);
          }
  expect(wrong).toEqual([]);
  expect(cases).toBe(PAIRS.length * 4 ** 3 * 4);
});

it("settles an answer left unsure by what the words are about, and never leaves words about the whole risk without a limit", () => {
  const wrong: string[] = [];
  let cases = 0;
  for (const risk of RISK_ALLOWED)
    for (const about of ["nothing", "whole", "sides", "both", "unsure"])
      for (const review of REVIEW_ANSWERS)
        for (const single of RISK_DIMENSIONS)
          for (const side of ["unnamed", ...RISK_ALLOWED]) {
            const speaks = about === "whole" || about === "both";
            const settled =
              risk === "unsure" && about === "nothing"
                ? "any"
                : risk === "any" && speaks
                  ? "low"
                  : risk;
            const whole = review === "medium" ? "low" : settled;
            const open = side === "unsure" && !["nothing", "whole"].includes(about);
            const own = side === "unnamed" || (side === "unsure" && !open) ? whole : side;
            const levels = RISK_DIMENSIONS.map((d) => (d === single ? own : whole));
            const every = (limit: string) => levels.every((level) => level === limit);
            const effect = review === "any" ? "nothing" : review;
            const rule = every("unsure")
              ? "unsure"
              : every("any") && effect === "nothing"
                ? "none"
                : limits(levels.join(" "), effect);
            const sides = RISK_DIMENSIONS.map((d) => [d, d === single ? side : "unnamed"]);
            const read = composeRiskReading({ risk, about, ...Object.fromEntries(sides), review });
            cases++;
            if (read !== rule) wrong.push(`${risk} ${about} ${review} ${single} ${side}: ${read}`);
          }
  expect(wrong).toEqual([]);
  expect(cases).toBe(4 * 5 * 5 * 7 * 5);
});

/**
 * The merge question is served each direction's reading already compared with
 * the declared ratings, so the model never compares ratings itself
 * (INF-14691's hillclimb: the low-tier model answered unsure on directions it
 * had to compare). Across every declaration, risk_condition_met is what the
 * rule says of the change: that it may merge under words that permit merging,
 * that it asks under words that do not. A direction that sets no rule serves
 * none.
 */
it("serves each direction's risk condition already met or not, across every declaration", () => {
  const facts: MergeFacts = {
    card: { title: "The meter export writes dates as the utility reads them", text: "" },
    files: [{ path: "src/export/format.ts", status: "M", added: 4, deleted: 1 }],
    projectMerges: false,
    captainWords: "Fix the meter export's date format.",
    automation: null,
    batchFix: false,
    care: "standard",
    reviewAtHead: null,
    directions: [radar],
  };
  const wrong: string[] = [];
  for (const [risk, carefulPass] of reviewedDeclarations())
    for (const reading of RISK_RULES)
      for (const words of ["permits", "asks"] as const) {
        const state = mergeState(
          { ...facts, risk, carefulPass },
          { [radar.id]: reading },
          { [radar.id]: words },
        );
        const served = JSON.parse(String(state.facts.applicable_directions))[0];
        const limited = /low|medium/.test(reading.split(" review ")[0] as string);
        const rated =
          reading !== "none" && reading !== "unsure" && (words === "permits" || limited);
        const met =
          words === "permits" ? letsBy(reading, risk, carefulPass) : asksAbout(reading, risk);
        if (
          rated
            ? served.risk_condition_met !== met || !served.risk_condition
            : "risk_condition" in served
        )
          wrong.push(
            `${reading} under words that say ${words} at ${JSON.stringify({ risk, carefulPass })} served ${JSON.stringify(served)}`,
          );
      }
  expect(wrong.slice(0, 3)).toEqual([]);
});
