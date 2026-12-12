import { REQUEST_TIMEOUT_MS } from "../../constant";
import { withAbortTimeout } from "../request-timeout";

// Keep the deadline active while the response body is being read. In
// particular, a timed-out write is not retried without checking remote state.
export function requestBackup<T>(
  path: string,
  init: RequestInit,
  consume: (response: Response) => T | Promise<T>,
) {
  const controller = new AbortController();
  return withAbortTimeout({
    controller,
    timeoutMs: REQUEST_TIMEOUT_MS,
    operation: async () =>
      consume(
        await fetch(path, {
          ...init,
          signal: controller.signal,
          cache: "no-store",
        }),
      ),
  });
}
