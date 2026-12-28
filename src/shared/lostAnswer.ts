/**
 * The name of the error a change's sender gets when the connection went after
 * the change was sent and before its answer came: the first mate's computer may
 * have made the change. Every other rejection says nothing was changed. The
 * name is what crosses between a computer's programs, since an error's class
 * does not (primitives/predicted-changes.md).
 */
export const LOST_ANSWER = "LostAnswerError";

/**
 * Whether `error`, as `ipc.invoke(channel)` rejected with it, is a lost answer.
 * Electron hands the page a new error whose message holds the name of the one
 * thrown in main, after words of its own that name the channel; the whole start
 * of that message is matched, so a refusal that quotes the name is still a refusal.
 */
export function isLostAnswer(error: unknown, channel: string): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.name === LOST_ANSWER ||
    // i18n-exempt: Electron's own words, matched and never shown
    error.message.startsWith(`Error invoking remote method '${channel}': ${LOST_ANSWER}: `)
  );
}
