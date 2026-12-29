import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { type KeyedService, keyedService } from "../helpers/keyedServices";
import { pathWithStoppedPodman } from "../helpers/podmanStandIn";
import type { LaunchedApp } from "./launch";
import { openProject, projectLine } from "./projects";
import { launchSecrets } from "./secretsHarness";
import { focusOn, pressKey, pressWindowKey, typeInto } from "./windowKeys";

/**
 * A cloud provider as a project's Runs in (docs/worker-environments.md,
 * "Cloud sandboxes"; design skill `components/devices/RunsIn`), by keyboard.
 * INF-18980's goal: "The app asks once per project before that project's code
 * first leaves the computer", "Each project has a spending limit and a lease
 * the person sets", and "Each provider's key is kept in Secrets". E2B is a
 * local server that takes one key; a crewmate's work in a machine is the
 * container journeys' (`tests/containers/cloud-task.spec.ts`).
 */

const KEY = "e2b_invented-key-for-the-journey";
const E2B = { provider: "E2B" };

let stand: KeyedService;
let launched: LaunchedApp;

test.beforeEach(async () => {
  stand = await keyedService("e2b", KEY);
  launched = await launchSecrets({
    env: { INFINITARY_CLOUD_SANDBOX_URL: stand.url, PATH: pathWithStoppedPodman() },
  });
});
test.afterEach(async () => {
  await launched.close();
  await stand.close();
});

/** Every file under a folder whose bytes hold `text`. */
function filesHolding(folder: string, text: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: "utf8" })
    .map((name) => join(folder, name))
    .filter((path) => statSync(path, { throwIfNoEntry: false })?.isFile())
    .filter((path) => readFileSync(path).includes(text));
}

test("a project goes to a cloud provider after one yes with its key and limits, and each can change later", async () => {
  const { app, page, userDataDir } = launched;
  const { repo } = await page.evaluate(() =>
    window.infinitary.repos.setup({ kind: "init", name: "website" }),
  );
  const saved = () =>
    page.evaluate(async (id) => {
      const repos = await window.infinitary.repos.list();
      const { allowed, limitUsd, leaseMinutes } =
        await window.infinitary.settings.getCloudProject(id);
      const runsIn = repos.find((one) => one.id === id)?.runsIn ?? null;
      return { runsIn, allowed, limitUsd, leaseMinutes };
    }, repo.id);
  const before = await saved();

  await pressWindowKey(app, ",", ["meta"]);
  await page.getByRole("tab", { name: "Projects", exact: true }).click();
  const settings = await openProject(page, repo.id);
  const runsIn = settings.getByRole("combobox", { name: m.settingsProjectsRunsIn() });
  const form = settings.locator('[data-cloud-allow="e2b"]');
  const key = form.getByLabel(m.settingsCloudKeyField(E2B));
  const pick = async () => {
    // A menu takes letters that follow the last ones within a second as more of the same name, until it loses focus.
    await runsIn.blur();
    await focusOn(runsIn);
    await runsIn.pressSequentially("E2B");
    await expect(form).toBeVisible();
  };

  await test.step("choosing it asks first, and Escape leaves the project as it was", async () => {
    await pick();
    await expect(form).toContainText(m.settingsCloudAllowWords(E2B));
    // Found in the first pictures: a menu that chooses with each key gave the rest of the name to the key's field.
    await expect(runsIn).toBeFocused();
    await expect(key).toHaveValue("");
    await page.keyboard.press("Tab");
    await expect(key).toBeFocused();
    await pressKey(key, "Escape");
    await expect(form).toHaveCount(0);
    await expect(runsIn).toBeFocused();
    await pick();
    await page.keyboard.press("Escape");
    await expect(form).toHaveCount(0);
    await expect(settings).toBeVisible();
    await expect(runsIn).toHaveValue("");
    expect(await saved()).toEqual(before);
  });

  await test.step("a key the provider refuses says so, and saves nothing", async () => {
    await pick();
    await focusOn(key);
    await typeInto(key, "e2b_not-the-key");
    await pressKey(key, "Enter");
    await expect(form).toContainText(m.settingsCloudKeyRefused(E2B));
    expect(await saved()).toEqual(before);
  });

  await test.step("a key it takes, with the limit typed, makes the choice", async () => {
    await key.fill("");
    await typeInto(key, KEY);
    const limit = form.getByLabel(m.settingsCloudLimitAmount());
    await limit.fill("0");
    await pressKey(limit, "Enter");
    await expect(form).toContainText(m.settingsBudgetAmountWrong());
    await expect(limit).toBeFocused();
    expect(await saved()).toEqual(before);
    await limit.fill("4.5");
    await pressKey(limit, "Enter");
    await expect(form).toHaveCount(0);
    await expect(runsIn).toHaveValue("e2b");
    await expect.poll(saved).toEqual({
      runsIn: "e2b",
      allowed: ["e2b"],
      limitUsd: 4.5,
      leaseMinutes: before.leaseMinutes,
    });
    await expect(settings).toContainText(m.settingsCloudUsed({ amount: "$0" }));
    expect(filesHolding(userDataDir, KEY)).toEqual([]);
  });

  await test.step("the limit and the lease change on their own rows", async () => {
    const limit = settings.getByLabel(m.settingsCloudLimitAmount());
    await limit.fill("");
    await pressKey(limit, "Enter");
    await expect(settings).toContainText(m.settingsBudgetAmountWrong());
    expect(await saved()).toMatchObject({ limitUsd: 4.5 });
    await limit.fill("7");
    await pressKey(limit, "Enter");
    await expect(settings).not.toContainText(m.settingsBudgetAmountWrong());
    await settings.getByLabel(m.settingsCloudLease()).selectOption("15");
    await expect.poll(saved).toMatchObject({ limitUsd: 7, leaseMinutes: 15 });
  });

  await test.step("a second project asks for its own yes, with no key", async () => {
    const other = await page.evaluate(async () => {
      const { repo } = await window.infinitary.repos.setup({ kind: "init", name: "shop" });
      return repo.id;
    });
    await page.locator("[data-project-back]").click();
    await expect(projectLine(page, repo.id)).toContainText("E2B");
    const shop = await openProject(page, other);
    await shop.getByRole("combobox", { name: m.settingsProjectsRunsIn() }).pressSequentially("E2B");
    const asks = shop.locator('[data-cloud-allow="e2b"]');
    await expect(asks).toContainText(m.settingsCloudAllowWords(E2B));
    await expect(asks.getByLabel(m.settingsCloudKeyField(E2B))).toHaveCount(0);
    await asks.getByRole("button", { name: m.settingsWebSearchCancel() }).click();
    await page.locator("[data-project-back]").click();
    await openProject(page, repo.id);
  });

  await test.step("removing the key asks once more, and then the project waits for another", async () => {
    await pressKey(settings.locator('[data-cloud-key-remove="e2b"]'), "Enter");
    await pressKey(settings.locator("[data-cloud-key-confirm]"), "Enter");
    await expect(form).toBeVisible();
    await expect(key).toBeVisible();
    const accounts = await page.evaluate(() => window.infinitary.settings.getCloudAccounts());
    expect(accounts.keys.e2b).toBe("none");
  });
});
