/** How long a failed request waits before it is tried again. */
const RETRY_MS = 5000;

/**
 * Sends a setting to the server one request at a time, ending on the newest:
 * a value told while a request is out goes once that one is answered, so the
 * server never ends on an older one however fast the setting changes. A value
 * the server already has is not sent again until `forget`, for a server that
 * restarted. A request that fails is tried again `retryMs` later, until it
 * goes through or `forget` says the server is gone.
 */
export function sendLatest<T>(send: (value: T) => Promise<unknown>, retryMs = RETRY_MS): { tell: (value: T) => void; forget: () => void } {
  let wanted: T | undefined;
  let sent: T | undefined;
  let busy = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  // Bumped by forget, so an answer to a request made before it does not count as the server having the value.
  let round = 0;
  const drain = async () => {
    busy = true;
    while (wanted !== undefined && wanted !== sent) {
      const value = wanted;
      const at = round;
      try {
        await send(value);
      } catch {
        // Failed against a server that has since restarted: the restarted one has not been asked yet, so ask it now.
        if (at !== round) continue;
        // Still connected, as far as anyone has said: try again, unless forget says otherwise first.
        retry = setTimeout(() => {
          retry = undefined;
          if (at === round && !busy) void drain();
        }, retryMs);
        break;
      }
      if (at === round) sent = value;
    }
    busy = false;
  };
  return {
    tell: (value) => {
      const changed = value !== wanted;
      wanted = value;
      // Told the same while a retry waits, as on every other change in the window: the retry still goes when due.
      if (busy || (retry !== undefined && !changed)) return;
      clearTimeout(retry);
      retry = undefined;
      void drain();
    },
    forget: () => {
      round++;
      sent = undefined;
      clearTimeout(retry);
      retry = undefined;
    },
  };
}
