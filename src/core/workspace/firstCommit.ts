import { type SaidLine, said, saidLine } from "@shared/i18n/said";
import type { RepoSetupResult } from "@shared/repos";
import { APP_GIT_IDENTITY, git } from "./git";
import { SIGNING_WAIT_MS, signingFailure, signsCommits } from "./signedMerge";

// i18n-exempt: a git commit message, the same in every project
const FIRST_COMMIT_MESSAGE = "initialize fleet project";

type NotSigned = NonNullable<RepoSetupResult["firstCommitNotSigned"]>;

/** What writing a project's first commit did. */
export type FirstCommit =
  | { created: false }
  | {
      created: true;
      /**
       * The person's git signs commits and names them, and signing this one
       * failed, or did not answer in time (`unanswered`), so it was written
       * unsigned under the app's name.
       */
      notSigned?: NotSigned;
    };

/**
 * Seeds an unborn repository's history so task worktrees can branch, without
 * including or consuming the person's staged files.
 *
 * When the person's git signs commits and has a name and email, the commit
 * is theirs and signed, under the same time limit a local merge gives the
 * signer. A signature that fails still writes the commit, unsigned under the
 * app's name: a refusal would leave a folder half added, which the next try
 * meets as already there.
 */
export async function writeFirstCommit(
  dir: string,
  waitMs: number = SIGNING_WAIT_MS,
): Promise<FirstCommit> {
  if (await hasHistory(dir)) return { created: false };
  // --allow-empty permits an empty commit but still includes the index.
  // --only with no paths ignores it, including when HEAD is unborn.
  const args = ["commit", "--only", "--allow-empty", "-m", FIRST_COMMIT_MESSAGE];
  let notSigned: NotSigned | undefined;
  if (await signsAsThePerson(dir)) {
    try {
      // Not under `GIT_SAYS_ENGLISH`: the signer's own window speaks the person's language.
      await git(dir, [...args, "-S"], { timeoutMs: waitMs });
      return { created: true };
    } catch (caught) {
      // The time limit can end git after it wrote the signed commit.
      if (await hasHistory(dir)) return { created: true };
      notSigned = { unanswered: signingFailure(caught).unanswered };
    }
  }
  await git(dir, [...APP_GIT_IDENTITY, ...args]);
  return { created: true, ...(notSigned ? { notSigned } : {}) };
}

function hasHistory(dir: string): Promise<boolean> {
  return git(dir, ["rev-parse", "--verify", "HEAD"]).then(
    () => true,
    () => false,
  );
}

/** Signing set, and a name and email of the person's own to sign as; any failed read is not. */
async function signsAsThePerson(dir: string): Promise<boolean> {
  const set = (name: string) =>
    git(dir, ["config", "--get", name]).then(
      (value) => value.length > 0,
      () => false,
    );
  return (
    (await signsCommits(dir).catch(() => false)) &&
    (await set("user.name")) &&
    (await set("user.email"))
  );
}

/** The Activity line for a project whose first commit could not be signed. */
export function firstCommitNotSignedLine(name: string, notSigned: NotSigned): SaidLine {
  return saidLine(
    notSigned.unanswered
      ? said("projectsFirstCommitSigningUnanswered", {
          name,
          seconds: String(SIGNING_WAIT_MS / 1_000),
        })
      : said("projectsFirstCommitNotSigned", { name }),
  );
}
