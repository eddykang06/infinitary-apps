import { englishOf } from "@shared/i18n/said";
import type { ModelSlotsView } from "@shared/modelSlots";
import { NEEDED_SETTING_NAMES, neededSetting } from "@shared/neededSettings";
import { beforeAll, expect, test } from "vitest";
import { useShellStore } from "../../src/renderer/src/app/store";
import { settingsPlaceState } from "../../src/renderer/src/plugins/point/settingsPlace";
import { settingsPlaceOf } from "../../src/shared/settingsPlaces";
import { fakeBridge } from "./bridge";
import { shown } from "./devicesTab";
import { freshHome, subscribed } from "./freshHome";
import { openSize, openWindow } from "./window";

const SLOTS: ModelSlotsView = {
  usingDefaults: false,
  byName: [],
  models: [
    { provider: "xai", providerLabel: "Grok", id: "grok-5", label: "Grok 5", slots: ["medium"] },
  ],
};

beforeAll(async () => {
  await openSize();
  const bridge = fakeBridge(subscribed(freshHome()));
  // Decisions is drawn once a subscription brings a model, as it has for anyone with merged work.
  bridge.answer("inf:models:slots", SLOTS);
  await openWindow(bridge);
});

/** The two that Settings draws in a box of their own, not in a listed place's row. */
const OWN_BOX: Record<string, string> = {
  "device-hours": "[data-device-work-hours]",
  "decision-model": '[data-slot-group="decisions"]',
};

/** Whether the box `selector` names draws exactly these words as one line of its own. */
function draws(selector: string, words: string): boolean {
  return [...document.querySelectorAll(`${selector} *`)].some(
    (one) =>
      one.checkVisibility() &&
      [...one.childNodes]
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent)
        .join("")
        .trim() === words,
  );
}

/**
 * Intent: INF-16976's approved plan, part 3: Your asks reads "Needs and the
 * setting's label", and "Open setting: Settings opens at that setting"
 * (docs/task-board.md, "A setting a change needs"). A phone has no button,
 * so the words must be ones the person finds in Settings.
 */
test.each([...NEEDED_SETTING_NAMES])(
  "%s opens Settings where the words naming it are drawn",
  async (name) => {
    const { section, item, label } = neededSetting(name);
    useShellStore.setState(settingsPlaceState(item ? { section, item } : { section }));
    await shown(`[data-settings-section="${section}"]`);
    const place = settingsPlaceOf(section, item);
    const box = place
      ? `[data-setting="${place.item}"][data-setting-landed]`
      : (OWN_BOX[name] ?? "[data-no-box]");
    await expect.poll(() => draws(box, englishOf({ m: label }))).toBe(true);
  },
);
