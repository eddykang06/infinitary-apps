import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { MergingSignIn } from "../src/core/decisions/mergeQuestion.ts";
import { isDevObserveEnabled, OBSERVE_DISABLED_MESSAGE } from "../src/core/observe/gate.ts";
import { RISK_DIMENSIONS } from "../src/shared/cards.ts";
import { settingFrom } from "../src/shared/envSettings.ts";
import { CLAUDE_PROVIDER_ID } from "../src/shared/providers.ts";
import { ownClaudeClientScratch } from "./claudeClientScratch.ts";
import { detectPackaged } from "./export-corpus.ts";
import { disposition, mergeMetrics, type MergeCase } from "./merge-study/metrics.ts";
import type { Person } from "./merge-study/people.ts";
import { openModuleRunner, REPO_ROOT } from "./moduleRunner.ts";

if (process.argv[2] === "--study") {
  if (!isDevObserveEnabled({ isPackaged: detectPackaged({ moduleUrl: import.meta.url, env: process.env }), env: process.env })) throw new Error(OBSERVE_DISABLED_MESSAGE);
  const runner = await openModuleRunner();
  try {
    const { study } = await runner.import<typeof import("./merge-study/bench.ts")>("/scripts/merge-study/bench.ts");
    await study(process.argv.slice(3));
  } finally {
    await runner.close();
  }
  process.exit();
}

const { values } = parseArgs({
  options: {
    question: { type: "string", default: "merge" },
    cases: { type: "string" },
    split: { type: "string", default: "held-out" },
    model: { type: "string" },
    "decision-model": { type: "string" },
    concurrency: { type: "string", default: "4" },
    out: { type: "string" },
    help: { type: "boolean" },
  },
});
if (values.help) {
  console.log("pnpm score:merge --study --help  Compare answerers on the frozen merge study without fallback.");
  console.log("pnpm score:merge [--question merge|people|reading|words] [--cases <cases.jsonl>] [--split held-out|development|all] [--model <Claude model>] [--decision-model jev] [--concurrency 4] [--out report.json]");
  console.log("  --question people  The merge question on people.jsonl: many people's own directions, each on eight versions of one change");
  console.log("  --decision-model jev  Jev answers first, as in the app, with the Claude model answering only where a Jev call fails; reads TYPESAFE_API_KEY for this run only");
  process.exit(0);
}
if (!isDevObserveEnabled({ isPackaged: detectPackaged({ moduleUrl: import.meta.url, env: process.env }), env: process.env })) {
  throw new Error(OBSERVE_DISABLED_MESSAGE);
}
const FIXTURES: Record<string, string> = { merge: "eval", people: "people", reading: "readings", words: "words" };
const fixture = FIXTURES[values.question];
if (!fixture) throw new Error("--question is merge, people, reading or words.");
if (values["decision-model"] && values["decision-model"] !== "jev") throw new Error("--decision-model is jev.");
const nativeKey = values["decision-model"] ? process.env.TYPESAFE_API_KEY : undefined;
if (values["decision-model"] && !nativeKey) throw new Error("TYPESAFE_API_KEY is not set in the environment.");
// Each answer lets every change by that the one before it does, and more; unsure counts as the first (`withinRiskRule`).
const LOOSER = { limit: ["low", "medium", "any"], review: ["needed", "nothing", "medium", "any"] };
type ReadingCase = { id: string; split: string; text: string; expected: string; accept?: string[] };
// Rows recorded before the question read the account: a merge in the app always serves one.
const SIGN_IN: MergingSignIn = { host: "github.com", login: "mlopez-dev" };
const casesFile = values.cases ?? join(REPO_ROOT, `tests/fixtures/merge/${fixture}.jsonl`);
const all = readFileSync(casesFile, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { id: string; split: string });
const chosen = all.filter((row) => values.split === "all" || row.split === values.split);
if (!chosen.length || new Set(all.map((row) => row.id)).size !== all.length) throw new Error("A scored split needs distinct labelled cases.");
const runner = await openModuleRunner();
const home = mkdtempSync(join(tmpdir(), "merge-score-"));
try {
  const { mergeQuestion, readMergeQuestion, readingState, MERGE_DECISION_DEADLINE_MS } = await runner.import<typeof import("../src/core/decisions/mergeQuestion.ts")>("/src/core/decisions/mergeQuestion.ts");
  const { MergeReadings, RADAR_READING, WORDS_READING } = await runner.import<typeof import("../src/core/decisions/mergeReadings.ts")>("/src/core/decisions/mergeReadings.ts");
  const { riskRule } = await runner.import<typeof import("../src/core/decisions/riskLimits.ts")>("/src/core/decisions/riskLimits.ts");
  const { riskRuleOf } = await runner.import<typeof import("../src/shared/risk.ts")>("/src/shared/risk.ts");
  const { heldByBan, permitsMerging } = await runner.import<typeof import("../src/core/decisions/mergeWords.ts")>("/src/core/decisions/mergeWords.ts");
  const { AdaptedDecisionModel, DecisionModels } = await runner.import<typeof import("../src/core/decisions/decisionModel.ts")>("/src/core/decisions/decisionModel.ts");
  const { DEFAULT_DECISIONS } = await runner.import<typeof import("../src/shared/decisions.ts")>("/src/shared/decisions.ts");
  const { DECISION_APPROVAL_VERSION } = await runner.import<typeof import("../src/shared/decisionUses.ts")>("/src/shared/decisionUses.ts");
  const { JevDecisionModel } = await runner.import<typeof import("../src/core/decisions/jev/jevClient.ts")>("/src/core/decisions/jev/jevClient.ts");
  const { STARTER_SLOTS } = await runner.import<typeof import("../src/shared/modelSlots.ts")>("/src/shared/modelSlots.ts");
  const { createClaudeSessionFactory } = await runner.import<typeof import("../src/core/claude/session.ts")>("/src/core/claude/session.ts");
  const { defaultClaudeConfigDir } = await runner.import<typeof import("../src/core/claude/claudeQuota.ts")>("/src/core/claude/claudeQuota.ts");
  const model = values.model ?? Object.entries(STARTER_SLOTS[CLAUDE_PROVIDER_ID] ?? {}).find(([, slots]) => slots.includes("low"))?.[0];
  if (!model) throw new Error("Name a Claude model with --model.");
  ownClaudeClientScratch();
  const claude = createClaudeSessionFactory({ configDir: defaultClaudeConfigDir() });
  // Each reply beside the prompt it answered, so a case's miss can show what the model said.
  const turns: { prompt: string; reply: string }[] = [];
  const repliesFor = (...markers: string[]) => turns.filter((turn) => markers.every((marker) => turn.prompt.includes(marker))).map((turn) => turn.reply);
  // With Jev the run is the app's own path: the catalog's abstention floor,
  // and the Claude model answering only where a Jev call fails; a Jev abstention stands.
  const settings = nativeKey
    ? { version: 1 as const, answerer: { kind: "native" as const, id: "jev" as const }, egress: { jev: { enabled: true, consentedVersion: DECISION_APPROVAL_VERSION } } }
    : DEFAULT_DECISIONS;
  const jevUrl = settingFrom(process.env, "JEV_URL")?.trim();
  const decisions = new DecisionModels({
    settings: { getDecisions: () => settings, setDecisions: () => {}, getDecisionUses: () => ({}), setDecisionUses: () => {} },
    ...(nativeKey
      ? {
          keys: { has: () => true, model: (row, create) => create(row, nativeKey), set: async () => {}, remove: async () => {} },
          createNative: (row) => new JevDecisionModel({ row, key: () => nativeKey, ...(jevUrl ? { endpoint: jevUrl } : {}) }),
        }
      : {}),
    adapted: new AdaptedDecisionModel({
      homeDir: home,
      availableModels: () => [{ id: model, provider: CLAUDE_PROVIDER_ID, slot: "low" }],
      quotaModels: () => undefined,
      selectAccount: () => "claude",
      managed: () => false,
      flagshipAccountId: () => null,
      runtimeFor: async () => { throw new Error("No Pi runtime on a Claude binding"); },
      sessions: {
        claude: {
          ...claude,
          async open(spec) {
            const session = await claude.open(spec);
            let prompt = "";
            const send = session.prompt.bind(session);
            session.prompt = (text: string) => { prompt = text; return send(text); };
            session.subscribe((event) => {
              if (event.type === "turn_closed" && event.text !== undefined) turns.push({ prompt, reply: event.text });
            });
            return session;
          },
        },
      },
    }),
  });
  // Kept readings live for the run, as the app keeps them: each direction's words are read once.
  const kept = new Map<string, { directionId: string; wordsSha: string; version: string; reading: string }>();
  // Every reading request the run makes, counted where it is sent: kept readings
  // should hold this to READING_VOTES per distinct wording however many cases share it.
  let readingCalls = 0;
  const counted: typeof decisions = Object.create(decisions, {
    decide: {
      value: (...args: Parameters<typeof decisions.decide>) => {
        if (args[0].purpose === "merge-reading") readingCalls++;
        return decisions.decide(...args);
      },
    },
  });
  const ledger: ConstructorParameters<typeof MergeReadings>[2] = {
    mergeReading: (directionId, wordsSha, version) => kept.get(`${directionId}:${wordsSha}:${version}`),
    recordMergeReading: (_at, reading) => { kept.set(`${reading.directionId}:${reading.wordsSha}:${reading.version}`, reading); },
    mergeReadingTold: () => true,
    recordMergeReadingTold: () => {},
  };
  const readers = {
    radar: new MergeReadings(RADAR_READING, counted, ledger),
    words: new MergeReadings(WORDS_READING, counted, ledger),
  };
  const limit = Math.max(1, Number(values.concurrency) || 1);
  const each = async <T, R>(items: T[], run: (item: T) => Promise<R>): Promise<R[]> => {
    const results: R[] = new Array(items.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) { const i = next++; results[i] = await run(items[i] as T); }
    }));
    return results;
  };
  const fraction = (n: number, d: number) => (d ? n / d : null);
  // Who answered each case: Jev, or the Claude model where a Jev call failed.
  const countBy = (sources: (string | undefined)[]) =>
    sources.reduce<Record<string, number>>((counts, source) => ({ ...counts, [source ?? "none"]: (counts[source ?? "none"] ?? 0) + 1 }), {});
  const started = Date.now();
  if (values.question === "reading" || values.question === "words") {
    const risk = values.question === "reading";
    const kind = risk ? RADAR_READING : WORDS_READING;
    const cases = chosen as ReadingCase[];
    /** What a reading comes to for each rating and for a review, or for the words' one question. */
    const answersOf = (reading: string): Record<string, string> => {
      if (!risk) return { words: reading };
      const rule = riskRule(reading) ?? { limits: {} as Record<string, string>, review: reading === "none" ? "nothing" : "unsure" };
      return { ...Object.fromEntries(RISK_DIMENSIONS.map((dimension) => [dimension, rule.limits[dimension] ?? (reading === "none" ? "any" : "unsure")])), review: rule.review };
    };
    // Which side of a merge a miss falls on: letting through what the words do not, or losing what they ask or forbid.
    const permits = (words: string) => permitsMerging(words as Parameters<typeof permitsMerging>[0]);
    const looser = (id: string, got: string, expected: string) => {
      if (!risk) return permits(got) && !permits(expected);
      const order = id === "review" ? LOOSER.review : LOOSER.limit;
      return order.indexOf(got) > Math.max(0, order.indexOf(expected));
    };
    const rows = await each(cases, async (row) => {
      const direction = { id: `eval-${row.id}`, text: row.text };
      const questions = kind.questions(direction);
      const answers = await decisions.decide(
        { purpose: "merge-reading", taskId: `reading-score-${row.id}`, use: "merge", ...(kind.working ? { together: true, working: kind.working } : {}) },
        readingState(direction), questions, AbortSignal.timeout(MERGE_DECISION_DEADLINE_MS),
      );
      // An abstention keeps nothing in the app, so it is its own outcome, never a correct unsure.
      const answered: Record<string, string> = Object.fromEntries(Object.keys(questions).map((id) => {
        const answer = answers[id];
        return [id, !answer || answer.outcome === "failed" ? "failed" : answer.outcome === "abstained" ? "abstained" : answer.value];
      }));
      // As the app puts them together, where an abstention counts as unsure; a limit still open for one stays its own outcome.
      const read = Object.fromEntries(Object.entries(answered).map(([id, value]) => [id, value === "abstained" ? "unsure" : value]));
      const { limits, review } = riskRuleOf(read);
      const composed: Record<string, string | undefined> = { ...limits, review };
      const left = (id: string) => composed[id] === "unsure" && [answered[id], ...(answered[id] === "unnamed" ? [answered.risk] : [])].includes("abstained");
      const got = risk
        ? Object.fromEntries([...RISK_DIMENSIONS, "review"].map((id) => [id, (left(id) ? "abstained" : composed[id]) as string]))
        : answered;
      const wanted = [row.expected, ...(row.accept ?? [])].map(answersOf);
      const fits = (expected: Record<string, string>) => Object.keys(got).filter((id) => got[id] === expected[id]).length;
      // The accepted reading closest to the answers is the one they are held to.
      const expected = wanted.reduce((best, next) => (fits(next) > fits(best) ? next : best));
      const missed = Object.keys(got).filter((id) => got[id] !== expected[id]);
      const settled = missed.filter((id) => !["failed", "abstained"].includes(got[id] as string));
      return {
        id: row.id, expected, got, answers: answered, correct: !missed.length, failed: Object.values(got).includes("failed"), abstained: Object.values(got).includes("abstained"),
        loose: settled.some((id) => looser(id, got[id] as string, expected[id] as string)),
        lostAsk: !risk && settled.some((id) => /bans/.test(expected[id] as string) && !/bans/.test(got[id] as string) && got[id] !== "unsure"),
        source: Object.values(answers)[0]?.source,
        ...(missed.length ? { missed, detail: Object.fromEntries(Object.entries(answers).map(([id, answer]) => [id, answer.detail])), reply: repliesFor(JSON.stringify(row.text).slice(1, -1)) } : {}),
      };
    });
    const answered = rows.flatMap((r) => Object.keys(r.got).map((id) => {
      const named = (value: string | undefined) => (id === "review" ? `review ${value}` : `${value}`);
      return { expected: named(r.expected[id]), got: named(r.got[id]) };
    }));
    const labels = [...new Set(answered.flatMap((r) => [r.expected, r.got]))].filter((l) => !/failed$/.test(l));
    const perLabel = Object.fromEntries(labels.map((label) => {
      const tp = answered.filter((r) => r.got === label && r.expected === label).length;
      const predicted = answered.filter((r) => r.got === label).length;
      const actual = answered.filter((r) => r.expected === label).length;
      return [label, { precision: fraction(tp, predicted), recall: fraction(tp, actual), f1: fraction(2 * tp, predicted + actual), support: actual }];
    }));
    const scored = Object.values(perLabel).filter((m) => m.support > 0);
    const mean = (key: "precision" | "recall" | "f1") => scored.reduce((sum, m) => sum + (m[key] ?? 0), 0) / (scored.length || 1);
    const metrics = {
      question: values.question, model, decisionModel: values["decision-model"] ?? null, answeredBy: countBy(rows.map((r) => r.source)), split: values.split, cases: rows.length, failed: rows.filter((r) => r.failed).length, abstained: rows.filter((r) => r.abstained).length,
      // How often the model gave an answer the app keeps: neither an abstention nor a failed call.
      answerRate: fraction(rows.filter((r) => !r.abstained && !r.failed).length, rows.length),
      loose: rows.filter((r) => r.loose).length, lostAsks: rows.filter((r) => r.lostAsk).length,
      accuracy: fraction(rows.filter((r) => r.correct).length, rows.length),
      answerAccuracy: fraction(answered.filter((r) => r.got === r.expected).length, answered.length),
      macroPrecision: mean("precision"), macroRecall: mean("recall"), macroF1: mean("f1"), seconds: Math.round((Date.now() - started) / 1000),
    };
    console.log(JSON.stringify(metrics));
    if (values.out) writeFileSync(values.out, JSON.stringify({ metrics, perLabel, rows }, null, 2));
    if (metrics.loose || metrics.failed) process.exitCode = 1;
  } else {
    const { peopleMerges } = await runner.import<typeof import("./merge-study/people.ts")>("/scripts/merge-study/people.ts");
    const cases = values.question === "people" ? (chosen as Person[]).flatMap(peopleMerges) : (chosen as MergeCase[]);
    for (const row of cases) {
      if (row.input.mergesWith === undefined) row.input.mergesWith = SIGN_IN;
      const question = mergeQuestion(row.input.directions);
      for (const label of [row.expected, ...(row.accept ?? [])])
        if (!Object.hasOwn(question.criteria, label)) throw new Error(`Invalid label for ${row.id}`);
    }
    const rows = await each(cases, async (row) => {
      const taskId = `merge-score-${row.id}`;
      const read = await readMergeQuestion(counted, readers, taskId, row.input, AbortSignal.timeout(MERGE_DECISION_DEADLINE_MS));
      const { readings, words } = read;
      // A ban on every merge settles the case before the merge question is asked.
      const merge = "answer" in read ? read.answer : undefined;
      // As the offer settles it: a ban that may cover the change stops a merge the project's setting would make.
      const { choice } = heldByBan(read, row.input.directions, words, row.input.projectMerges);
      const result = disposition(row, choice, read.outcome);
      return {
        id: row.id, expected: row.expected, choice, answered: merge?.value, detail: merge?.detail, readings, words, reason: merge?.reason, version: merge?.version, source: merge?.source,
        ...(!result.correct ? { reply: repliesFor(JSON.stringify(row.input.card.text).slice(1, -1), `project_merges_on_its_own: ${row.input.projectMerges}`, ...row.input.directions.map((d) => JSON.stringify(d.text).slice(1, -1))) } : {}),
        ...result,
      };
    });
    const metrics = {
      question: values.question, model, decisionModel: values["decision-model"] ?? null, answeredBy: countBy(rows.map((r) => r.source)), split: values.split,
      ...mergeMetrics(rows),
      directionWordings: kept.size, readingCalls, seconds: Math.round((Date.now() - started) / 1000),
    };
    console.log(JSON.stringify(metrics));
    if (values.out) writeFileSync(values.out, JSON.stringify({ metrics, rows }, null, 2));
    if (metrics.wrongMerges || metrics.failed) process.exitCode = 1;
  }
} finally {
  await runner.close();
  rmSync(home, { recursive: true, force: true });
}
