import { englishOf } from "@shared/i18n/said";
import { NEEDED_SETTING_NAMES, neededSetting } from "@shared/neededSettings";
import type { RepoView } from "@shared/repos";
import { beforeAll, expect, test } from "vitest";
import { useShellStore } from "../../src/renderer/src/app/store";
import { settingsPlaceState } from "../../src/renderer/src/plugins/point/settingsPlace";
import { settingsPlaceOf } from "../../src/shared/settingsPlaces";
import { fakeBridge } from "./bridge";
import { shown } from "./devicesTab";
import { seededHome } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * Intent: INF-16976's approved plan, part 3: Your asks reads "Needs and the
 * setting's label", and "Open setting: Settings opens at that setting"
 * (docs/task-board.md, "A setting a change needs"). A phone has no button,
 * so the words must be ones the person finds in Settings.
 */
let repos: RepoView[];

beforeAll(async () => {
  const home = await seededHome({ project: { name: "wallet", key: "WAL" }, added: "wallet-api" });
  repos = home["inf:repos:list"] as RepoView[];
  await openSize();
  await openWindow(fakeBridge(home));
});

/** Whether `within` draws exactly these words as one line of its own. */
function draws(within: Element, words: string): boolean {
  return [...within.querySelectorAll("*")].some(
    (one) =>
      one.checkVisibility() &&
      [...one.childNodes]
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent)
        .join("")
        .trim() === words,
  );
}

function open(name: (typeof NEEDED_SETTING_NAMES)[number]): string {
  const { section, item, label } = neededSetting(name);
  useShellStore.setState(settingsPlaceState(item ? { section, item } : { section }));
  return englishOf({ m: label });
}

test.each([...NEEDED_SETTING_NAMES])(
  "%s opens Settings where the words naming it are drawn",
  async (name) => {
    const { section, item } = neededSetting(name);
    const words = open(name);
    const tab = await shown(`[data-settings-section="${section}"]`);
    const place = settingsPlaceOf(section, item);
    const at = place ? await shown(`[data-setting="${place.item}"][data-setting-landed]`) : tab;
    await expect.poll(() => draws(at, words)).toBe(true);
  },
);

test("the new projects' folder is landed on from an open project's page", async () => {
  useShellStore.setState(settingsPlaceState({ section: "projects", item: repos[0]?.id ?? "" }));
  await shown("[data-project-back]");
  open("projects-folder");
  await shown('[data-setting="projects-folder"][data-setting-landed]');
  expect(document.querySelector("[data-project-back]")).toBeNull();
});
