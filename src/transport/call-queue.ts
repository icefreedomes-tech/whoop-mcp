/**
 * Lets a few calls run at once, keeps a few more waiting and refuses the rest.
 *
 * An agent asks several tools together, so refusing whatever does not fit at
 * once fails ordinary work. The line is short and its wait limited all the
 * same: a flood of calls must not pile up in memory or drain WHOOP's rate limit.
 */

export type Refusal = "full" | "waited_too_long" | "gone" | "closed";

/** Why a call was not let in. */
export class CallRefusedError extends Error {
  public override readonly name = "CallRefusedError";

  constructor(public readonly reason: Refusal) {
    super(`Call refused: ${reason}`);
  }
}

export interface CallQueueLimits {
  /** Calls that run at the same time. */
  running: number;
  /** Calls that wait for one of those to end. */
  waiting: number;
  /** How long one of them waits at most. */
  waitMs: number;
}

export interface CallQueue {
  /**
   * Wait for a place to run.
   *
   * @param gone - Aborted when the caller hangs up
   * @returns Gives the place back; only the first use counts
   * @throws CallRefusedError when the call must not run
   */
  enter: (gone: AbortSignal) => Promise<() => void>;
  /** Refuse those who wait and everyone who comes later. */
  close: () => void;
}

interface Waiting {
  letIn: () => void;
  refuse: (reason: Refusal) => void;
}

export function createCallQueue(limits: CallQueueLimits): CallQueue {
  // A set keeps the order in which the calls came.
  const line = new Set<Waiting>();
  let running = 0;
  let closed = false;

  function takePlace(): () => void {
    running++;
    let left = false;
    return () => {
      if (left) return;
      left = true;
      running--;
      const [next] = line;
      next?.letIn();
    };
  }

  function waitForPlace(gone: AbortSignal): Promise<() => void> {
    return new Promise((resolve, reject) => {
      const stopWaiting = (): void => {
        line.delete(call);
        clearTimeout(timer);
        gone.removeEventListener("abort", hungUp);
      };
      const call: Waiting = {
        letIn: () => {
          stopWaiting();
          resolve(takePlace());
        },
        refuse: (reason) => {
          stopWaiting();
          reject(new CallRefusedError(reason));
        },
      };
      const hungUp = (): void => call.refuse("gone");
      const timer = setTimeout(() => call.refuse("waited_too_long"), limits.waitMs);
      gone.addEventListener("abort", hungUp);
      line.add(call);
    });
  }

  return {
    enter: async (gone) => {
      if (closed) throw new CallRefusedError("closed");
      if (gone.aborted) throw new CallRefusedError("gone");
      if (running < limits.running) return takePlace();
      if (limits.running < 1 || line.size >= limits.waiting) throw new CallRefusedError("full");
      return waitForPlace(gone);
    },
    close: () => {
      closed = true;
      for (const call of [...line]) call.refuse("closed");
    },
  };
}
