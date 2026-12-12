import type { ServerStatusResponse } from "../../mcp/types";

type Statuses = Record<string, ServerStatusResponse>;

// Schedule from completion so slow providers never accumulate pending reads.
export function monitorMcpStatus(
  read: () => Promise<Statuses>,
  update: (statuses: Statuses | null) => void,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let pending = false;
  let refreshRequested = false;
  const poll = async () => {
    if (stopped || document.hidden || pending) return;
    pending = true;
    refreshRequested = false;
    let delay = 10000;
    try {
      const statuses = await read();
      if (stopped || refreshRequested) return;
      update(statuses);
      delay = Object.values(statuses).some(
        (item) => item.status === "initializing",
      )
        ? 1500
        : 5000;
    } catch {
      if (!stopped && !refreshRequested) update(null);
    } finally {
      pending = false;
      if (!stopped && !document.hidden) {
        timer = setTimeout(poll, refreshRequested ? 0 : delay);
      }
    }
  };
  const refresh = () => {
    clearTimeout(timer);
    refreshRequested = true;
    void poll();
  };
  document.addEventListener("visibilitychange", refresh);
  timer = setTimeout(poll, 5000);
  return {
    refresh,
    stop() {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    },
  };
}
