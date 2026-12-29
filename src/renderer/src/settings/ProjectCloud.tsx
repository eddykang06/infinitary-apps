import {
  type CloudAccounts,
  type CloudChoice,
  type CloudKeyAdded,
  type CloudLimits,
  type CloudProject,
  LEASE_MINUTES,
} from "@shared/cloudSandboxes";
import { formatUsd } from "@shared/costLimit";
import * as m from "@shared/i18n/messages.generated";
import type { RepoView } from "@shared/repos";
import { type CloudProvider, isCloudProvider, RUNTIME_NAMES, type RunsIn } from "@shared/runsIn";
import type { DeviceSignIns } from "@shared/signIns";
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useId, useState } from "react";
import { Button, Input, SecretField } from "../design";
import { useHereAs } from "../devices/useFirstMatePlace";
import { typedBudgetUsd } from "./BudgetSheet";
import { PolicyRow } from "./PolicyRow";
import { ProjectRunsIn } from "./RunsIn";
import { SettingError } from "./settingRows";
import { useFocusAfter } from "./UsageConnectionRow";
import "./usageConnection.css";

/** What the home said of its cloud keys and this project's terms. */
type Cloud = { accounts: CloudAccounts; project: CloudProject };

const KEY_PROBLEMS: Record<
  Exclude<CloudKeyAdded, "added">,
  (facts: { provider: string }) => string
> = {
  empty: m.settingsCloudKeyRefused,
  refused: m.settingsCloudKeyRefused,
  "no-secrets": () => m.settingsCloudKeyNoSecrets(),
  locked: () => m.settingsCloudKeyLocked(),
};

const ready = (cloud: Cloud, provider: CloudProvider) =>
  cloud.project.allowed.includes(provider) && cloud.accounts.keys[provider] === "kept";

/**
 * A project's Runs in with what a cloud provider needs under it (design skill
 * `components/devices/RunsIn`; docs/worker-environments.md, "Cloud
 * sandboxes"): one yes before the project's code first goes to a provider,
 * and then its monthly limit, how long a sandbox runs on, and the key. A
 * provider is saved as the project's Runs in only after that yes.
 */
export function RunsInRows({
  repo,
  computers,
  onChoose,
}: {
  repo: RepoView;
  computers: readonly DeviceSignIns[] | null;
  onChoose: (runsIn: RunsIn) => void;
}) {
  const [cloud, setCloud] = useState<Cloud | null>(null);
  const [asking, setAsking] = useState<CloudProvider | null>(null);
  useEffect(() => {
    let live = true;
    const { getCloudAccounts, getCloudProject } = window.infinitary.settings;
    Promise.all([getCloudAccounts(), getCloudProject(repo.id)]).then(
      ([accounts, project]) => live && setCloud({ accounts, project }),
      // A home from before cloud sandboxes refuses the read, and offers none.
      () => {},
    );
    return () => {
      live = false;
    };
  }, [repo.id]);
  const saved = isCloudProvider(repo.runsIn) ? repo.runsIn : null;
  // A provider the first mate chose waits for the person's yes the same way.
  const waiting = asking ?? (saved && cloud && !ready(cloud, saved) ? saved : null);
  const focusAfter = useFocusAfter(() => document.body, [asking, cloud]);
  const leave = () => {
    setAsking(null);
    focusAfter("[data-runs-in]");
  };
  const closeOnEscape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !asking) return;
    // The settings window closes on Escape too; here it only closes the form.
    event.preventDefault();
    event.stopPropagation();
    leave();
  };
  return (
    <>
      <PolicyRow
        title={m.settingsProjectsRunsIn()}
        note={
          saved
            ? m.settingsProjectsRunsInCloudNote({ provider: RUNTIME_NAMES[saved] })
            : m.settingsProjectsRunsInDescription()
        }
        control={
          <ProjectRunsIn
            repo={asking ? { ...repo, runsIn: asking } : repo}
            computers={computers}
            cloud={cloud !== null}
            onKeyDown={closeOnEscape}
            onChoose={(runsIn) => {
              const asks = isCloudProvider(runsIn) && cloud && !ready(cloud, runsIn);
              setAsking(asks ? runsIn : null);
              if (!asks && runsIn !== (repo.runsIn ?? null)) onChoose(runsIn);
            }}
          />
        }
      />
      {cloud && waiting && (
        <AllowProvider
          key={waiting}
          repoId={repo.id}
          provider={waiting}
          cloud={cloud}
          onKey={(accounts) => setCloud({ ...cloud, accounts })}
          onAllowed={(next) => {
            setCloud(next);
            setAsking(null);
            if (waiting !== saved) onChoose(waiting);
            focusAfter("[data-runs-in]");
          }}
          onKeyDown={closeOnEscape}
          onCancel={waiting === saved ? undefined : leave}
        />
      )}
      {cloud && saved && !waiting && (
        <ProviderRows repoId={repo.id} provider={saved} cloud={cloud} onCloud={setCloud} />
      )}
    </>
  );
}

/** What stands under a row, clear of the next row's line. */
function UnderRow({ children }: { children: ReactNode }) {
  return <div style={{ paddingBottom: "var(--space-3)" }}>{children}</div>;
}

/** What the yes covers: where the code goes, whose account pays, the most it may cost, and the key. */
function AllowProvider({
  repoId,
  provider,
  cloud,
  onKey,
  onAllowed,
  onKeyDown,
  onCancel,
}: {
  repoId: string;
  provider: CloudProvider;
  cloud: Cloud;
  onKey: (accounts: CloudAccounts) => void;
  onAllowed: (cloud: Cloud) => void;
  onKeyDown: (event: KeyboardEvent) => void;
  onCancel?: (() => void) | undefined;
}) {
  const id = useId();
  const here = useHereAs();
  const name = RUNTIME_NAMES[provider];
  const { accounts, project } = cloud;
  const state = accounts.keys[provider];
  const needsKey = state !== "kept";
  const [key, setKey] = useState("");
  const [limit, setLimit] = useState(String(project.limitUsd));
  const [lease, setLease] = useState(project.leaseMinutes);
  const [saving, setSaving] = useState(false);
  const [keyProblem, setKeyProblem] = useState<string | null>(
    state === "refused" ? m.settingsCloudKeyRefused({ provider: name }) : null,
  );
  const [problem, setProblem] = useState<string | null>(null);
  const [wrong, setWrong] = useState(false);
  const allow = async (limitUsd: number) => {
    let next = accounts;
    if (needsKey) {
      const added = await window.infinitary.settings.addCloudKey(provider, key);
      if (added !== "added") {
        setKeyProblem(here(KEY_PROBLEMS[added]({ provider: name })));
        return;
      }
      next = { ...accounts, keys: { ...accounts.keys, [provider]: "kept" } };
      onKey(next);
    }
    onAllowed({
      accounts: next,
      project: await window.infinitary.settings.chooseCloud(repoId, {
        limitUsd,
        leaseMinutes: lease,
        allow: provider,
      }),
    });
  };
  if (needsKey && !accounts.canKeep)
    return (
      <UnderRow>
        <SettingError error={here(m.settingsCloudKeyNoSecrets())} surface="cloud-allow" />
      </UnderRow>
    );
  return (
    <UnderRow>
      <form
        className="fm-usage-conn-form"
        data-cloud-allow={provider}
        onSubmit={(event) => {
          event.preventDefault();
          const limitUsd = typedBudgetUsd(limit);
          setWrong(limitUsd === undefined);
          setKeyProblem(null);
          setProblem(null);
          if (limitUsd === undefined) {
            document.getElementById(`${id}-limit`)?.focus();
            return;
          }
          setSaving(true);
          allow(limitUsd)
            .catch(() => setProblem(m.settingsCloudFailed()))
            .finally(() => setSaving(false));
        }}
        onKeyDown={onKeyDown}
      >
        <span>{m.settingsCloudAllowWords({ provider: name })}</span>
        {needsKey && (
          <div className="fm-usage-conn-field">
            <label htmlFor={`${id}-key`}>{m.settingsCloudKeyField({ provider: name })}</label>
            <SecretField
              id={`${id}-key`}
              value={key}
              onValue={setKey}
              aria-invalid={keyProblem !== null || undefined}
              spellCheck={false}
              autoComplete="off"
            />
            <span className="fm-usage-conn-hint">{m.settingsCloudKeyHint({ provider: name })}</span>
            <SettingError error={keyProblem} surface="cloud-key" />
          </div>
        )}
        <div className="fm-usage-conn-field">
          <label htmlFor={`${id}-limit`}>{m.settingsCloudLimitAmount()}</label>
          <Input
            id={`${id}-limit`}
            inputMode="decimal"
            autoComplete="off"
            value={limit}
            aria-invalid={wrong || undefined}
            onChange={(event) => {
              setLimit(event.target.value);
              setWrong(false);
            }}
          />
          <SettingError
            error={wrong ? m.settingsBudgetAmountWrong() : null}
            surface="cloud-limit"
          />
        </div>
        <div className="fm-usage-conn-field">
          <label htmlFor={`${id}-lease`}>{m.settingsCloudLease()}</label>
          <LeaseSelect id={`${id}-lease`} value={lease} onChange={setLease} />
        </div>
        <SettingError error={problem} surface="cloud-allow" />
        <div className="fm-usage-conn-acts">
          <Button
            type="submit"
            variant="primary"
            size="sm"
            disabled={saving || (needsKey && !key.trim())}
          >
            {m.settingsCloudAllow({ provider: name })}
          </Button>
          {onCancel && (
            <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
              {m.settingsWebSearchCancel()}
            </Button>
          )}
        </div>
      </form>
    </UnderRow>
  );
}

/** An allowed provider's limit, lease and key, each saved as it changes. */
function ProviderRows({
  repoId,
  provider,
  cloud,
  onCloud,
}: {
  repoId: string;
  provider: CloudProvider;
  cloud: Cloud;
  onCloud: (cloud: Cloud) => void;
}) {
  const { accounts, project } = cloud;
  const name = RUNTIME_NAMES[provider];
  const { limitUsd, leaseMinutes } = project;
  const [draft, setDraft] = useState(String(limitUsd));
  useEffect(() => setDraft(String(limitUsd)), [limitUsd]);
  const [wrong, setWrong] = useState(false);
  const [armed, setArmed] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const focusAfter = useFocusAfter(() => document.body, [armed]);
  const save = useCallback(
    (choice: CloudChoice) => {
      setProblem(null);
      window.infinitary.settings.chooseCloud(repoId, choice).then(
        (next) => onCloud({ accounts, project: next }),
        () => {
          setDraft(String(limitUsd));
          setProblem(m.settingsCloudFailed());
        },
      );
    },
    [accounts, limitUsd, onCloud, repoId],
  );
  const commit = () => {
    const usd = typedBudgetUsd(draft);
    setWrong(usd === undefined);
    if (usd !== undefined && usd !== limitUsd) save({ limitUsd: usd });
  };
  return (
    <>
      <PolicyRow
        title={m.settingsCloudLimit()}
        note={m.settingsCloudLimitNote()}
        line={m.settingsCloudUsed({ amount: formatUsd(project.usedUsd) })}
        control={
          <span style={{ display: "flex", alignItems: "center", gap: "var(--space-1)" }}>
            <span style={{ color: "var(--fg-3)" }}>$</span>
            <Input
              aria-label={m.settingsCloudLimitAmount()}
              inputMode="decimal"
              autoComplete="off"
              value={draft}
              aria-invalid={wrong || undefined}
              onChange={(event) => {
                setDraft(event.target.value);
                setWrong(false);
              }}
              onBlur={commit}
              onKeyDown={(event) => {
                if (event.key === "Enter") commit();
              }}
              style={{ width: 90 }}
            />
          </span>
        }
      />
      {wrong && (
        <UnderRow>
          <SettingError error={m.settingsBudgetAmountWrong()} surface="cloud-limit" />
        </UnderRow>
      )}
      <PolicyRow
        title={m.settingsCloudLease()}
        note={m.settingsCloudLeaseNote()}
        control={
          <LeaseSelect
            value={leaseMinutes}
            onChange={(minutes) => save({ leaseMinutes: minutes })}
          />
        }
      />
      <PolicyRow
        title={m.settingsCloudKeyField({ provider: name })}
        note={m.settingsCloudKeyHint({ provider: name })}
        control={
          armed ? null : (
            <Button
              variant="ghost"
              size="sm"
              data-cloud-key-remove={provider}
              onClick={() => {
                setArmed(true);
                focusAfter("[data-cloud-key-confirm]");
              }}
            >
              {m.settingsWebSearchRemove()}
            </Button>
          )
        }
      />
      {armed && (
        <UnderRow>
          <div className="fm-usage-conn-remove">
            <p>{m.settingsCloudKeyRemoveWarning({ provider: name })}</p>
            <div className="fm-usage-conn-acts">
              <Button
                variant="secondary"
                size="sm"
                data-cloud-key-confirm=""
                onClick={() => {
                  setProblem(null);
                  window.infinitary.settings.removeCloudKey(provider).then(
                    (next) => onCloud({ accounts: next, project }),
                    () => setProblem(m.settingsCloudFailed()),
                  );
                }}
              >
                {m.settingsWebSearchRemove()}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setArmed(false);
                  focusAfter("[data-cloud-key-remove]");
                }}
              >
                {m.settingsWebSearchCancel()}
              </Button>
            </div>
          </div>
        </UnderRow>
      )}
      {problem && (
        <UnderRow>
          <SettingError error={problem} surface="cloud" />
        </UnderRow>
      )}
    </>
  );
}

function LeaseSelect({
  id,
  value,
  onChange,
}: {
  id?: string;
  value: CloudLimits["leaseMinutes"];
  onChange: (minutes: CloudLimits["leaseMinutes"]) => void;
}) {
  return (
    <select
      {...(id ? { id } : { "aria-label": m.settingsCloudLease() })}
      className="fm-runs-on"
      value={value}
      onChange={(event) => {
        const minutes = LEASE_MINUTES.find((each) => String(each) === event.target.value);
        if (minutes) onChange(minutes);
      }}
    >
      {LEASE_MINUTES.map((minutes) => (
        <option key={minutes} value={minutes}>
          {m.settingsCloudLeaseMinutes({ minutes })}
        </option>
      ))}
    </select>
  );
}
