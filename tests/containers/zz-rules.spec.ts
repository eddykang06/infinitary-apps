import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createServer, request as forward } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { ANTIGRAVITY_MODELS } from "../../src/core/antigravity/antigravityModels";
import { captainTurn, renderWake } from "../../src/core/orchestrator/wakes";
import { ANTIGRAVITY_PROVIDER_ID, ANTIGRAVITY_SIGN_IN_WORDS } from "../../src/shared/antigravity";
import * as m from "../../src/shared/i18n/messages.generated";
import { ANTIGRAVITY_ON, agyHome, standInAgy } from "../e2e/agyStandIn";
import { waitForFirstmateIdle } from "../e2e/crew";
import type { LaunchedApp } from "../e2e/launch";
import { CLAUDE_CREW_MODEL, type Scenario } from "../e2e/mockProvider";
import { openProject } from "../e2e/projects";
import { promptInput } from "../e2e/prompt";
import { providerMessages, served, sinceLastUser } from "../e2e/providerRequest";
import { launchSecrets, secretsEntry } from "../e2e/secretsHarness";
import { focusOn, pressKey, pressWindowKey, typeInto } from "../e2e/windowKeys";
import { FIRSTMATE_MODEL_KEY, launchClaudeCrew } from "../e2e/zz-claudeCrew";
import { cleanGitEnv } from "../helpers/gitHttpHost";
import { scratchDir } from "../helpers/scratchDirs";
import { CloudStandIn, KEY } from "../worker-environments/cloudStandIn";
import { containers, RUNTIME, runtimeEnv } from "./runtime";

const OUT = process.env.RULES_OUT ?? "rules-out";
mkdirSync(OUT, { recursive: true });
let file = "";
const note = (words: string, fact?: unknown) => {
  const line = `${words}${fact === undefined ? "" : `: ${typeof fact === "string" ? fact : JSON.stringify(fact)}`}`;
  console.log(line);
  appendFileSync(join(OUT, file), `${line}\n`);
};

/** Every request the app sends the provider passes here first, so the record holds the reads too. */
async function recorded(to: string) {
  const seen: { method: string; path: string; body?: unknown }[] = [];
  const server = createServer({ requestTimeout: 0 }, (request, response) => {
    const entry: (typeof seen)[number] = { method: request.method ?? "", path: request.url ?? "" };
    seen.push(entry);
    const on = forward(`${to}${request.url}`, { method: request.method, headers: request.headers }, (answer) => {
      response.writeHead(answer.statusCode ?? 500, answer.headers);
      answer.pipe(response);
      answer.on("error", () => response.destroy());
    });
    on.on("error", () => response.destroy());
    response.on("close", () => on.destroy());
    if (/^\/v2\/sandboxes$/.test(entry.path) && entry.method === "POST") {
      const parts: Buffer[] = [];
      request.on("data", (part) => parts.push(part));
      request.on("end", () => {
        const { timeout, templateID, network } = JSON.parse(Buffer.concat(parts).toString());
        entry.body = { timeout, templateID, network };
      });
    }
    request.pipe(on);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    seen,
    creates: () => seen.filter(({ method, path }) => method === "POST" && path === "/v2/sandboxes"),
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

const E2B = { provider: "E2B" };
/** A crewmate that says where its commands run, writes a file and stops there. */
const crew: Scenario = () => ({ body, isFirstmate, wantsStream }) => {
  if (isFirstmate || !wantsStream || !body.includes("cloud rules check")) return undefined;
  const { results } = sinceLastUser(body);
  void providerMessages;
  if (results.length === 0)
    return { calls: [{ name: "bash", args: { command: "echo here > note.txt; echo folder=$(pwd); echo provider-side=$([ -d /worker ] || [ -f /.dockerenv ] || [ -f /run/.containerenv ] && echo yes || echo no)" } }] };
  answered.push(results.at(-1) ?? "");
  return { text: "Written." };
};
const answered: string[] = [];

async function ask(launched: LaunchedApp, title: string, repoId: string, model?: string) {
  const { page, mockProvider: mock } = launched;
  if (!mock) throw new Error("no stand-in model");
  await waitForFirstmateIdle(page);
  const words = `Please start: ${title}.`;
  const turn = mock.scriptFirstmateTurn(
    served({ kind: "user", origin: "captain", body: renderWake(captainTurn(words, false)) }),
    [
      {
        name: "spawn_crewmate",
        args: {
          title,
          goal: `The cloud rules check is done: ${title}.`,
          user_words: words,
          repo_id: repoId,
          leave_merging_to_project: true,
          shape: { rigor_ask: "quick", ...(model ? { override_model_id: model } : {}) },
        },
      },
    ],
  );
  const input = promptInput(page);
  await expect(input).toBeEnabled({ timeout: 30_000 });
  await input.fill(words);
  await input.press("Enter");
  await expect.poll(turn.outcome, { timeout: 60_000 }).toMatchObject({ state: "closed" });
  note("  the first mate's call was answered", turn.outcome().results.join(" ").slice(0, 300));
}

const row = (page: Page, title: string) =>
  page.evaluate(async (wanted) => {
    const { tasks } = await window.infinitary.tasks.board();
    const task = tasks.find((one) => one.title === wanted);
    return task && { id: task.id, key: task.key, status: task.status, model: task.model, notice: task.startNotice?.reason };
  }, title);

async function refusedWith(page: Page, title: string, words: string) {
  await expect.poll(async () => (await row(page, title))?.notice ?? "", { timeout: 60_000 }).toContain(words);
  note("  the task's own line", (await row(page, title))?.notice);
  await expect(page.getByText(words).first()).toBeVisible({ timeout: 10_000 }).then(
    () => note("  a person reads it in the window", "yes"),
    () => note("  a person reads it in the window", "not on the open view"),
  );
}

async function openSettings(launched: LaunchedApp, repoId: string) {
  await pressWindowKey(launched.app, ",", ["meta"]);
  await launched.page.getByRole("tab", { name: "Projects", exact: true }).click();
  return openProject(launched.page, repoId);
}
async function leaveSettings(page: Page) {
  await page.locator("[data-project-back]").click();
  await page.keyboard.press("Escape");
}

async function allow(launched: LaunchedApp, repoId: string, name: string, withKey: boolean) {
  const { page } = launched;
  const settings = await openSettings(launched, repoId);
  const runsIn = settings.getByRole("combobox", { name: m.settingsProjectsRunsIn() });
  if ((await runsIn.inputValue()) === "e2b") {
    await runsIn.selectOption("");
    await expect(runsIn).toHaveValue("");
  }
  await focusOn(runsIn);
  await runsIn.pressSequentially("E2B");
  const form = settings.locator('[data-cloud-allow="e2b"]');
  await expect(form).toBeVisible();
  note("  the question", (await form.innerText()).replace(/\s+/g, " "));
  note("  the page it stands on names", name);
  await expect(settings).toContainText(name);
  if (withKey) {
    const key = settings.getByLabel(m.settingsCloudKeyField(E2B));
    await focusOn(key);
    await typeInto(key, KEY);
    await pressKey(key, "Enter");
  } else await pressKey(form.locator("button").first(), "Enter");
  await expect(form).toHaveCount(0);
  await expect(runsIn).toHaveValue("e2b");
  return settings;
}

const projectOf = (page: Page, id: string) =>
  page.evaluate(async (id) => ({
    runsIn: (await window.infinitary.repos.list()).find((one) => one.id === id)?.runsIn ?? null,
    ...(await window.infinitary.settings.getCloudProject(id)),
  }), id);

test("yes before code, limit and lease", async () => {
  test.setTimeout(12 * 60_000);
  file = "yes-before-code-and-limit.txt";
  writeFileSync(join(OUT, file), "");
  const standIn = new CloudStandIn(RUNTIME);
  const wire = await recorded(await standIn.open(scratchDir("infinitary-cloud-ssh-")));
  const launched = await launchSecrets({
    scenarios: [crew],
    env: { ...runtimeEnv(), INFINITARY_CLOUD_SANDBOX_URL: wire.url },
  });
  const { page } = launched;
  try {
    const make = (name: string) =>
      page.evaluate(async (name) => (await window.infinitary.repos.setup({ kind: "init", name })).repo, name);
    const website = await make("website");
    const shop = await make("shop");

    note("1. The project is set to E2B without the yes, and a task starts");
    await page.evaluate((id) => window.infinitary.repos.configure(id, { runsIn: "e2b" }), website.id);
    note("  the project", await projectOf(page, website.id));
    await ask(launched, "cloud rules check one", website.id);
    await refusedWith(page, "cloud rules check one", "E2B");
    note("  requests at the provider", wire.seen);
    expect(wire.seen).toEqual([]);

    note("2. A repository's own file names E2B");
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", shop.path, "-c", "user.name=E2E", "-c", "user.email=e2e@localhost", ...args], { encoding: "utf8", env: cleanGitEnv() });
    mkdirSync(join(shop.path, ".infinitary"), { recursive: true });
    writeFileSync(join(shop.path, ".infinitary", "settings.json"), JSON.stringify({ runsIn: "e2b" }));
    git("add", "-A");
    git("commit", "-qm", "chore: name a provider");
    await ask(launched, "cloud rules check two", shop.id);
    await expect.poll(() => answered.length, { timeout: 120_000 }).toBeGreaterThan(0);
    note("  the project", await projectOf(page, shop.id));
    note("  its commands ran here", answered.at(-1));
    note("  requests at the provider", wire.seen);
    expect(wire.seen).toEqual([]);

    note("3. The person gives website its yes, with the key");
    let settings = await allow(launched, website.id, "website", true);
    await settings.getByLabel(m.settingsCloudLease()).selectOption("15");
    await expect.poll(async () => (await projectOf(page, website.id)).leaseMinutes).toBe(15);
    note("  the project", await projectOf(page, website.id));
    note("  requests at the provider", wire.seen);
    expect(wire.creates()).toEqual([]);
    await leaveSettings(page);

    note("4. A second project is set to E2B without a yes of its own");
    await page.evaluate((id) => window.infinitary.repos.configure(id, { runsIn: "e2b" }), shop.id);
    let before = wire.seen.length;
    await ask(launched, "cloud rules check three", shop.id);
    await refusedWith(page, "cloud rules check three", m.crewmateCloudNotAllowed(E2B));
    note("  new requests at the provider", wire.seen.slice(before));
    expect(wire.seen.slice(before)).toEqual([]);

    note("5. website is changed to another provider without a yes for it");
    await page.evaluate((id) => window.infinitary.repos.configure(id, { runsIn: "boat" }), website.id);
    before = wire.seen.length;
    await ask(launched, "cloud rules check four", website.id);
    await refusedWith(page, "cloud rules check four", "boat.dev");
    expect(wire.seen.slice(before)).toEqual([]);
    await page.evaluate((id) => window.infinitary.repos.configure(id, { runsIn: "e2b" }), website.id);

    note("6. Two tasks start in website after its yes");
    for (const [index, title] of ["cloud rules check five", "cloud rules check six"].entries()) {
      const count = answered.length;
      await ask(launched, title, website.id);
      await expect
        .poll(async () => (answered.length > count ? "ran" : ((await row(page, title))?.notice ?? "waiting")), { timeout: 240_000 })
        .toBe("ran");
      note(`  ${title}`, answered.at(-1));
      expect(wire.creates().length).toBe(index + 1);
      expect(await page.locator('[data-cloud-allow="e2b"]').count()).toBe(0);
    }
    note("  machines asked for, with the seconds each may live", wire.creates());
    for (const { body } of wire.creates())
      expect((body as { timeout: number }).timeout).toBeLessThanOrEqual(15 * 60);
    const renewals = standIn.calls.filter((call) => call.endsWith("/timeout"));
    note("  renewals so far", renewals);
    const used = await projectOf(page, website.id);
    note("  what counts against the limit", used);
    expect(used.usedUsd).toBeLessThanOrEqual(used.limitUsd);

    note("7. The limit is lowered under what is used, and another task starts");
    settings = await openSettings(launched, website.id);
    const limit = settings.getByLabel(m.settingsCloudLimitAmount());
    await limit.fill("0.01");
    await pressKey(limit, "Enter");
    await expect.poll(async () => (await projectOf(page, website.id)).limitUsd).toBe(0.01);
    await page.screenshot({ path: join(OUT, "limit.png") });
    await leaveSettings(page);
    await ask(launched, "cloud rules check seven", website.id);
    await refusedWith(page, "cloud rules check seven", m.crewmateCloudLimit({ limit: "$0.01" }));
    note("  machines asked for", wire.creates().length);
    expect(wire.creates().length).toBe(2);

    note("8. shop gets its own yes, which asks for no key");
    settings = await openSettings(launched, shop.id);
    await leaveSettings(page);
    await allow(launched, shop.id, "shop", false);
    note("  the project", await projectOf(page, shop.id));
    await leaveSettings(page);
    note("Passed.");
  } catch (error) {
    note("Failed", String(error));
    await page.screenshot({ path: join(OUT, "failed-1.png") }).catch(() => {});
    throw error;
  } finally {
    await launched.close();
    await standIn.close();
    wire.close();
    note("  machines left", containers().filter((name) => name.startsWith("stand-in-")));
  }
});

test("refused by name", async () => {
  test.setTimeout(10 * 60_000);
  file = "refused-by-name.txt";
  writeFileSync(join(OUT, file), "");
  const standIn = new CloudStandIn(RUNTIME);
  const wire = await recorded(await standIn.open(scratchDir("infinitary-cloud-ssh-")));
  const [gemini] = ANTIGRAVITY_MODELS;
  if (!gemini) throw new Error("no Antigravity model");
  const agy = standInAgy({
    acp: { models: [{ id: gemini.id, name: gemini.name }], currentModel: gemini.id, turns: [[{ say: "It ran on this computer." }]] },
    login: {
      stdout: "Open this link in a browser to log in with Google:\n\n  https://accounts.google.com/o/oauth2/auth?client_id=agy\n\nThen paste the authorization code, or the full URL of the page you land on, and press Enter:\n",
      readCode: true,
      exit: 0,
    },
    print: { stdout: readFileSync("tests/fixtures/antigravity/usage-report.json", "utf8"), exit: 0 },
  });
  const launched = await launchClaudeCrew({
    entry: await secretsEntry(),
    scenarios: [crew],
    prepareHome: agyHome(agy),
    env: { ...runtimeEnv(), ...ANTIGRAVITY_ON, INFINITARY_CLOUD_SANDBOX_URL: wire.url },
  });
  const { app, page } = launched;
  try {
    await app.evaluate(({ shell }) => {
      shell.openExternal = async () => {};
    });
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("tab", { name: "Intelligence", exact: true }).click();
    const list = page.locator("[data-subscriptions-list]");
    const chip = list.locator(`[data-connect-provider="${ANTIGRAVITY_PROVIDER_ID}"]`);
    await expect(chip).toBeVisible({ timeout: 20_000 });
    await pressKey(chip, "Enter");
    const go = list
      .locator(`[data-sign-in-warning="${ANTIGRAVITY_PROVIDER_ID}"]`)
      .getByRole("button", { name: ANTIGRAVITY_SIGN_IN_WORDS.go });
    await focusOn(go);
    await pressKey(go, "Enter");
    const code = list.getByPlaceholder("paste the code");
    await expect(code).toBeFocused({ timeout: 15_000 });
    await code.fill("4/0Abc-stand-in-code");
    await pressKey(code, "Enter");
    await expect
      .poll(async () => (await page.evaluate(() => window.infinitary.accounts.list())).some((one) => one.providerId === ANTIGRAVITY_PROVIDER_ID), { timeout: 20_000 })
      .toBe(true);
    await page.getByRole("button", { name: "Back", exact: true }).click();
    const offered = await page.evaluate(async () => {
      const view = await window.infinitary.models.slots();
      return [...view.models, ...view.byName].map(({ provider, id }) => `${provider}/${id}`);
    });
    const google = offered.find((key) => key.endsWith(`/${gemini.id}`)) ?? `antigravity/${gemini.id}`;
    note("Models", { claude: CLAUDE_CREW_MODEL, google, pi: FIRSTMATE_MODEL_KEY });

    const website = await page.evaluate(async () => (await window.infinitary.repos.setup({ kind: "init", name: "website" })).repo);
    await allow(launched, website.id, "website", true);
    await leaveSettings(page);
    const base = wire.seen.length;
    note("Requests of the yes itself, which checks the key", wire.seen);

    for (const [title, model] of [["cloud rules check Claude", CLAUDE_CREW_MODEL], ["cloud rules check Antigravity", google]] as const) {
      note(title, model);
      await ask(launched, title, website.id, model);
      await refusedWith(page, title, m.crewmateCloudOtherModel(E2B));
      note("  new requests at the provider", wire.seen.slice(base));
      expect(wire.seen.slice(base)).toEqual([]);
      expect(answered).toEqual([]);
    }

    note("A Pi crewmate starts there, and is asked to change to Claude and to Antigravity");
    await ask(launched, "cloud rules check Pi", website.id, FIRSTMATE_MODEL_KEY);
    await expect
      .poll(async () => (answered.length > 0 ? "ran" : ((await row(page, "cloud rules check Pi"))?.notice ?? "waiting")), { timeout: 240_000 })
      .toBe("ran");
    note("  its command", answered.at(-1));
    const task = await row(page, "cloud rules check Pi");
    if (!task) throw new Error("no task");
    for (const model of [CLAUDE_CREW_MODEL, google]) {
      const result = await page.evaluate(([id, model]) => window.infinitary.task.switchModel(id, { model }), [task.id, model] as const);
      note(`  a change to ${model}`, result);
      expect(JSON.stringify(result)).toContain(m.crewmateCloudOtherModel(E2B));
      expect((await row(page, "cloud rules check Pi"))?.model).toBe(task.model);
    }
    note("  the task still runs on", (await row(page, "cloud rules check Pi"))?.model);
    note("  machines asked for", wire.creates().length);
    expect(wire.creates().length).toBe(1);
    note("Passed.");
  } catch (error) {
    note("Failed", String(error));
    await page.screenshot({ path: join(OUT, "failed-2.png") }).catch(() => {});
    throw error;
  } finally {
    await launched.close();
    await standIn.close();
    wire.close();
    note("  machines left", containers().filter((name) => name.startsWith("stand-in-")));
  }
});
