import { monitorMcpStatus } from "../app/components/mcp-market/status-monitor";

describe("MCP market status monitoring", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  test("pauses while hidden, refreshes once on return and ignores stale responses", async () => {
    const hidden = jest.spyOn(document, "hidden", "get").mockReturnValue(false);
    let finish!: () => void;
    const read = jest.fn(
      () =>
        new Promise<{}>((resolve) => {
          finish = () => resolve({});
        }),
    );
    const update = jest.fn();
    const monitor = monitorMcpStatus(read, update);
    jest.advanceTimersByTime(15000);
    expect(read).toHaveBeenCalledTimes(1);
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    finish();
    await Promise.resolve();
    jest.advanceTimersByTime(60000);
    expect(update).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(1);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(read).toHaveBeenCalledTimes(2);
    monitor.stop();
    finish();
    await Promise.resolve();
    expect(update).not.toHaveBeenCalled();
  });

  test("preserves the previous view during an outage and resumes after a successful retry", async () => {
    const read = jest
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue({});
    const update = jest.fn();
    const monitor = monitorMcpStatus(read, update);
    monitor.refresh();
    await Promise.resolve();
    expect(update).toHaveBeenCalledWith(null);
    jest.advanceTimersByTime(9999);
    expect(read).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1);
    await Promise.resolve();
    expect(update).toHaveBeenLastCalledWith({});
    monitor.stop();
  });
});
