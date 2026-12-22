/**
 * One flight for a task that must not run twice at once.
 *
 * While one run is in flight, every caller waits on that run instead of starting another; once it has settled, the next caller starts a new one. A run that fails releases the flight like any other, so one failure never holds later callers.
 */
export function singleFlight<T>(task: () => Promise<T>): () => Promise<T> {
  let inFlight: Promise<T> | null = null;
  return () => {
    if (inFlight === null) {
      inFlight = task().finally(() => {
        inFlight = null;
      });
    }
    return inFlight;
  };
}
