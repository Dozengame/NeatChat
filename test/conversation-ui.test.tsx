import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router-dom";
import type { ChatSession } from "../app/store/chat";
import Locale from "../app/locales";
import { ConversationCopy } from "../app/locales/conversations";
import { Path } from "../app/constant";
import { ChatList } from "../app/components/chat-list";
import { SearchChatPage } from "../app/components/search-chat";
import { ExportMessageModal } from "../app/components/exporter";

const mockState = {
  sessions: [] as ChatSession[],
  currentSessionIndex: 0,
  sessionListRevision: 1,
  messageProjectionRevision: 1,
  currentSession() {
    return this.sessions[this.currentSessionIndex];
  },
  selectSession: jest.fn(),
  moveSession: jest.fn(),
  deleteSession: jest.fn(),
  updateTargetSession: jest.fn(
    (session: ChatSession, update: (session: ChatSession) => void) => {
      update(session);
      mockState.sessionListRevision++;
    },
  ),
};

const mockShare = jest.fn(async () => "https://example.invalid/preview");
const mockDownload = jest.fn();
const mockDrag = jest.fn();
jest.mock("../app/icons/close.svg", () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock("../app/store/chat", () => ({
  useChatStore: Object.assign(
    (select?: (s: typeof mockState) => unknown) =>
      select ? select(mockState) : mockState,
    { getState: () => mockState },
  ),
}));
jest.mock("../app/store/config", () => ({
  useAppConfig: (select?: (state: unknown) => unknown) => {
    const config = { modelConfig: { providerName: "OpenAI" } };
    return select ? select(config) : config;
  },
}));
jest.mock("../app/client/api", () => ({
  getClientApi: () => ({ share: mockShare }),
}));
jest.mock("../app/components/mask", () => ({ MaskAvatar: () => null }));
jest.mock("../app/components/markdown", () => ({ Markdown: () => null }));
jest.mock("../app/components/error", () => ({
  ErrorBoundary: ({ children }: React.PropsWithChildren) => children,
}));
jest.mock("../app/components/ui-lib-actions", () => ({
  showModal: jest.fn(),
  showToast: jest.fn(),
}));
jest.mock("../app/components/ui-lib", () => {
  const Wrapper = ({ children }: React.PropsWithChildren) => (
    <div>{children}</div>
  );
  return { Modal: Wrapper, List: Wrapper, ListItem: Wrapper, Select: "select" };
});
jest.mock("../app/components/button", () => ({
  IconButton: ({
    text,
    onClick,
    disabled,
  }: {
    text: string;
    onClick: () => void;
    disabled: boolean;
  }) => (
    <button onClick={onClick} disabled={disabled}>
      {text}
    </button>
  ),
}));
jest.mock("../app/utils", () => ({
  ...jest.requireActual("../app/utils"),
  useCompactScreen: () => false,
  downloadAs: (...args: unknown[]) => mockDownload(...args),
}));
jest.mock("@hello-pangea/dnd", () => ({
  DragDropContext: ({
    children,
    onDragEnd,
  }: React.PropsWithChildren<{ onDragEnd: () => void }>) => {
    mockDrag.mockImplementation(onDragEnd);
    return children;
  },
  Droppable: ({ children }: { children: Function }) => children({}, {}),
  Draggable: ({ children }: { children: Function }) =>
    children({ innerRef: jest.fn(), draggableProps: {} }),
}));

function session(id: string, override: Partial<ChatSession> = {}) {
  return {
    id,
    topic: "Topic " + id,
    lastUpdate: 100,
    messages: [
      {
        id: "msg-" + id,
        role: "user",
        content: "Content " + id,
        date: "2026-01-01",
      },
    ],
    mask: { context: [], modelConfig: { model: "gpt-image-2" } },
    ...override,
  } as ChatSession;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockState.sessions = [
    session("first"),
    session("old", { archived: true }),
    session("pin", { pinned: true }),
    session("last"),
  ];
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: jest.fn(),
  });
});

test("grouped list selection and drag use original indices even with archived rows", () => {
  render(
    <MemoryRouter>
      <ChatList />
    </MemoryRouter>,
  );
  expect(
    screen.getAllByRole("link").map((row) => row.textContent?.slice(0, 9)),
  ).toEqual([
    expect.stringContaining("Topic pin"),
    expect.stringContaining("Topic fir"),
    expect.stringContaining("Topic las"),
  ]);
  fireEvent.click(screen.getByText("Topic pin"));
  expect(mockState.selectSession).toHaveBeenCalledWith(2);
  mockDrag({
    draggableId: "first",
    source: { index: 1 },
    destination: { index: 2 },
  });
  expect(mockState.moveSession).toHaveBeenCalledWith(0, 3);
  mockDrag({
    draggableId: "pin",
    source: { index: 0 },
    destination: { index: 2 },
  });
  expect(mockState.moveSession).toHaveBeenCalledTimes(1);
  fireEvent.click(
    screen.getByRole("button", { name: ConversationCopy.archived }),
  );
  fireEvent.click(screen.getByText("Topic old"));
  expect(mockState.selectSession).toHaveBeenLastCalledWith(1);
});

test("rename is a draft, archive is reversible and delete needs a second click", () => {
  const proto = Object.getPrototypeOf(document.createElement("dialog"));
  Object.defineProperties(proto, {
    showModal: {
      configurable: true,
      value: function (this: HTMLElement) {
        this.setAttribute("open", "");
      },
    },
    close: { configurable: true, value: jest.fn() },
  });
  render(
    <MemoryRouter>
      <ChatList />
    </MemoryRouter>,
  );
  const manage = (title: string) =>
    fireEvent.click(
      screen.getByRole("button", {
        name: ConversationCopy.actions + " · " + title,
      }),
    );
  manage("Topic first");
  fireEvent.change(screen.getByLabelText(Locale.Chat.Rename), {
    target: { value: "Edited" },
  });
  expect(mockState.sessions[0].topic).toBe("Topic first");
  fireEvent.click(screen.getByRole("button", { name: Locale.UI.Confirm }));
  expect(mockState.sessions[0].topic).toBe("Edited");
  manage("Edited");
  fireEvent.click(
    screen.getByRole("button", { name: ConversationCopy.archive }),
  );
  expect(screen.queryByText("Edited")).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: ConversationCopy.archived }),
  );
  manage("Edited");
  fireEvent.click(
    screen.getByRole("button", { name: ConversationCopy.restore }),
  );
  expect(mockState.sessions[0].archived).toBe(false);
  manage("Topic old");
  fireEvent.click(screen.getByRole("button", { name: Locale.Home.DeleteChat }));
  expect(mockState.deleteSession).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: Locale.Chat.Actions.Delete }),
  );
  expect(mockState.deleteSession).toHaveBeenCalledWith(1);
});

function Hit() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <button onClick={() => navigate(-1)}>
      {location.state?.focusMessageId}
    </button>
  );
}

test("clicking search results carries the message ID and back restores the query", async () => {
  render(
    <MemoryRouter initialEntries={[Path.SearchChat]}>
      <Routes>
        <Route path={Path.Chat} element={<Hit />} />
        <Route path={Path.SearchChat} element={<SearchChatPage />} />
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "Content old" },
  });
  fireEvent.click(await screen.findByRole("link", { name: /Topic old/ }));
  expect(mockState.selectSession).toHaveBeenCalledWith(1);
  fireEvent.click(screen.getByText("msg-old"));
  expect(screen.getByRole("textbox")).toHaveValue("Content old");
});

test("JSON download and explicitly confirmed, text-only sharing use the reviewed selection", async () => {
  const current = mockState.sessions[0];
  const [question] = current.messages;
  current.messages = [
    { ...question, id: "omitted", content: "earlier" },
    question,
    {
      ...question,
      id: "image",
      role: "assistant",
      content: [
        { type: "image_url", image_url: { url: "data:image/png;base64,AA==" } },
      ],
    },
  ];
  current.clearContextIndex = 1;
  current.mask.context = [
    { ...question, id: "preset", content: "sensitive preset" },
  ];
  render(<ExportMessageModal onClose={jest.fn()} />);
  const button = (name: string) => screen.getByRole("button", { name });
  expect(
    screen.getByLabelText(Locale.Export.IncludeContext.Title),
  ).not.toBeChecked();
  expect(screen.queryByText("earlier")).toBeNull();
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "json" } });
  fireEvent.click(
    screen.getByRole("button", {
      name: new RegExp(Locale.Export.Steps.Preview),
    }),
  );
  fireEvent.click(button(Locale.Export.Download));
  const json = mockDownload.mock.calls[0][0];
  expect(
    JSON.parse(json).messages.map((m: { content: string }) => m.content),
  ).toEqual(current.messages.slice(1).map((m) => m.content));
  fireEvent.click(button(ConversationCopy.shareText));
  expect(mockShare).not.toHaveBeenCalled();
  fireEvent.click(button(Locale.UI.Cancel));
  expect(mockShare).not.toHaveBeenCalled();
  fireEvent.click(button(ConversationCopy.shareText));
  fireEvent.click(button(Locale.Export.Share));
  await waitFor(() => expect(mockShare).toHaveBeenCalledTimes(1));
  const sent = JSON.stringify(mockShare.mock.calls[0]);
  expect(sent).toContain("Content first");
  expect(sent).not.toMatch(/earlier|sensitive preset|base64/);
});
