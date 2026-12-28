import { englishOf } from "@shared/i18n/said";
import { NEEDED_SETTING_NAMES, neededSetting } from "@shared/neededSettings";
import { settingsPlaceOf, settingsPlaceRefusal } from "@shared/settingsPlaces";
import { describe, expect, it } from "vitest";
import { DECISIONS_ITEM } from "./decisionsLanding";
import { LIVE_VOICE_ITEM } from "./liveVoiceLanding";

/**
 * Intent: INF-16976's approved plan, part 3: "Open setting: Settings opens at
 * that setting", under "Needs and the setting's label".
 */
describe("the settings a merged change can need", () => {
  it.each([...NEEDED_SETTING_NAMES])(
    "%s names a place Settings opens at, by the title it shows there",
    (name) => {
      const { section, item, label } = neededSetting(name);
      if (item === DECISIONS_ITEM || item === LIVE_VOICE_ITEM) {
        // Intelligence opens these two of its own headings by their item, not a row's place.
        expect(section).toBe("subscriptions");
        return;
      }
      expect(settingsPlaceRefusal(section, item)).toBeNull();
      if (item) expect(settingsPlaceOf(section, item)?.title()).toBe(englishOf({ m: label }));
    },
  );
});
