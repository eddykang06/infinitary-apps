import { expect, type Page, test } from "@playwright/test";
import { CardChoiceUnavailableError } from "../../src/core/orchestrator/cardActions";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { distantLink } from "../helpers/slowLink";
import { joinAsView } from "./joinView";
import { type LaunchedApp, launchApp } from "./launch";
import { measured, PERF_TAG } from "./perf";
import {
  cardLeave,
  cardReply,
  cardThread,
  noteDone,
  SHOWN_ENTRY,
  showCard,
  shownCard,
} from "./stack";
import { pressKey, pressWindowKey } from "./windowKeys";

/**
 * Card presses show at once (primitives/predicted-changes.md). The captain's
 * ask: "when i use my macbook to control my first mate on mac mini and i'm on
 * a slow network, almost every action i take has a delay. like clicking to put
 * aside a card, or click got it to dismiss a card, or click merge."
 *
 * Two apps on this Mac, each with its own data, as two of the captain's Macs;
 * the second controls the first mate on the first through a link this journey
 * holds, cuts and shuts. A press is made while the link carries nothing, so
 * what the window then shows can only be its own drawing.
 *
 * Promised result: a pressed card is gone, a reply is in its thread, with
 * nothing yet at the first mate's computer; once the link moves both windows
 * agree and each press was made once; a press refused or never made brings its
 * card back with the words. Data: first mate cards and a closed task's card.
 * Completion signal: the stage's shown card and the first mate's own card
 * list. Platform prerequisites: none beyond a desktop. Shared resources: none.
 */

const HOME = { INFINITARY_DEVICE_NAME: "Mac mini" };
const VIEW = { INFINITARY_DEVICE_NAME: "MacBook Pro" };
const DECISION = "Choose the survey's first harbour";
const NOTE = "The tide tables are in";
const MERGE = "Merge the harbour charts";
const CLOSED = "Close the winter survey";
const GO = "Use this harbour";
const PRESSED = "Merge it";
const ENDED = "Close the survey";
const ASKED = "Is the north basin free?";
const WORDS = "Start with the north basin";

type Seed = { id: string; title: string; button?: string; taskId?: string };

const CARDS: Seed[] = [
  { id: "decision", title: DECISION, button: GO },
  { id: "merge", title: MERGE, button: PRESSED },
  { id: "note", title: NOTE },
];

function seed(dir: string, cards: readonly Seed[]): void {
  const db = openDatabase(dir);
  try {
    const tasks = new TaskService({ db, strict: true });
    const store = new CardStore(db);
    cards.forEach((card, index) => {
      if (card.taskId) {
        seedTask(tasks, { id: card.taskId, title: "Winter survey", status: "completed" });
        tasks.close(card.taskId, { status: "done", reason: "finished", actor: "host" });
      }
      store.upsert({
        id: card.id,
        author: "firstmate",
        meta: "firstmate",
        title: card.title,
        ...(card.taskId ? { taskId: card.taskId } : {}),
        priority: 20,
        status: "ready",
        createdAt: Date.now() + index,
        body: "<p>The survey boat leaves on the morning tide.</p>",
        actions: card.button ? [{ id: "go", label: card.button, default: true }] : [],
      });
    });
  } finally {
    db.close();
  }
}

/** The first mate's own cards, asked on its computer: `aside`, `open`, or absent. */
const atHome = (home: LaunchedApp): Promise<Record<string, "open" | "aside">> =>
  home.page.evaluate(async () =>
    Object.fromEntries(
      (await window.infinitary.cards.list()).map((card) => [
        card.id,
        card.minimized ? ("aside" as const) : ("open" as const),
      ]),
    ),
  );

const inReach = (page: Page) =>
  expect(page.locator("[data-remote-control]")).toHaveAttribute("data-freshness", "live", {
    timeout: 30_000,
  });

const button = (page: Page, title: string, name: string) =>
  shownCard(page, title).getByRole("button", { name, exact: true });

async function twoComputers(
  cards: readonly Seed[],
  link: { roundTripMs: number; loss?: number } = { roundTripMs: 0 },
) {
  const userDataDir = scratchDir("infinitary-card-presses-");
  seed(userDataDir, cards);
  const home = await launchApp({ userDataDir, withMockProvider: true, env: HOME });
  let between: Awaited<ReturnType<typeof distantLink>> | undefined;
  try {
    const view = await joinAsView(home, VIEW, async (at) => {
      between = await distantLink(at, link);
      return between.at;
    });
    const through = between as unknown as Awaited<ReturnType<typeof distantLink>>;
    return {
      home,
      view,
      page: view.page,
      link: through,
      close: async () => {
        through.release();
        await view.close();
        await through.close();
        await home.close();
      },
    };
  } catch (error) {
    await between?.close();
    await home.close();
    throw error;
  }
}

test("a card press is drawn before the link carries it, and is made once", async () => {
  test.setTimeout(180_000);
  const { home, view, page, link, close } = await twoComputers(CARDS);
  try {
    await test.step("the minus, a button and Got it each take their card away with nothing sent yet", async () => {
      await showCard(page, DECISION);
      link.hold("to the home");
      await cardLeave(page).click();
      await expect(shownCard(page, DECISION)).toHaveCount(0);
      await showCard(page, MERGE);
      await pressKey(button(page, MERGE, PRESSED), "Enter");
      await expect(shownCard(page, MERGE)).toHaveCount(0);
      await expect(shownCard(page, NOTE)).toBeVisible();
      await noteDone(page).click();
      await expect(page.locator(SHOWN_ENTRY)).toHaveCount(0);
      expect(await atHome(home)).toEqual({ decision: "open", merge: "open", note: "open" });
    });

    await test.step("once the link moves, the first mate has each press and the window stays as drawn", async () => {
      link.release();
      await expect.poll(() => atHome(home)).toEqual({ decision: "aside" });
      await expect
        .poll(() => page.evaluate(async () => (await window.infinitary.cards.list()).length))
        .toBe(1);
      await expect(page.locator(SHOWN_ENTRY)).toHaveCount(0);
    });

    await test.step("one key brings every card back, and the same key puts every card aside", async () => {
      link.hold("to the home");
      await pressWindowKey(view.app, "m", ["meta", "alt", "shift"]);
      await expect(shownCard(page, DECISION)).toBeVisible();
      expect(await atHome(home)).toEqual({ decision: "aside" });
      await pressWindowKey(view.app, "m", ["meta", "alt", "shift"]);
      await expect(page.locator(SHOWN_ENTRY)).toHaveCount(0);
      await pressWindowKey(view.app, "m", ["meta", "alt", "shift"]);
      await expect(shownCard(page, DECISION)).toBeVisible();
      link.release();
      await expect.poll(() => atHome(home)).toEqual({ decision: "open" });
      await expect(shownCard(page, DECISION)).toBeVisible();
    });

    await test.step("a reply joins its thread marked Sending until the first mate has it", async () => {
      const reply = cardReply(page);
      // The first reply opens the thread; what it reads is the window's to draw from then on.
      await reply.field.fill(ASKED);
      await reply.send.click();
      const thread = cardThread(page, "decision");
      await expect(thread).toContainText(ASKED);
      await expect(thread.locator("[data-thread-sending]")).toHaveCount(0);
      link.hold("to the home");
      await cardReply(page).field.fill(WORDS);
      await cardReply(page).send.click();
      await expect(thread).toContainText(WORDS);
      await expect(thread.locator("[data-thread-sending]")).toHaveText(m.cardThreadSending());
      await expect(cardReply(page).field).toHaveValue("");
      link.release();
      await expect(thread.locator("[data-thread-sending]")).toHaveCount(0);
      await expect(thread.getByText(WORDS, { exact: true })).toHaveCount(1);
    });
  } finally {
    await close();
  }
});

test("a press that was not made brings its card back with the words, and none is made twice", async () => {
  test.setTimeout(180_000);
  const { home, page, link, close } = await twoComputers([
    ...CARDS,
    { id: "closed", title: CLOSED, button: ENDED, taskId: "winter-survey" },
  ]);
  try {
    await test.step("a refusal returns the card, saying the first mate's words", async () => {
      await showCard(page, CLOSED);
      link.hold("to the home");
      await button(page, CLOSED, ENDED).click();
      await expect(shownCard(page, CLOSED)).toHaveCount(0);
      link.release();
      await expect(shownCard(page, CLOSED)).toBeVisible();
      await expect(shownCard(page, CLOSED)).toContainText(
        new CardChoiceUnavailableError("task-closed").message,
      );
    });

    await test.step("a press whose answer was lost stays drawn, and the first mate has it once", async () => {
      await showCard(page, DECISION);
      link.hold("from the home");
      await cardLeave(page).click();
      await expect.poll(async () => (await atHome(home)).decision).toBe("aside");
      link.cut();
      link.release();
      await expect(shownCard(page, DECISION)).toHaveCount(0);
      await inReach(page);
      await expect(shownCard(page, DECISION)).toHaveCount(0);
      await expect(page.getByText(m.cardPressUnconfirmed(), { exact: true })).toHaveCount(0);
      expect((await atHome(home)).decision).toBe("aside");
    });

    await test.step("a press the drop took before it arrived brings the card back, and is not sent later", async () => {
      await showCard(page, MERGE);
      link.hold("to the home");
      await button(page, MERGE, PRESSED).click();
      await expect(shownCard(page, MERGE)).toHaveCount(0);
      link.cut();
      link.release();
      await expect(shownCard(page, MERGE)).toBeVisible({ timeout: 30_000 });
      await expect(shownCard(page, MERGE)).toContainText(m.cardPressUnconfirmed());
      expect((await atHome(home)).merge).toBe("open");
    });

    await test.step("out of reach, a press is refused where it is made and nothing lands afterwards", async () => {
      await showCard(page, NOTE);
      link.shut();
      await expect(page.locator("[data-remote-control]")).toHaveAttribute(
        "data-freshness",
        "out-of-reach",
      );
      await cardLeave(page).click();
      await expect(shownCard(page, NOTE)).toBeVisible();
      await expect(shownCard(page, NOTE)).toContainText(HOME.INFINITARY_DEVICE_NAME);
      link.reopen();
      await inReach(page);
      await expect(shownCard(page, NOTE)).toBeVisible();
      expect((await atHome(home)).note).toBe("open");
    });
  } finally {
    await close();
  }
});

/**
 * INF-10343 read 1,335 ms from a press to its card leaving on a link of 190 ms
 * and 2% loss; the approved plan asks for 100 ms, by mouse and by keyboard.
 */
const PRESS_BUDGET_MS = 100;

/** Ms from the page hearing the press to the frame that no longer shows the card. */
async function leavesAfter(page: Page, title: string, press: () => Promise<void>): Promise<number> {
  const left = await page.evaluateHandle(
    ({ shown, title }) => {
      const drawn = () =>
        document.querySelector(`${shown} section[aria-label=${JSON.stringify(title)}]`) !== null;
      if (!drawn()) throw new Error(`${title} is not the shown card`);
      return {
        after: new Promise<number>((resolve) => {
          const heard = (event: Event) => {
            for (const kind of ["click", "keydown"]) removeEventListener(kind, heard, true);
            const look = () =>
              drawn() ? requestAnimationFrame(look) : resolve(performance.now() - event.timeStamp);
            requestAnimationFrame(look);
          };
          for (const kind of ["click", "keydown"]) addEventListener(kind, heard, true);
        }),
      };
    },
    { shown: SHOWN_ENTRY, title },
  );
  await press();
  return left.evaluate(({ after }) => after);
}

test("a pressed card leaves within a tenth of a second on a distant link", {
  tag: PERF_TAG,
}, async () => {
  test.setTimeout(180_000);
  const { home, page, close } = await twoComputers(
    Array.from({ length: 8 }, (_, index) => ({
      id: `leg-${index}`,
      title: `Leg ${index + 1} of the survey`,
      ...(index < 4 ? { button: GO } : {}),
    })),
    { roundTripMs: 190, loss: 0.02 },
  );
  try {
    const own = home.page;
    const times: number[] = [];
    for (const [title, press, on = page] of [
      ["Leg 1 of the survey", () => cardLeave(page).click()],
      ["Leg 2 of the survey", () => pressKey(cardLeave(page), "Enter")],
      ["Leg 3 of the survey", () => button(page, "Leg 3 of the survey", GO).click()],
      ["Leg 4 of the survey", () => pressKey(button(page, "Leg 4 of the survey", GO), "Enter")],
      ["Leg 5 of the survey", () => noteDone(page).click()],
      ["Leg 6 of the survey", () => pressKey(noteDone(page), "Enter")],
      // The first mate's own window takes the same path.
      ["Leg 7 of the survey", () => cardLeave(own).click(), own],
      ["Leg 8 of the survey", () => pressKey(noteDone(own), "Enter"), own],
    ] as [string, () => Promise<void>, Page?][]) {
      await showCard(on, title);
      const ms = await leavesAfter(on, title, press);
      times.push(ms);
      test.info().annotations.push({ type: title, description: `${ms.toFixed(1)} ms` });
    }
    measured("card press to card gone at 190 ms and 2% loss", times, PRESS_BUDGET_MS);
  } finally {
    await close();
  }
});
