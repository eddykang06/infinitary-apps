import { createHash } from "node:crypto";
import type { DecisionAnswer, DecisionQuestion } from "@shared/decisions";
import type { EventScreenModels } from "./eventScreen";
import { type MergeDirection, readingState } from "./mergeQuestion";
import { type MergeWords, WORDS_QUESTION_VERSION, wordsQuestion } from "./mergeWords";
import {
  composeRiskReading,
  type RadarReading,
  READING_QUESTION_VERSION,
  READING_WORKING,
  readingQuestions,
  riskRule,
} from "./riskLimits";

/**
 * What is asked of each direction's words alone and kept as one reading: the
 * questions of one call, by their ids in it, and how their answers make the
 * reading. `states` says whether a kept row holds a reading this build can use.
 */
export type ReadingKind<R extends string> = {
  version: string;
  questions(d: Pick<MergeDirection, "id">): Record<string, DecisionQuestion>;
  /** With several questions, what a model that answers them in one call works out first. */
  working?: string;
  compose(answers: Readonly<Record<string, string>>): R | "unsure";
  states(reading: string): reading is R | "unsure";
};
export const RADAR_READING: ReadingKind<RadarReading> = {
  version: READING_QUESTION_VERSION,
  questions: readingQuestions,
  working: READING_WORKING,
  compose: composeRiskReading,
  states: (reading): reading is RadarReading =>
    reading === "none" || reading === "unsure" || !!riskRule(reading),
};
const WORDS_OPTIONS = new Set(Object.keys(wordsQuestion({ id: "" }).criteria));
export const WORDS_READING: ReadingKind<MergeWords> = {
  version: WORDS_QUESTION_VERSION,
  questions: (d) => ({ words: wordsQuestion(d) }),
  compose: ({ words }) => words as MergeWords,
  states: (reading): reading is MergeWords => WORDS_OPTIONS.has(reading),
};

const TOLD_VERSION = `${READING_QUESTION_VERSION}+${WORDS_QUESTION_VERSION}`;

/** A direction's kept reading, by the words it read and the reading question's version. */
export type KeptMergeReading = {
  directionId: string;
  wordsSha: string;
  version: string;
  reading: string;
};

export type MergeReadingLedger = {
  mergeReading(
    directionId: string,
    wordsSha: string,
    version: string,
  ): KeptMergeReading | undefined;
  recordMergeReading(
    at: number,
    kept: KeptMergeReading,
    answeredVersion: string,
    model?: string,
  ): void;
  mergeReadingTold(directionId: string, wordsSha: string, version: string): boolean;
  recordMergeReadingTold(
    at: number,
    told: { directionId: string; wordsSha: string; version: string },
  ): void;
};

/**
 * How many times a direction's words are read before a reading is kept. The
 * reading is kept for as long as the words stand, so one stray answer would
 * stay: development scoring showed the low-tier model giving a sweep
 * direction a different reading in about one run in five.
 */
export const READING_VOTES = 3;

/**
 * What most answers to one question say, when it is more than half of the votes
 * asked. With no majority among every vote answered, the words are unclear,
 * which reads as unsure; with a vote missing, failed or abstained, the
 * missing one could have decided, so nothing is kept and a later read asks
 * again. A kept unsure stops every merge under its direction until the words
 * change.
 */
export function majority<R extends string>(
  readings: readonly (R | "unsure")[],
): R | "unsure" | undefined {
  const needed = Math.floor(READING_VOTES / 2) + 1;
  const counts = new Map<R | "unsure", number>();
  for (const reading of readings) counts.set(reading, (counts.get(reading) ?? 0) + 1);
  for (const [reading, count] of counts) if (count >= needed) return reading;
  return readings.length === READING_VOTES ? "unsure" : undefined;
}

/** What a reading depends on: the direction's own words, and nothing of any change. */
export function wordsSha(direction: Pick<MergeDirection, "text">): string {
  return createHash("sha256").update(direction.text).digest("hex").slice(0, 16);
}

/**
 * Each direction's reading of one kind (`ReadingKind`), asked once for its words and kept
 * (INF-14691: the captain chose "Read each direction once, when its words are
 * added or change, and keep the reading"). A reading reads only its own
 * direction's words, so the same words always need the same answer: a merge
 * offer reads kept readings with no call, and only a direction added or
 * reworded since, or whose earlier ask failed, is asked. Each is read
 * `READING_VOTES` times and the majority kept, question by question. A read
 * that leaves any question open keeps nothing, so the next offer or change asks again.
 * One that votes which mostly abstained leave open is never saved (`abstained`).
 */
export class MergeReadings<R extends string> {
  private readonly asking = new Map<string, Promise<R | "unsure" | undefined>>();
  /**
   * Readings the ledger gave, which never change for the same words: the merge
   * gate reads every direction's on each pass, and a look in the ledger scans
   * every reading ever kept.
   */
  private readonly held = new Map<string, R | "unsure">();
  constructor(
    private readonly kind: ReadingKind<R>,
    private readonly models: EventScreenModels & { switchMark(): number },
    private readonly ledger: MergeReadingLedger,
    private readonly now: () => number = Date.now,
    /**
     * Told once per direction's words when they are kept as unsure, or when
     * most votes abstained: either way merges under that direction ask, and
     * the person would not know why otherwise. An abstention keeps nothing,
     * so it is asked again at each offer; the ledger's told mark keeps that
     * quiet across restarts.
     */
    private readonly onUnreadable?: (direction: MergeDirection) => void,
  ) {}

  /**
   * Readings left open where most votes abstained, with the use switch mark
   * at that time. A read ahead skips them until a switch moves, since it runs
   * at every start and knowledge write and the same model would abstain again
   * at three billed calls each. A reading left unsure as a whole holds for its
   * own offer only, and the next offer asks again. One that other questions
   * still answered holds until the switch moves or the app restarts, its open
   * questions read strictly (`withinRiskRule`), so the merges it lets by go on
   * and another model may read the words in full. It is never saved: an
   * abstention kept for good would hold merges until the words change.
   */
  private readonly abstained = new Map<string, { mark: number; reading: R | "unsure" }>();

  /** The kept reading of each direction that has one. */
  kept(directions: readonly MergeDirection[]): Record<string, R | "unsure"> {
    const readings: Record<string, R | "unsure"> = {};
    for (const d of directions) {
      const sha = wordsSha(d);
      const key = `${d.id}:${sha}`;
      const saved =
        this.held.get(key) ??
        this.option(this.ledger.mergeReading(d.id, sha, this.kind.version)?.reading);
      if (saved) this.held.set(key, saved);
      const reading = saved ?? this.readInPart(key);
      if (reading) readings[d.id] = reading;
    }
    return readings;
  }

  /** A reading some questions of which most votes abstained on, while the model that read it still answers. */
  private readInPart(key: string): R | undefined {
    const read = this.abstained.get(key);
    if (!read || read.reading === "unsure" || read.mark !== this.models.switchMark())
      return undefined;
    return read.reading;
  }

  /** A row another build wrote with a reading this one cannot use is no reading here. */
  private option(value: string | undefined): R | "unsure" | undefined {
    return value !== undefined && this.kind.states(value) ? value : undefined;
  }

  /**
   * Every direction's reading, asking only for those without a kept one;
   * absent where the ask got no answer. Words that read as unsure because most
   * votes abstained do so for this read only, so merges under other
   * directions can stand while that direction's merges ask, and a later read
   * asks again. One ask per words at a time: a merge offer and a read ahead of
   * it share the same call.
   */
  async read(
    directions: readonly MergeDirection[],
    signal: AbortSignal,
    taskId?: string,
  ): Promise<Record<string, R | "unsure">> {
    const readings = this.kept(directions);
    const missing = directions.filter((d) => !readings[d.id]);
    const asked = await Promise.all(missing.map((d) => this.ask(d, signal, taskId)));
    missing.forEach((d, i) => {
      const reading = asked[i];
      if (reading) readings[d.id] = reading;
    });
    return readings;
  }

  /**
   * Read one direction ahead of any offer, skipping words most votes just
   * abstained on. An ask an offer started ends at that offer's deadline, so
   * one this shared that gave nothing is asked again with a deadline of its own.
   */
  async readAhead(d: MergeDirection, deadline: () => AbortSignal): Promise<void> {
    const key = `${d.id}:${wordsSha(d)}`;
    if (this.abstained.get(key)?.mark === this.models.switchMark()) return;
    for (;;) {
      const shared = this.asking.has(key);
      const readings = await this.read([d], deadline());
      if (readings[d.id] || !shared) return;
    }
  }

  private ask(
    d: MergeDirection,
    signal: AbortSignal,
    taskId: string | undefined,
  ): Promise<R | "unsure" | undefined> {
    const sha = wordsSha(d);
    const key = `${d.id}:${sha}`;
    const running = this.asking.get(key);
    if (running) return running;
    const questions = this.kind.questions(d);
    const run = Promise.all(
      Array.from({ length: READING_VOTES }, () =>
        this.models
          .decide(
            {
              purpose: "merge-reading",
              ...(taskId ? { taskId } : {}),
              use: "merge",
              ...(this.kind.working ? { together: true, working: this.kind.working } : {}),
            },
            readingState(d),
            questions,
            signal,
          )
          .catch((): Record<string, DecisionAnswer> => ({})),
      ),
    )
      .then((votes) => {
        const read: Record<string, string> = {};
        let answered: DecisionAnswer | undefined;
        let anyAbstained = false;
        for (const id of Object.keys(questions)) {
          const answers = votes.map((vote) => vote[id]);
          // Only an answer is a vote. An abstention is a model that could not
          // tell, and kept as unsure it would stop every merge under the
          // direction until its words change (INF-15759: Jev's abstentions were
          // kept as unsure for every direction). A reasoning model's own unsure
          // is an answer, since the questions offer it as an option.
          const given = answers.filter(
            (answer): answer is DecisionAnswer => answer?.outcome === "answered",
          );
          const most = majority(given.map((answer) => answer.value));
          if (most) {
            read[id] = most;
            answered ??= given.find((answer) => answer.value === most);
            continue;
          }
          const abstained = answers.filter((answer) => answer?.outcome === "abstained").length;
          if (abstained <= READING_VOTES / 2) return undefined;
          read[id] = "unsure";
          anyAbstained = true;
        }
        const reading = this.kind.compose(read);
        // An abstention the other answers settle leaves nothing open, so the reading is whole.
        if (anyAbstained && reading.includes("unsure")) {
          this.abstained.set(key, { mark: this.models.switchMark(), reading });
          if (reading === "unsure") this.tell(d, sha);
          return reading;
        }
        this.abstained.delete(key);
        this.ledger.recordMergeReading(
          this.now(),
          { directionId: d.id, wordsSha: sha, version: this.kind.version, reading },
          answered?.version ?? this.kind.version,
          answered?.source,
        );
        if (reading === "unsure") this.tell(d, sha);
        return reading;
      })
      .catch(() => undefined)
      .finally(() => this.asking.delete(key));
    this.asking.set(key, run);
    return run;
  }

  /** Told under both questions' versions: one line covers a direction neither question could read. */
  private tell(d: MergeDirection, sha: string): void {
    if (this.ledger.mergeReadingTold(d.id, sha, TOLD_VERSION)) return;
    this.ledger.recordMergeReadingTold(this.now(), {
      directionId: d.id,
      wordsSha: sha,
      version: TOLD_VERSION,
    });
    this.onUnreadable?.(d);
  }
}
