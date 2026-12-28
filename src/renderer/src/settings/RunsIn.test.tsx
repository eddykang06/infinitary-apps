import { AUTOMATIC_COMPUTER } from "@shared/placement";
import type { RepoView } from "@shared/repos";
import type { DeviceSignIns } from "@shared/signIns";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { markedComputer, RunsInControl } from "./RunsIn";

/**
 * Runs in marks each container app not installed or not running on the
 * project's chosen computer, and none for Automatic or a computer out of
 * reach (the captain's answer to INF-19653's review question, INF-18976).
 */
const project = (runsOn: string | null) =>
  ({ id: "r", name: "website", kind: "project", runsIn: null, runsOn }) as unknown as RepoView;
const mini: DeviceSignIns = {
  deviceId: "mini",
  name: "Mac mini",
  onThisMac: false,
  reach: "in-reach",
  signIns: null,
};

describe("Runs in's options", () => {
  const labels = (apps: Parameters<typeof RunsInControl>[0]["apps"], cloud = false) =>
    [
      ...renderToStaticMarkup(
        <RunsInControl repo={project(null)} apps={apps} cloud={cloud} onChoose={() => {}} />,
      ).matchAll(/<option[^>]*>([^<]*)</g),
    ].map((match) => match[1]);

  it("mark an app that cannot hold a task there, and leave a ready one alone", () => {
    expect(
      labels([
        { runtime: "docker", state: "stopped" },
        { runtime: "podman", state: "missing" },
        { runtime: "container", state: "ready" },
      ]),
    ).toEqual([
      "Working copy",
      "Docker · not running",
      "Podman · not installed",
      "Apple container",
    ]);
  });

  it("carry no mark while the computer has not said", () => {
    expect(labels(null)).toEqual(["Working copy", "Docker", "Podman", "Apple container"]);
  });

  // INF-18770's approved plan, piece 6: E2B, boat.dev and Agent37.
  it("name the cloud providers where the first mate's computer offers them", () => {
    expect(labels(null, true)).toEqual([
      "Working copy",
      "Docker",
      "Podman",
      "Apple container",
      "E2B",
      "boat.dev",
      "Agent37",
    ]);
  });
});

describe("the computer Runs in marks", () => {
  it("is the first mate's or the one named, and none for Automatic, out of reach or removed", () => {
    expect(markedComputer(project(null), null)).toBeNull();
    expect(markedComputer(project("mini"), [mini])).toBe("mini");
    expect(markedComputer(project(AUTOMATIC_COMPUTER), [mini])).toBeUndefined();
    expect(markedComputer(project("mini"), [{ ...mini, reach: "out-of-reach" }])).toBeUndefined();
    expect(markedComputer(project("mini"), [])).toBeUndefined();
  });
});
