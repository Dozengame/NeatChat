import { fireEvent, render, screen, act } from "@testing-library/react";
import Locale from "../app/locales";
import { Home } from "../app/components/home";
import { useAccessStore } from "../app/store/access";
import { useAppConfig } from "../app/store/config";
import { getClientApi } from "../app/client/api";

jest.mock("nanoid", () => ({ nanoid: () => "startup" }));
jest.mock("../app/client/api", () => ({ getClientApi: jest.fn() }));
jest.mock("../app/components/error", () => ({
  ErrorBoundary: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("../app/components/sidebar", () => ({
  SideBar: () => <div>sidebar</div>,
}));
jest.mock("../app/components/auth", () => ({
  AuthPage: () => <div>access gate</div>,
}));
jest.mock("../app/components/update-announcement", () => ({
  UpdateAnnouncement: () => null,
}));
jest.mock("../app/components/loading", () => ({
  Loading: () => <div>pending</div>,
  RouteLoading: () => null,
}));
jest.mock("../app/components/use-switch-theme", () => ({
  useSwitchTheme: jest.fn(),
}));
jest.mock("../app/utils", () => ({ useCompactScreen: () => false }));

test("a startup timeout, HTTP failure and invalid config allow manual retry without ever skipping access control", async () => {
  jest.useFakeTimers();
  const request = jest.mocked(global.fetch);
  const errors = jest.spyOn(console, "error").mockImplementation(() => {});
  const config = {
    schemaVersion: 1,
    configHash: "test",
    configVersion: "1",
    defaults: {},
    forced: {},
    allowedModels: [],
    lockedFields: [],
    legacy: { customModels: "" },
    serverFlags: { needCode: true },
  };
  request
    .mockReset()
    .mockImplementationOnce(() => new Promise(() => {}))
    .mockResolvedValueOnce({ ok: false, json: async () => config } as Response)
    .mockResolvedValueOnce({ ok: true, json: async () => ({}) } as Response)
    .mockResolvedValueOnce({ ok: true, json: async () => config } as Response);
  try {
    useAccessStore.setState({
      _hasHydrated: true,
      needCode: false,
      serverConfigError: false,
    });
    useAppConfig.setState({ _hasHydrated: true });
    render(<Home />);
    expect(screen.getByText("pending")).toBeInTheDocument();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(15000);
    });
    expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);
    for (let retries = 1; retries <= 3; retries++) {
      expect(screen.getByRole("alert")).toHaveTextContent(
        Locale.Startup.ConfigFailed,
      );
      expect(screen.queryByText("sidebar")).toBeNull();
      expect(useAccessStore.getState().hasFetchedServerConfig()).toBe(false);
      expect(request).toHaveBeenCalledTimes(retries);
      await act(async () => {
        fireEvent.click(
          screen.getByRole("button", { name: Locale.Startup.Retry }),
        );
      });
    }
    expect(screen.getByText("access gate")).toBeInTheDocument();
    expect(getClientApi).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledTimes(4);
  } finally {
    errors.mockRestore();
    jest.useRealTimers();
  }
});
