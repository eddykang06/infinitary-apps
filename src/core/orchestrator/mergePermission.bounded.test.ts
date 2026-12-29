/**
 * INF-18256's report: the app merged a change under a standing direction that
 * never mentions merging, and merged although another direction forbade it to.
 * The rules, from that report's ask and docs/decision-models.md:
 *
 * 1. A direction merges a change only when its own words were read as letting
 *    changes merge. Words not read, unclear, or about something else permit
 *    nothing, whatever the merge question answers.
 * 2. A ban that applies leaves the merge to the person, whatever would merge
 *    it: another direction, the project's setting, or one set at the task's
 *    start. A ban on every merge always applies. A ban on some merges applies
 *    unless the merge question, having read it, said the change is outside it.
 * 3. Where the setting merges, an unsure, none or failed answer still merges
 *    when no direction was read as a ban (INF-15048, the maintainer's choice).
 * 4. A merge a setting makes, with no answer at this version of the questions,
 *    waits while a direction it depends on is out to be read for the first time,
 *    neither made nor left to the person, unless what was already read leaves it
 *    to the person (INF-20895's report: at the first start of an update,
 *    approvals ended before that read).
 * 5. A direction that gives two risk rules joined by "or" merges a change that
 *    meets either: every dimension rated low, or none rated high and a Careful
 *    review passed for that very version. A change that meets neither is left
 *    to the person, and so is one whose ratings were not declared (INF-21138's
 *    goal: a direction for plan-approved work gave these two rules, no reading
 *    held both, and every merge under it asked).
 *
 * A bounded check of the real `MergeDirections`, ledger and merge gate with a
 * stand-in decision model: two directions with every reading of their words,
 * every answer to the merge question, and every setting that may merge.
 */
import { RISK_DIMENSIONS, type RiskDeclaration, type RiskLevel } from "@shared/cards";
import type { DecisionAnswer } from "@shared/decisions";
import type { Rigor } from "@shared/rigor";
import { expect, it } from "vitest";
import { fakeCrewmate, setup } from "../../../tests/helpers/crewHarness";
import {
  beforeReadingQuestion,
  beforeWordsQuestion,
  limits,
  riskRead,
  wordsRead,
} from "../../../tests/helpers/mergeReadings";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { ComputerCopiesSide } from "../computers/copies";
import { nativeServing } from "../decisions/decisionModel";
import type { MergeDirection } from "../decisions/mergeQuestion";
import type { MergeWords } from "../decisions/mergeWords";
import type { RadarReading } from "../decisions/riskLimits";
import { DecisionStore } from "../storage/decisionStore";
import type { TaskDelivery } from "../storage/taskRecords";
import { seedTask } from "../tasks/seedTask";
import { seedProject } from "../workspace/seedProject";
import { MergeDirections } from "./mergeDirections";
import { mergeGate } from "./settleRefusals";

const HEAD = "3379ba48f52c7bb148dec39110463c4d0b280d09";

/** What merges a change here: only a direction, the project's own setting, or one set at the task's start under `d-tests`. */
const SETTINGS = ["asks first", "merges by itself", "set at start"] as const;
type Setting = (typeof SETTINGS)[number];

/** Every reading the words question can give, an ask that failed, and one the model abstained on. */
const WORDS = [
  "permits",
  "permits-bans-some",
  "asks",
  "bans-some",
  "bans-all",
  "nothing",
  "unsure",
  "failed",
  "abstained",
] as const satisfies readonly (MergeWords | "failed" | "abstained")[];
type Read = (typeof WORDS)[number];

const TESTS: MergeDirection = {
  id: "d-tests",
  text: "In meter, a pull request that only adds or repairs tests merges on its own once all checks pass.",
  revision: 1,
  origin: "captain-turn",
  heard: { from: "turn" },
  scope: "meter",
};
const BILLING: MergeDirection = {
  ...TESTS,
  id: "d-billing",
  text: "In meter, never merge billing changes yourself.",
};

const ANSWERS: Pick<DecisionAnswer, "value" | "outcome">[] = [
  ...[
    "merge:d:d-tests",
    "ask:d:d-tests",
    "merge:d:d-billing",
    "ask:d:d-billing",
    "none",
    "unsure",
  ].map((value) => ({ value, outcome: "answered" as const })),
  { value: "unsure", outcome: "abstained" },
  { value: "unsure", outcome: "failed" },
];

const permits = (read: Read | undefined) => read === "permits" || read === "permits-bans-some";
const bansSome = (read: Read | undefined) => read === "bans-some" || read === "permits-bans-some";

function harness() {
  const h = setup(fakeCrewmate());
  const project = (id: string, autonomy: boolean) =>
    seedProject(h.db, {
      id,
      name: id,
      path: scratchDir(`infinitary-${id}-`),
      origin: `https://github.com/octo/${id}.git`,
      delivery: "queue-pr",
      autonomy,
    });
  const asking = project("meter", false);
  const merging = project("meter-nightly", true);
  const at = {
    directions: [] as MergeDirection[],
    words: {} as Record<string, Read>,
    /** The risk rule each direction's words give; one not listed names no rating. */
    rules: {} as Record<string, RadarReading | "failed">,
    answer: ANSWERS[0] as (typeof ANSWERS)[number],
    /** What an answer about a direction's words waits for. */
    hear: Promise.resolve(),
    /** What an answer about a direction's risk rule waits for. */
    rate: Promise.resolve(),
  };
  const owner = () =>
    new MergeDirections(
      {
        ...h,
        copiesOf: () =>
          ({
            fileStats: async () => [
              { path: "src/export/format.test.ts", status: "M", added: 18, deleted: 0 },
            ],
          }) as unknown as ComputerCopiesSide,
      },
      {
        ledger: new DecisionStore(h.db),
        words: () => "Cover the meter export's dates.",
        directions: () => at.directions,
        everyDirection: () => at.directions,
        models: {
          allowsUse: () => true,
          switchMark: () => 0,
          decide: async (_caller, state, questions): Promise<Record<string, DecisionAnswer>> => {
            const serving = nativeServing(questions, "meter-decision-model");
            if (questions.merge)
              return { merge: { ...at.answer, version: serving.versions.merge ?? "" } };
            const id = (JSON.parse(String(state.facts.direction)) as { id: string }).id.slice(2);
            if (questions.words) await at.hear;
            const said = wordsRead(questions, at.words[id]);
            if (said) return said;
            await at.rate;
            return riskRead(questions, at.rules[id] ?? "none") ?? {};
          },
        },
      },
    );
  let made = 0;
  const task = (setting: Setting) => {
    const id = `export-dates-${made++}`;
    seedTask(h.tasks, {
      id,
      title: "Cover the meter export's dates",
      status: "running",
      repoId: setting === "merges by itself" ? merging.id : asking.id,
      branch: `inf/${id}`,
    });
    if (setting === "set at start")
      h.tasks.updateFields(
        id,
        {
          policies: {
            autonomy: true,
            autonomyDirection: { id: TESTS.id, revision: TESTS.revision },
          },
        },
        "firstmate",
      );
    h.tasks.delivery.recordChangeEvidence(id, { headSha: HEAD });
    return () => {
      const record = h.tasks.get(id);
      if (!record) throw new Error(`No task ${id}`);
      return record;
    };
  };
  /** Whether the app itself may merge now, on the grant a merge card would record: the answer's direction, else the setting. */
  const merges = (directions: MergeDirections, record: ReturnType<typeof task>): boolean => {
    const now = directions.current(record(), undefined, HEAD);
    const grant =
      now && now !== "checking" && !now.start && now.choice.startsWith("merge:")
        ? now.row
        : undefined;
    const refused = mergeGate(
      {
        tasks: h.tasks,
        repos: h.repos,
        cards: h.supervisor.cards,
        taskDelivery: () => "queue-pr",
        taskAutonomy: () => h.tasks.policiesOf(record())?.autonomy.value ?? false,
        mergeDecision: () => now,
      },
      record(),
      "merge-pr",
      "app",
      undefined,
      { head: HEAD, decision: grant },
    );
    return !refused;
  };
  return { h, at, owner, task, merges };
}

const CARD = {
  title: "Tests cover the meter export's dates",
  body: "<p>New cases for the export's dates.</p>",
};

/** The rules above, worked out from the two readings, the answer and the setting alone. */
function mayMerge(
  setting: Setting,
  words: Record<string, Read>,
  answer: (typeof ANSWERS)[number],
): boolean {
  const ids = Object.keys(words);
  if (ids.some((id) => words[id] === "bans-all")) return false;
  const answered = answer.outcome === "answered" ? answer.value : undefined;
  const read = (id: string) => words[id] !== "failed";
  if (setting === "asks first")
    return ids.some((id) => answered === `merge:d:${id}` && permits(words[id])) && ids.every(read);
  // The setting merges without an answer, so only a stop is left to look for.
  const weighed = answered === "none" || answered?.startsWith("merge:");
  if (ids.some((id) => bansSome(words[id])) && !weighed) return false;
  if (setting === "merges by itself") return !answered?.startsWith("ask:");
  return permits(words[TESTS.id]) && answered !== `ask:d:${TESTS.id}`;
}

it("merges only under words read as permitting it, and never against a ban that applies, for every reading, answer and setting", async () => {
  const { at, owner, task, merges } = harness();
  const wrong: string[] = [];
  let cases = 0;
  let merged = 0;
  at.directions = [TESTS, BILLING];
  for (const tests of WORDS)
    for (const billing of WORDS) {
      at.words = { [TESTS.id]: tests, [BILLING.id]: billing };
      // A direction's reading is kept for its words, so each pair of readings has its own wording.
      const said = ` Agreed for the readings ${tests} and ${billing}.`;
      at.directions = [TESTS, BILLING].map((d) => ({ ...d, text: d.text + said }));
      const directions = owner();
      for (const answer of ANSWERS)
        for (const setting of SETTINGS) {
          at.answer = answer;
          const record = task(setting);
          await directions.offer(record(), undefined, CARD);
          const may = mayMerge(setting, at.words, answer);
          const does = merges(directions, record);
          if (does !== may)
            wrong.push(
              `${JSON.stringify({ setting, words: at.words, answer })} ${does ? "merged" : "asked"}`,
            );
          if (may) merged++;
          cases++;
        }
    }
  expect(wrong.slice(0, 5)).toEqual([]);
  expect(cases).toBe(9 * 9 * 8 * 3);
  // Worked out by hand from the rules: 28 asking first, 300 where the project
  // merges by itself and 72 set at start, so rules that lost a right merge fail here.
  expect(merged).toBe(28 + 300 + 72);
});

/**
 * The same ban recorded only after the merge question answered, with no
 * answer at all, or with one that failed because the ban's words could not be
 * read in time: the setting would merge without asking again, so it merges
 * nothing while those words are being read, whatever they turn out to say.
 * Once read, the ban holds the merge, and until the question weighs a ban on
 * some merges, that ban may cover this one. Words no read is out for are no ban.
 */
it("lets no setting merge past a ban read after the answer, for every reading, and merges again once the question finds it outside", async () => {
  const { at, owner, task, merges } = harness();
  const wrong: string[] = [];
  let cases = 0;
  for (const setting of ["merges by itself", "set at start"] as const)
    for (const offered of ["before the ban", "too late to read it", "never"] as const)
      for (const billing of WORDS)
        for (const read of [true, false]) {
          const label = JSON.stringify({ setting, offered, billing, read });
          const check = (step: string, expected: boolean) => {
            if (merges(directions, record) !== expected)
              wrong.push(`${label} ${step} ${expected ? "asked" : "merged"}`);
          };
          const [tests, ban] = [TESTS, BILLING].map((d) => ({ ...d, text: `${d.text} ${label}` }));
          if (!tests || !ban) throw new Error("No directions");
          at.directions = [tests];
          at.words = { [TESTS.id]: "permits", [BILLING.id]: billing };
          at.answer = { value: "none", outcome: "answered" };
          const directions = owner();
          const record = task(setting);
          await directions.readAhead();
          if (offered === "before the ban") await directions.offer(record(), undefined, CARD);
          check("before the ban", true);

          at.directions = [tests, ban];
          if (offered === "too late to read it") {
            at.words[BILLING.id] = "failed";
            at.answer = { value: "unsure", outcome: "failed" };
            await directions.offer(record(), undefined, CARD);
            at.words[BILLING.id] = billing;
            at.answer = { value: "none", outcome: "answered" };
          }
          check("before the ban is read", true);
          if (read) {
            const reading = directions.readAhead();
            check("while the ban is read", false);
            await reading;
          }
          check("after the ban", !read || !(billing === "bans-all" || bansSome(billing)));

          await directions.offer(record(), undefined, CARD);
          check("once the question weighed it", billing !== "bans-all");
          cases++;
        }
  expect(wrong.slice(0, 5)).toEqual([]);
  expect(cases).toBe(2 * 3 * 9 * 2);
});

/**
 * An update that asks a new question of the directions' words starts with none
 * of them read, over approvals whose answers an older question gave. Each of
 * two directions, one of them the direction a start-set merge cites, may have
 * been read already or not.
 */
it("holds a merge a setting makes in place while a direction is first read after an update, for every reading, and settles it on what was read", async () => {
  const { h, at, owner, task, merges } = harness();
  const wrong: string[] = [];
  const bans = (read: Read) => read === "bans-all" || bansSome(read);
  const kept = (read: Read) => read !== "failed" && read !== "abstained";
  let cases = 0;
  let waited = 0;
  let merged = 0;
  for (const setting of ["merges by itself", "set at start"] as const)
    for (const earlier of ["none", "same facts", "other facts"] as const)
      for (const known of ["neither", "the cited one", "the other one"] as const)
        for (const tests of WORDS)
          for (const billing of WORDS) {
            const label = JSON.stringify({ setting, earlier, known, tests, billing });
            const [cited, other] = [TESTS, BILLING].map((d) => ({
              ...d,
              text: `${d.text} ${label}`,
            }));
            if (!cited || !other) throw new Error("No directions");
            const record = task(setting);
            at.directions = [cited, other];
            at.answer = { value: "none", outcome: "answered" };
            if (earlier !== "none") {
              at.words = { [cited.id]: "permits", [other.id]: "nothing" };
              await owner().offer(record(), undefined, CARD);
              beforeWordsQuestion(h.db, earlier === "other facts");
            }
            at.words = { [cited.id]: tests, [other.id]: billing };
            const already = { neither: [], "the cited one": [cited], "the other one": [other] };
            at.directions = already[known];
            await owner().readAhead();

            at.directions = [cited, other];
            const directions = owner();
            let hear = () => {};
            at.hear = new Promise((resolve) => (hear = resolve));
            const reading = directions.readAhead();
            const read = already[known]
              .map((d) => at.words[d.id])
              .filter((one) => one !== undefined);
            const settled =
              read.some(bans) ||
              (setting === "set at start" &&
                known === "the cited one" &&
                kept(tests) &&
                !permits(tests));
            const now = directions.current(record(), undefined, HEAD);
            const waits = directions.heard(record()) !== undefined;
            if (waits === settled || (now === "checking") !== waits || merges(directions, record))
              wrong.push(`${label} while it is read ${waits ? "waited" : "did not wait"}`);
            if (waits) waited++;

            hear();
            await reading;
            const may =
              !bans(tests) && !bans(billing) && (setting === "merges by itself" || permits(tests));
            const does = merges(directions, record);
            if (does !== may || directions.current(record(), undefined, HEAD) === "checking")
              wrong.push(`${label} once it was read ${does ? "merged" : "asked"}`);
            if (does) merged++;
            cases++;
          }
  expect(wrong.slice(0, 5)).toEqual([]);
  expect(cases).toBe(2 * 3 * 3 * 9 * 9);
  // Worked out by hand from the rules, for each of the three earlier answers: 81 pairs wait where
  // neither was read, 54 where the one read is no ban and 27 where a start's own, once read, permits
  // or got no answer; of the 81, 36 merge by the project's setting and 6 by one set at start.
  expect(waited).toBe(3 * (81 + 54 + 54 + (81 + 27 + 54)));
  expect(merged).toBe(3 * 3 * (36 + 6));
});

/**
 * A merge set at start stands on the cited direction's words even when no
 * answer was recorded for this version, as when the offer could not record
 * one: it waits until those words were read as permitting merges.
 */
it.each(WORDS)(
  "holds a merge set at start with no answer recorded unless the cited direction's words, read as %s, permit it",
  async (read) => {
    const { at, owner, task, merges } = harness();
    at.directions = [TESTS];
    at.words = { [TESTS.id]: read };
    const directions = owner();
    const record = task("set at start");
    expect(merges(directions, record)).toBe(false);
    await directions.readAhead();
    // A ban of its own on some merges was weighed by no answer, so it may cover this one.
    expect(merges(directions, record)).toBe(read === "permits");
    at.directions = [{ ...TESTS, revision: TESTS.revision + 1 }];
    expect(merges(directions, record)).toBe(false);
  },
);

/**
 * A change that asked, on a project that merges by itself, keeps asking after
 * another fact the question read changed: only the direction's own words
 * changing, or a new answer, lets the setting merge it.
 */
it("keeps leaving a merge to the person after another fact changes, until the direction that asked does", async () => {
  const { at, owner, task, merges } = harness();
  const ask: MergeDirection = {
    ...BILLING,
    text: "In meter, ask me before merging billing changes.",
  };
  at.directions = [ask];
  at.words = { [ask.id]: "asks", [TESTS.id]: "permits" };
  at.answer = { value: `ask:d:${ask.id}`, outcome: "answered" };
  const directions = owner();
  const record = task("merges by itself");
  await directions.offer(record(), undefined, CARD);
  expect(merges(directions, record)).toBe(false);
  at.directions = [ask, TESTS];
  expect(merges(directions, record)).toBe(false);
  at.directions = [TESTS];
  expect(merges(directions, record)).toBe(true);
});

/** Rule 5's direction, in words like the ones no reading held (INF-21138). */
const EITHER: MergeDirection = {
  ...TESTS,
  text: "In meter, a pull request from a plan I approved merges on its own once its checks pass, when either: 1. every risk dimension is low; or 2. every dimension is low or medium, none is high, and the change passed a Careful review.",
};
const EITHER_RULE = limits("low", "medium");
const ALL_LOW = limits("low");
const NO_HIGH = limits("medium");

const rated = (levels: Partial<Record<keyof RiskDeclaration, RiskLevel>>, rest: RiskLevel) =>
  Object.fromEntries(
    RISK_DIMENSIONS.map((dimension) => [
      dimension,
      { level: levels[dimension] ?? rest, why: "As the crewmate rated it" },
    ]),
  ) as RiskDeclaration;

/** None declared, every dimension at one level, each one alone above low, and one high among mediums. */
const RATINGS: (RiskDeclaration | undefined)[] = [
  undefined,
  ...(["low", "medium", "high"] as const).map((level) => rated({}, level)),
  ...RISK_DIMENSIONS.flatMap((dimension) =>
    (["medium", "high"] as const).map((level) => rated({ [dimension]: level }, "low")),
  ),
  rated({ sensitivity: "high" }, "medium"),
];

const EARLIER = "7d793037a0760186574b0282f2f435e7a1b2c3d4";
const CARES = ["quick", "standard", "reviewed"] as const satisfies readonly Rigor[];
const REVIEWS: Record<string, Partial<TaskDelivery>> = {
  "no review": {},
  "passed this version": { reviewVerdict: "pass", reviewSha: HEAD },
  "had findings": { reviewVerdict: "findings", reviewSha: HEAD },
  "was blocked": { reviewVerdict: "blocked", reviewSha: HEAD },
  "passed an earlier version": { reviewVerdict: "pass", reviewSha: EARLIER },
  "passed an earlier version of the same change": {
    reviewVerdict: "pass",
    reviewSha: EARLIER,
    reviewChange: "the-export-dates",
    versionReadings: { [HEAD]: "the-export-dates" },
  },
};
type Reviewed = { care: Rigor; review: string };
const REVIEWED: Reviewed[] = CARES.flatMap((care) =>
  Object.keys(REVIEWS).map((review) => ({ care, review })),
);

/** Rule 5, from its words alone. */
function meetsEither(risk: RiskDeclaration | undefined, { care, review }: Reviewed): boolean {
  const levels = Object.values(risk ?? {}).map((rating) => rating.level);
  if (levels.length < RISK_DIMENSIONS.length) return false;
  if (levels.every((level) => level === "low")) return true;
  return !levels.includes("high") && care === "reviewed" && review === "passed this version";
}

function setReviewed(
  h: ReturnType<typeof harness>["h"],
  id: string,
  { care, review }: Reviewed,
): void {
  h.tasks.updateFields(id, { policies: { rigor: care } }, "firstmate");
  seedDelivery(h.tasks, id, {
    reviewVerdict: undefined,
    reviewSha: undefined,
    reviewChange: undefined,
    versionReadings: undefined,
    ...REVIEWS[review],
  });
}

const levelsOf = (risk: RiskDeclaration | undefined) =>
  risk ? RISK_DIMENSIONS.map((dimension) => risk[dimension].level).join(" ") : "none declared";

it("merges under a direction with two risk rules exactly when either is met and nothing else asks, for every rating, care, review, ban and answer", async () => {
  const { h, at, owner, task, merges } = harness();
  at.directions = [EITHER, BILLING];
  at.rules = { [EITHER.id]: EITHER_RULE };
  const wrong: string[] = [];
  let cases = 0;
  let merged = 0;
  for (const billing of ["nothing", "bans-some", "bans-all"] as const) {
    at.words = { [EITHER.id]: "permits", [BILLING.id]: billing };
    at.directions = [EITHER, { ...BILLING, text: `${BILLING.text} Read as ${billing}.` }];
    const directions = owner();
    await directions.readAhead();
    for (const setting of ["asks first", "set at start"] as const)
      for (const answer of ANSWERS.filter(({ value }) => !value.endsWith(BILLING.id)))
        for (const reviewed of REVIEWED)
          for (const risk of RATINGS) {
            at.answer = answer;
            const record = task(setting);
            setReviewed(h, record().id, reviewed);
            await directions.offer(record(), undefined, CARD, risk);
            const may = mayMerge(setting, at.words, answer) && meetsEither(risk, reviewed);
            const does = merges(directions, record);
            if (does !== may)
              wrong.push(
                `${JSON.stringify({ setting, billing, answer, ...reviewed })} rated ${levelsOf(risk)} ${does ? "merged" : "asked"}`,
              );
            if (may) merged++;
            cases++;
          }
  }
  expect(wrong.slice(0, 5)).toEqual([]);
  expect(cases).toBe(3 * 2 * 6 * 18 * RATINGS.length);
  // Worked out by hand: 18 ways to be all low and 8 to be rated medium with the review passed are
  // 26. Asking first, one answer names the direction, under the two readings that ban nothing sure.
  // Set at start, five answers do not ask where nothing is banned, two where some merges are.
  expect(merged).toBe(26 * (2 + 5 + 2));
});

/** A change rated each way rule 5 tells apart, and one nobody rated. */
const RATED = [undefined, rated({}, "low"), rated({ undo: "medium" }, "low"), rated({}, "high")];

/**
 * The review can change while the merge card is up, at the same version: a
 * second review finds a fault, a pass is taken back or the care is lowered.
 * Neither way the app merges by itself may then use the pass the offer read.
 */
it("merges under two risk rules only while the review it rests on still stands, for every review before and after the offer", async () => {
  const { h, at, owner, task, merges } = harness();
  at.directions = [EITHER];
  at.words = { [EITHER.id]: "permits" };
  at.rules = { [EITHER.id]: EITHER_RULE };
  const directions = owner();
  await directions.readAhead();
  const wrong: string[] = [];
  let cases = 0;
  let merged = 0;
  for (const setting of ["asks first", "set at start"] as const)
    for (const risk of RATED)
      for (const before of REVIEWED)
        for (const after of REVIEWED) {
          const record = task(setting);
          setReviewed(h, record().id, before);
          await directions.offer(record(), undefined, CARD, risk);
          setReviewed(h, record().id, after);
          const stands = meetsEither(risk, before) && meetsEither(risk, after);
          const does = merges(directions, record);
          // An approval under the direction itself asks again once any fact it read changed.
          const may = setting === "set at start" || before === after ? stands : does && stands;
          if (does !== may)
            wrong.push(
              `${JSON.stringify({ setting, before, after })} rated ${levelsOf(risk)} ${does ? "merged" : "asked"}`,
            );
          if (does && setting === "set at start") merged++;
          cases++;
        }
  expect(wrong.slice(0, 5)).toEqual([]);
  expect(cases).toBe(2 * RATED.length * 18 * 18);
  // Every pair of reviews where all are low, and the one pair that passed this version both times.
  expect(merged).toBe(18 * 18 + 1);
});

/**
 * A merge set at start that no offer compared with the direction's risk rule,
 * as when the offer could not record its answer: its ratings were never
 * declared, so it meets no rule that merges by them, and one that asks only a
 * passed review is held to the review as it stands.
 */
it("holds a merge set at start that was never offered unless the direction limits no risk rating and any review it asks passed, and settles nothing while that is first read", async () => {
  const wrong: string[] = [];
  const REVIEW_ONLY = limits("any", "needed");
  const RULES: RadarReading[] = [
    "none",
    ALL_LOW,
    NO_HIGH,
    EITHER_RULE,
    REVIEW_ONLY,
    limits("any any any any unsure any any"),
  ];
  let cases = 0;
  for (const rule of [...RULES, "unsure", "failed"] as const)
    for (const reviewed of REVIEWED) {
      const { h, at, owner, task, merges } = harness();
      at.directions = [EITHER];
      at.words = { [EITHER.id]: "permits" };
      at.rules = { [EITHER.id]: rule };
      const label = JSON.stringify({ rule, ...reviewed });
      const directions = owner();
      const record = task("set at start");
      setReviewed(h, record().id, reviewed);
      if (merges(directions, record)) wrong.push(`${label} merged before it was read`);
      let rate = () => {};
      at.rate = new Promise((resolve) => (rate = resolve));
      const reading = directions.readAhead();
      const heard = directions.heard(record());
      await heard;
      const waits = directions.current(record(), undefined, HEAD) === "checking";
      if (!waits || merges(directions, record) || !directions.heard(record()))
        wrong.push(`${label} was settled while its risk rule was read`);
      rate();
      await reading;
      const passed = reviewed.care === "reviewed" && reviewed.review === "passed this version";
      const may = rule === "none" || (rule === REVIEW_ONLY && passed);
      if (merges(directions, record) !== may) wrong.push(`${label} once it was read`);
      if (directions.current(record(), undefined, HEAD) === "checking")
        wrong.push(`${label} still waits once it was read`);
      cases++;
    }
  expect(wrong.slice(0, 5)).toEqual([]);
  expect(cases).toBe(8 * 18);
});

/**
 * An update that reads the directions' risk rules anew answers no merge by
 * itself: an approval given under one risk rule goes on, and a merge left to
 * the person because no reading held its two rules stays with them until it is
 * offered again, when it merges if it meets either.
 */
it("changes no standing answer when an update reads risk rules anew, and lets a new offer merge by them, for every rule, rating, review and answer", async () => {
  const { h, at, owner, task, merges } = harness();
  const wrong: string[] = [];
  const reviews = [
    { care: "standard", review: "no review" },
    { care: "reviewed", review: "passed this version" },
  ] as const;
  const quiet: MergeDirection = { ...BILLING, text: "In meter, write billing notes in English." };
  const answers = ["merge:d:d-tests", "ask:d:d-tests", "none", "unsure"];
  let cases = 0;
  let released = 0;
  for (const setting of ["asks first", "merges by itself", "set at start"] as const)
    for (const rule of ["none" as const, ALL_LOW, NO_HIGH, EITHER_RULE])
      for (const risk of RATED)
        for (const reviewed of reviews)
          for (const value of answers) {
            const label = JSON.stringify({ setting, rule, value, ...reviewed });
            const direction = { ...EITHER, text: `${EITHER.text} ${label} ${levelsOf(risk)}` };
            const met = {
              none: true,
              [ALL_LOW]: !!risk && meetsEither(risk, { care: "standard", review: "" }),
              [NO_HIGH]: !!risk && !levelsOf(risk).includes("high"),
              [EITHER_RULE]: meetsEither(risk, reviewed),
            }[rule as string];
            const may = (met: boolean | undefined) =>
              setting === "asks first"
                ? value === "merge:d:d-tests" && !!met
                : value !== "ask:d:d-tests" && (setting === "merges by itself" || !!met);
            const check = (when: string, expected: boolean) => {
              const does = merges(owner(), record);
              if (does !== expected)
                wrong.push(`${label} rated ${levelsOf(risk)} ${when} ${does ? "merged" : "asked"}`);
            };
            const record = task(setting);
            setReviewed(h, record().id, reviewed);
            at.directions = [direction];
            at.words = { [direction.id]: "permits", [quiet.id]: "nothing" };
            at.answer = { value, outcome: "answered" };
            // The earlier question had no option for two rules, so it kept them as unsure.
            at.rules = { [direction.id]: rule === EITHER_RULE ? "unsure" : rule };
            await owner().offer(record(), undefined, CARD, risk);
            beforeReadingQuestion(h.db);
            const stood = may(rule === EITHER_RULE ? false : met);
            check("before the rule was read anew", stood);

            at.rules = { [direction.id]: rule };
            await owner().readAhead();
            check("once it was read anew", stood);
            at.directions = [direction, quiet];
            await owner().readAhead();
            // An approval under the direction itself asks again once another fact changed.
            check("after another direction came", stood && setting !== "asks first");
            await owner().offer(record(), undefined, CARD, risk);
            check("once offered again", may(met));
            if (may(met) && !stood) released++;
            cases++;
          }
  expect(wrong.slice(0, 5)).toEqual([]);
  expect(cases).toBe(3 * 4 * RATED.length * 2 * 4);
  // All low either way, or one medium with the review passed: 3 under one answer where the project
  // asks first and under three where the merge was set at start.
  expect(released).toBe(3 * (1 + 3));
});
