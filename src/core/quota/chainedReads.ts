/**
 * One read at a time, by reason: a caller whose reason `chains` waits out a
 * read in flight and then reads itself, since the one in flight may have been
 * answered from the ask interval's cache before the caller's refusal. Every
 * other caller shares the read in flight.
 */
export function chainedReads<T>(
  read: (reason: string) => Promise<T>,
  chains: (reason: string) => boolean,
): (reason: string) => Promise<T> {
  let flight: { reason: string; done: Promise<T> } | undefined;
  const queued = new Map<string, Promise<T>>();
  const run = (reason: string): Promise<T> => {
    if (flight) {
      if (!chains(reason) || flight.reason === reason) return flight.done;
      let next = queued.get(reason);
      if (!next) {
        next = flight.done.then(() => {
          queued.delete(reason);
          return run(reason);
        });
        queued.set(reason, next);
      }
      return next;
    }
    const done = read(reason).finally(() => {
      flight = undefined;
    });
    flight = { reason, done };
    return done;
  };
  return run;
}
