import { z } from "zod";
import { saidPartSchema } from "./i18n/said";
import { BOARD_RECENT_MS, taskViewSchema } from "./tasks";

/**
 * Your asks (docs/task-board.md, "Your asks"): each followed message of the
 * captain's whose own work holds a task the board lists, with that work's
 * ids and, for merged or landed work, where it stands in a release.
 */

/** How much of a message the read carries: a row draws two lines of it. */
export const ASK_WORDS = 280;

/**
 * The most asks one read carries, newest first: a remote board of 1,350
 * tasks flooded a phone's view once (INF-14840), so the read is bounded.
 */
export const ASKS_LISTED = 200;

/**
 * How long an ask stays once its work is closed and in effect: the board's
 * seven days, counted from the later of the two (the captain's keep answer
 * on the Your asks plan, "Until seven days after its work is closed and in
 * effect").
 */
export const ASK_KEEP_MS = BOARD_RECENT_MS;

/**
 * Where a merged or landed task stands in a release. `build`: the project's
 * history holds the commit the home runs, so `holds` says whether that
 * build holds the merge, `version` is the home's version, and `lacking`
 * names each connected computer whose build does not hold it. `tag`: the
 * earliest tag of the project's that holds the merge, or null when none
 * does yet.
 */
export const releaseFactSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("build"),
    holds: z.boolean(),
    version: z.string(),
    lacking: z.array(z.string()),
  }),
  z.object({ kind: z.literal("tag"), tag: z.string().nullable() }),
]);
export type ReleaseFact = z.infer<typeof releaseFactSchema>;

/**
 * The app setting a merged change waits for (docs/task-board.md, "A setting
 * a change needs"): present only once the change is in the home's build and
 * while that setting holds its default.
 */
export const settingNeedSchema = z.object({
  /** Its action catalog name. */
  setting: z.string(),
  /** Its Settings section and row, for Open setting. */
  section: z.string(),
  item: z.string().optional(),
  /** Its title in Settings, in English, and the fact a reader words in its own language. */
  label: z.string(),
  said: saidPartSchema,
});
export type SettingNeed = z.infer<typeof settingNeedSchema>;

export const taskAskSchema = z.object({
  /** The message's id. */
  id: z.string(),
  /** When it was sent. */
  at: z.number(),
  /** Its words, cut at `ASK_WORDS`. */
  words: z.string(),
  /** Present when `words` was cut. */
  cut: z.literal(true).optional(),
  /** Its own work's task ids: the board's, or `TaskAsks.tasks`' for work the board no longer lists. */
  taskIds: z.array(z.string()),
});
export type TaskAsk = z.infer<typeof taskAskSchema>;

export const taskAsksSchema = z.object({
  /** Moves each time the answer says something new; the same seq is the same answer. */
  seq: z.number(),
  at: z.number(),
  asks: z.array(taskAskSchema),
  /**
   * Rows of kept work the board no longer lists: merged or landed work
   * closed before the board's seven days whose effect came later.
   */
  tasks: z.array(taskViewSchema),
  /** Each merged or landed task's release fact, by id; none while its tags are unread. */
  releases: z.record(z.string(), releaseFactSchema),
  /** The setting each merged task in your app still waits for, by id; absent on an older home. */
  needs: z.record(z.string(), settingNeedSchema).optional(),
});
export type TaskAsks = z.infer<typeof taskAsksSchema>;

/**
 * Whether a merged or landed task's change is in the home's build: a build
 * fact whose build lacks it is not in effect; any other closed task is,
 * from its close. A setting the change needs is the caller's to check.
 */
export function inEffect(fact: ReleaseFact | undefined): boolean {
  return !(fact?.kind === "build" && !fact.holds);
}
