import { NEEDED_SETTING_NAMES, type NeededSettingName } from "@shared/neededSettings";
import type { WorkHours } from "@shared/workHours";
import { describe, expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { SettingsStore } from "../storage/settingsStore";
import { neededSettingState } from "./neededSettingState";

/**
 * Intent: INF-16976's approved plan, part 3: a merged change's line shows
 * "while that setting still holds its default" (docs/task-board.md, "A
 * setting a change needs"), over the store the settings are kept in.
 */
const NIGHTS: WorkHours = {
  zone: "America/Los_Angeles",
  windows: [{ days: [1, 2, 3, 4, 5], from: 22 * 60, to: 6 * 60 }],
};

type Home = { settings: SettingsStore; hours: (WorkHours | undefined)[] };

/** What the captain changes in Settings, and what puts it back. */
const CHANGES: Record<
  NeededSettingName,
  { change: (home: Home) => void; back: (home: Home) => void }
> = {
  "device-hours": {
    change: (home) => home.hours.splice(1, 1, NIGHTS),
    back: (home) => home.hours.splice(1, 1, undefined),
  },
  "projects-folder": {
    change: ({ settings }) => settings.setProjectsFolder("/Volumes/Work/projects"),
    back: ({ settings }) => settings.setProjectsFolder(null),
  },
  "crew-actions": {
    change: ({ settings }) => settings.setCrewApprovalMode("auto"),
    back: ({ settings }) => settings.setCrewApprovalMode("full"),
  },
  "kept-files": {
    change: ({ settings }) => settings.setKeptFilesLength("year"),
    back: ({ settings }) => settings.setKeptFilesLength("week"),
  },
  "personal-resources": {
    change: ({ settings }) => settings.setPersonalResourcesEnabled(true),
    back: ({ settings }) => settings.setPersonalResourcesEnabled(false),
  },
  "cost-limit": {
    change: ({ settings }) => settings.setTaskCostLimit({ none: true }),
    back: ({ settings }) => settings.setTaskCostLimit({ usd: 50 }),
  },
  "summary-point": {
    change: ({ settings }) => settings.setSummaryPoint(300_000),
    back: ({ settings }) => settings.setSummaryPoint("automatic"),
  },
  "decision-model": {
    change: ({ settings }) =>
      settings.setDecisions({
        ...settings.getDecisions(),
        answerer: { kind: "openrouter", model: "openai/gpt-5-mini" },
      }),
    back: ({ settings }) =>
      settings.setDecisions({
        ...settings.getDecisions(),
        answerer: new SettingsStore(freshDatabase()).getDecisions().answerer,
      }),
  },
  "live-voice-style": {
    change: ({ settings }) =>
      settings.setLiveVoiceStyle({
        ...settings.getLiveVoiceStyle(),
        speakers: { "openai/gpt-realtime": "marin" },
      }),
    back: ({ settings }) =>
      settings.setLiveVoiceStyle({ ...settings.getLiveVoiceStyle(), speakers: {} }),
  },
};

describe("a needed setting as the home reads it", () => {
  it.each([...NEEDED_SETTING_NAMES])(
    "reads %s at its default until it is changed, and keeps when it first saw the change",
    (name) => {
      const home: Home = {
        settings: new SettingsStore(freshDatabase()),
        hours: [undefined, undefined],
      };
      let now = 1_000;
      const state = () =>
        neededSettingState(name, {
          settings: home.settings,
          hours: () => home.hours,
          now: () => now,
        });
      expect(state()).toEqual({ atDefault: true });
      CHANGES[name].change(home);
      expect(state()).toEqual({ atDefault: false, since: 1_000 });
      now = 2_000;
      expect(state()).toEqual({ atDefault: false, since: 1_000 });
      CHANGES[name].back(home);
      expect(state()).toEqual({ atDefault: true });
      CHANGES[name].change(home);
      expect(state()).toEqual({ atDefault: false, since: 2_000 });
    },
  );
});
