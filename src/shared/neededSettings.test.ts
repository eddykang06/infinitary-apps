import { describe, expect, it } from "vitest";
import { englishOf } from "./i18n/said";
import { NEEDED_SETTING_NAMES, neededSetting } from "./neededSettings";
import { settingsPlaceOf, settingsPlaceRefusal } from "./settingsPlaces";

/**
 * Intent: INF-16976's approved plan, part 3: "Open setting: Settings opens at
 * that setting", under "Needs and the setting's label".
 */
describe("the settings a merged change can need", () => {
  it.each([...NEEDED_SETTING_NAMES])(
    "%s names a place Settings opens at, by the title it shows there",
    (name) => {
      const { section, item, label } = neededSetting(name);
      expect(settingsPlaceRefusal(section, item)).toBeNull();
      if (item) expect(settingsPlaceOf(section, item)?.title()).toBe(englishOf({ m: label }));
    },
  );
});
