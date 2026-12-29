import { describe, expect, it } from "vitest";
import { AccountHolds, type AccountHoldsHost } from "./idleAccountHolds";

// Reported: a Claude account hold that waits to scope a refused model read to
// every task on the account as if that task's model alone needed usage credits.
describe("AccountHolds.heldBy", () => {
  it("names no model for an account hold that still waits to scope one", () => {
    const resetsAt = 1_800_000_000_000;
    const host = {
      serveability: {
        cutOff: () => ({ class: "no_headroom", since: 1, resetsAt, model: "claude-fable-5-2" }),
      },
    } as unknown as AccountHoldsHost;
    const held = new AccountHolds(host).heldBy({ id: "task-1", accountId: "acct_claude" });
    expect(held).toEqual({
      account: "acct_claude",
      cutOff: { class: "no_headroom", since: 1, resetsAt },
    });
  });
});
