import { describe, expect, it } from "vitest";
import { CHANGE_PRESSES, NOT_YET_MOVED, pressOf, unclassedChanges } from "./changePresses";
import { invokeContract, VIEW_INVOKE_CHANNELS } from "./ipc";

/**
 * The approved plan for "almost every action i take has a delay": every change
 * a window can send has a class in one table, and the check names one that has
 * none, so the slow way cannot come back unseen (primitives/predicted-changes.md).
 */
describe("the change table", () => {
  const changing = VIEW_INVOKE_CHANNELS.filter(
    (channel) => invokeContract[channel].effect === "change",
  );

  it("classes every change a window can send, or names it as not yet moved", () => {
    const wrong = unclassedChanges(changing, Object.keys(CHANGE_PRESSES), NOT_YET_MOVED);
    expect(
      wrong,
      "Give each a class in CHANGE_PRESSES (primitives/predicted-changes.md, Classing a change)",
    ).toEqual([]);
  });

  it("names a change with no class, one classed twice, and a line for a change that is gone", () => {
    expect(
      unclassedChanges(
        ["inf:cards:close", "inf:cards:act", "inf:cards:new"],
        ["inf:cards:close", "inf:cards:act", "inf:cards:gone"],
        new Set(["inf:cards:act", "inf:cards:left"]),
      ),
    ).toEqual(["inf:cards:act", "inf:cards:new", "inf:cards:gone", "inf:cards:left"]);
  });

  it("reads each card press off its own request", () => {
    expect(pressOf("inf:cards:act", ["c1", "merge", "chrome"])).toEqual({
      kind: "choose",
      card: "c1",
      action: "merge",
    });
    expect(pressOf("inf:cards:minimize", ["c1", true])).toEqual({ kind: "putAside", card: "c1" });
    expect(pressOf("inf:cards:minimize", ["c1", false])).toEqual({ kind: "bringBack", card: "c1" });
    expect(pressOf("inf:cards:close", ["c1"])).toEqual({ kind: "close", card: "c1", corner: true });
    expect(pressOf("inf:cards:note-done", ["c1"])).toEqual({ kind: "close", card: "c1" });
    expect(pressOf("inf:cards:reply", ["c1", { text: "Yes", images: [] }])).toEqual({
      kind: "reply",
      card: "c1",
      text: "Yes",
    });
    expect(pressOf("inf:converse", ["Hello"])).toBeUndefined();
  });
});
