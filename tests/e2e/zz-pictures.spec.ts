import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { writeStarterSession } from "../../src/core/update/devStarter";
import * as m from "../../src/panels/now/messages.generated";
import { settingsCrewActions } from "../../src/shared/i18n/messages.generated";
import { mergedStory } from "../helpers/mergedStory";
import { scratchDir } from "../helpers/scratchDirs";
import { seedDelivery } from "../helpers/taskDelivery";
import { launchApp } from "./launch";
import { seedHostedOrigins, seedProject } from "./projectSeed";
import { recordCard } from "./rails";
import { settingRow, settingsSection } from "./settings";
import { SHOWN_ENTRY } from "./stack";
import {
  askFoldLine,
  askNeedLine,
  askTaskLine,
  boardEntry,
  boardView,
  boardViewCount,
  boardViewTab,
  focusedAskLine,
  pressInBoard,
} from "./taskBoard";
import { pressKey, runFromSearch, typeInto } from "./windowKeys";

/**
 * The task board's Your asks, driven by keys (INF-16976's approved plan,
 * part 1: "command board-asks, Show your asks, no default key; lines are one
 * Tab stop", "closed tasks fold into one 'N done' line that Enter opens,
 * except a merged task not yet in effect", "Find also matches its words";
 * part 3: "the task's line in Your asks reads Needs and the setting's label,
 * with Open setting"; docs/task-board.md, "Your asks"). The app runs a starter session naming a
 * commit of the seeded project, so the project's history holds the build
 * the app runs and its release lines read from it.
 */

/** The newest message's words, as the seed sends them. */
const ANYWHERE_WORDS =
  "Audit every feature that only works on the first mate's computer, and make all of them work from any computer's window.";

/**
 * A project whose history holds the commit the app runs, three of your
 * messages and the work each started: one with work done, merged and in
 * your app, and merged but not in it yet, and one with a merge in your app
 * that needs Crew actions changed.
 */
function seed(userDataDir: string): { starter: string } {
  const dir = join(userDataDir, "fm");
  mkdirSync(dir, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], { stdio: "pipe" })
      .toString()
      .trim();
  execFileSync("git", ["init", "--initial-branch=main", dir], { stdio: "pipe" });
  git("config", "user.name", "Test");
  git("config", "user.email", "test@localhost");
  git("commit", "--allow-empty", "-m", "init");
  git("commit", "--allow-empty", "-m", "feat: secrets setup from approving computers");
  const running = git("rev-parse", "HEAD");
  git("commit", "--allow-empty", "-m", "feat: lasting secrets yeses");
  const later = git("rev-parse", "HEAD");

  const db = openDatabase(userDataDir);
  const now = Date.now();
  seedProject(db, {
    id: "repo-fm",
    path: dir,
    name: "firstmate",
    setupKind: "clone",
    origin: "https://github.com/o/fm.git",
    runsOn: null,
    delivery: "direct-pr",
    addedAt: now,
    key: "FM",
  });
  seedHostedOrigins(db, userDataDir);
  let clock = now - 3 * 24 * 60 * 60_000;
  const tasks = new TaskService({ db, strict: true, now: () => clock });
  const task = (fields: Parameters<typeof seedTask>[1]) => {
    clock += 60_000;
    seedTask(tasks, { repoId: "repo-fm", ...fields });
  };
  const worktree = (id: string) => {
    const path = join(userDataDir, "worktrees", id);
    mkdirSync(path, { recursive: true });
    return path;
  };
  const ask = (id: string, text: string, taskIds: string[]) => {
    tasks.capture.openAsk({ id, text, at: clock });
    for (const taskId of taskIds) tasks.capture.attachAsk(id, taskId, "tool:spawn_crewmate", true);
    tasks.capture.closeAsk(id, "closed");
  };
  // FM-1 to FM-3.
  task({
    id: "plan-hours",
    title: "Plan per-computer work hours",
    status: "queued",
    startPolicy: "on-request",
  });
  task({
    id: "hours",
    title: "Each computer's hours for Automatic work",
    status: "completed",
    worktreeDir: worktree("hours"),
  });
  task({
    id: "clock",
    title: "Decision models stop reading the clock",
    status: "queued",
    blockedBy: ["hours"],
  });
  ask(
    "ask-hours",
    "I should be able to tell you which hours I want each computer to take work, and then you set them in my settings for me.",
    ["plan-hours", "hours", "clock"],
  );
  tasks.close("plan-hours", { status: "done", reason: "finished", actor: "host" });
  clock += 20 * 60 * 60_000;
  // FM-4 and FM-5.
  task({
    id: "plan-computers",
    title: "Plan a compact Computers panel",
    status: "queued",
    startPolicy: "on-request",
  });
  task({
    id: "computers",
    title: "Compact Computers rows with disk and details",
    status: "queued",
    startPolicy: "on-request",
  });
  ask(
    "ask-computers",
    "I want a redesign of the Computers panel. I want disk space to show there too so I can keep an eye on it.",
    ["plan-computers", "computers"],
  );
  tasks.close("plan-computers", { status: "done", reason: "finished", actor: "host" });
  clock += 20 * 60 * 60_000;
  // FM-6 to FM-8.
  task({
    id: "setup",
    title: "Secrets setup from approving computers",
    status: "queued",
    startPolicy: "on-request",
  });
  task({
    id: "lasting",
    title: "Lasting Secrets yeses from an approving computer",
    status: "queued",
    startPolicy: "on-request",
  });
  task({
    id: "dictation",
    title: "Dictation in every window",
    status: "completed",
    worktreeDir: worktree("dictation"),
  });
  ask("ask-anywhere", ANYWHERE_WORDS, ["setup", "lasting", "dictation"]);
  for (const [id, sha] of [
    ["setup", running],
    ["lasting", later],
  ] as const) {
    seedDelivery(tasks, id, { mergedSha: sha });
    tasks.close(id, { status: "done", reason: "merged", actor: "host" });
  }
  // FM-9.
  task({
    id: "rule",
    title: "Say on each row what its crew may do alone",
    status: "queued",
    startPolicy: "on-request",
  });
  tasks.capture.attachAsk("ask-computers", "rule", "tool:spawn_crewmate", true);
  seedDelivery(tasks, "rule", {
    mergedSha: running,
    presentation: mergedStory("rule", running, "kept-files"),
  });
  tasks.close("rule", { status: "done", reason: "merged", actor: "host" });
  clock = now;
  db.close();

  // The app's own build, as a source starter names it.
  const starter = scratchDir("infinitary-task-board-asks-starter-");
  writeStarterSession(starter, { root: dir, commit: running, edited: false, lockDigest: "" });
  return { starter };
}


import { regionShot, themed } from "./pictures";
import { resizeWindow } from "./layout";
test("pictures", async () => {
  test.setTimeout(240_000);
  const userDataDir = scratchDir("infinitary-task-board-asks-");
  const { starter } = seed(userDataDir);
  const { app, page, close } = await launchApp({ userDataDir, withMockProvider: true, env: { INFINITARY_DEV_STARTER: starter } });
  const out = test.info().outputDir;
  mkdirSync(out, { recursive: true });
  try {
    await runFromSearch(app, page, "panel:now/board-asks");
    await expect(boardEntry(page)).toBeVisible();
    const ask = boardEntry(page).locator('[data-board-ask="ask-computers"]');
    await expect(ask.locator("[data-board-ask-line]").first()).toBeVisible();
    await resizeWindow(app, page, { width: 960, height: 800 });
    const width = () => ask.locator(".fm-board-rows").evaluate((el) => el.clientWidth);
    let zoom = 1;
    while ((await width()) >= 560 && zoom < 1.6) {
      zoom += 0.1;
      const shown = await app.browserWindow(page);
      await shown.evaluate((one, z) => one.webContents.setZoomFactor(z), zoom);
      await page.waitForTimeout(500);
    }
    expect(await width()).toBeLessThan(560);
    await page.waitForTimeout(3000);
    console.log("NARROW", await width(), "zoom", zoom, await ask.innerText());
    for (const theme of ["dark", "light"] as const) {
      await themed(app, page, theme);
      await regionShot(ask, join(out, "ask-narrow-" + theme + "-after.png"));
      await regionShot(boardEntry(page), join(out, "board-narrow-" + theme + "-after.png"));
    }
  } finally {
    await close();
  }
  throw new Error("Pictures taken; failing keeps them.");
});
