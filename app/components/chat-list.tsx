/* eslint-disable @next/next/no-img-element */
import styles from "./home.module.scss";
import {
  DragDropContext,
  Droppable,
  Draggable,
  type DraggableProvided,
  type DraggableRubric,
  type OnDragEndResponder,
} from "@hello-pangea/dnd";
import { FixedSizeList, type ListChildComponentProps } from "react-window";
import {
  createContext,
  forwardRef,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type HTMLAttributes,
} from "react";
import { Link, useLocation } from "react-router-dom";
import { shallow } from "zustand/shallow";

import { useChatStore, type ChatSession } from "../store/chat";
import Locale from "../locales";
import { ConversationCopy as copy } from "../locales/conversations";
import { CACHE_URL_PREFIX, Path } from "../constant";
import { MaskAvatar } from "./mask";
import { showToast } from "./ui-lib-actions";
import { getMessageImages, useCompactScreen } from "../utils";
import clsx from "clsx";

const CHAT_LIST_VIRTUAL_THRESHOLD = 100;
const CHAT_LIST_ROW_HEIGHT = 58;
const CHAT_LIST_COMPACT_ROW_HEIGHT = 70;
const CHAT_LIST_OVERSCAN = 4;
const CHAT_LIST_FALLBACK_HEIGHT = 480;

type ChatListItem = {
  id: string;
  title: string;
  lastUpdate: number;
  count: number;
  avatar: string;
  model: string;
  pinned?: boolean;
  messages: ChatSession["messages"];
  tailVersion?: ChatSession["messages"][number]["imageVersion"];
};

// Never fetch historical third-party URLs just because the sidebar opened.
function localThumbnail(messages: ChatSession["messages"]) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (
      message.isMcpResponse ||
      message.streaming ||
      message.isError ||
      !Array.isArray(message.content)
    )
      continue;
    const thumbnail = message.imageVersion?.thumbnail;
    if (thumbnail && /^data:image\/(?:png|jpe?g|webp);base64,/i.test(thumbnail))
      return thumbnail;
    for (const url of getMessageImages(message)) {
      if (/^data:image\/(?:png|jpe?g|webp|gif);base64,/i.test(url)) return url;
      try {
        const parsed = new URL(url, window.location.href);
        if (
          parsed.origin === window.location.origin &&
          parsed.pathname.startsWith(CACHE_URL_PREFIX + "/")
        )
          return url;
      } catch {
        // Skip invalid URLs in older backups.
      }
    }
  }
}

export function groupConversations(sessions: ChatSession[], archived: boolean) {
  const pinned: ChatListItem[] = [];
  const regular: ChatListItem[] = [];
  for (const session of sessions) {
    if (!!session.archived !== archived) continue;
    (session.pinned ? pinned : regular).push({
      id: session.id,
      title: session.topic,
      lastUpdate: session.lastUpdate,
      count: session.messages.length,
      avatar: session.mask.avatar,
      model: session.mask.modelConfig.model,
      pinned: session.pinned,
      messages: session.messages,
      tailVersion: session.messages.at(-1)?.imageVersion,
    });
  }
  return pinned.concat(regular);
}

type ChatItemProps = ChatListItem & {
  selected: boolean;
  index: number;
  narrow?: boolean;
  totalCount?: number;
  onSelect: (id: string) => void;
  onManage: (id: string) => void;
  virtualStyle?: CSSProperties;
};

function ChatItemBody(props: ChatItemProps & { provided: DraggableProvided }) {
  const draggableRef = useRef<HTMLDivElement | null>(null);
  // Compute only for mounted rows. ChatItem is memoized and the list can be virtual.
  const thumbnail = localThumbnail(props.messages);
  const { pathname: currentPath } = useLocation();
  const isCurrentChatItem =
    props.selected && (currentPath === Path.Chat || currentPath === Path.Home);

  useEffect(() => {
    if (props.selected && !props.virtualStyle && draggableRef.current) {
      draggableRef.current.scrollIntoView({ block: "nearest" });
    }
  }, [props.selected, props.virtualStyle]);

  return (
    <div
      className={clsx(styles["chat-item"], {
        [styles["chat-item-selected"]]: isCurrentChatItem,
        [styles["chat-item-virtual"]]: props.virtualStyle,
      })}
      ref={(element) => {
        draggableRef.current = element;
        props.provided.innerRef(element);
      }}
      {...props.provided.draggableProps}
      style={{
        ...props.virtualStyle,
        ...props.provided.draggableProps.style,
      }}
      role="listitem"
      aria-setsize={props.totalCount}
      aria-posinset={props.totalCount ? props.index + 1 : undefined}
      aria-current={isCurrentChatItem ? "page" : undefined}
      title={`${props.title}\n${Locale.ChatItem.ChatItemCount(props.count)}`}
    >
      <Link
        to={Path.Chat}
        className={styles["chat-item-link"]}
        onClick={() => props.onSelect(props.id)}
        {...(props.provided.dragHandleProps ?? {})}
        aria-label={`${props.title}, ${Locale.ChatItem.ChatItemCount(
          props.count,
        )}`}
      >
        {props.narrow ? (
          <div className={styles["chat-item-narrow"]}>
            <div className={clsx(styles["chat-item-avatar"], "no-dark")}>
              <MaskAvatar avatar={props.avatar} model={props.model} />
            </div>
            <div className={styles["chat-item-narrow-count"]}>
              {props.count}
            </div>
          </div>
        ) : (
          <div className={styles["chat-item-summary"]}>
            {thumbnail && (
              <img
                key={thumbnail.slice(-64)}
                src={thumbnail}
                alt=""
                width={34}
                height={34}
                loading="lazy"
                decoding="async"
                onError={(e) => {
                  e.currentTarget.hidden = true;
                }}
              />
            )}
            <div className={styles["chat-item-details"]}>
              <div className={styles["chat-item-title"]}>{props.title}</div>
              <div className={styles["chat-item-info"]}>
                {props.pinned && (
                  <span className={styles["pin-label"]}>{copy.pinned}</span>
                )}
                <div className={styles["chat-item-count"]}>
                  {Locale.ChatItem.ChatItemCount(props.count)}
                </div>
                <div className={styles["chat-item-date"]}>
                  {new Date(props.lastUpdate).toLocaleDateString(undefined, {
                    month: "short",
                    day: "numeric",
                  })}
                </div>
              </div>
            </div>
          </div>
        )}
      </Link>

      <button
        type="button"
        className={styles["chat-item-delete"]}
        onClick={(event) => {
          props.onManage(props.id);
          event.preventDefault();
          event.stopPropagation();
        }}
        aria-label={`${copy.actions} · ${props.title}`}
        aria-haspopup="dialog"
        title={copy.actions}
      >
        <span aria-hidden="true">•••</span>
      </button>
    </div>
  );
}

function ChatItemComponent(props: ChatItemProps) {
  return (
    <Draggable draggableId={props.id} index={props.index}>
      {(provided) => <ChatItemBody {...props} provided={provided} />}
    </Draggable>
  );
}

export const ChatItem = memo(ChatItemComponent);

type VirtualChatListData = {
  items: ChatListItem[];
  selectedIndex: number;
  narrow?: boolean;
  onSelect: ChatItemProps["onSelect"];
  onManage: ChatItemProps["onManage"];
};

function VirtualChatRow({ data, index, style }: ListChildComponentProps) {
  const rowData = data as VirtualChatListData;
  const item = rowData.items[index];
  if (!item) return null;

  return (
    <ChatItem
      {...item}
      index={index}
      selected={index === rowData.selectedIndex}
      narrow={rowData.narrow}
      onSelect={rowData.onSelect}
      onManage={rowData.onManage}
      totalCount={rowData.items.length}
      virtualStyle={style}
    />
  );
}

const VirtualOuterPropsContext = createContext<Record<string, unknown>>({});
const VirtualOuterElement = forwardRef<
  HTMLDivElement,
  HTMLAttributes<HTMLDivElement>
>(function VirtualOuterElement(props, ref) {
  const outerProps = useContext(VirtualOuterPropsContext);
  return <div ref={ref} {...props} {...outerProps} />;
});

function useVirtualListHeight(enabled: boolean) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(CHAT_LIST_FALLBACK_HEIGHT);

  useEffect(() => {
    if (!enabled) return;
    const viewport = viewportRef.current;
    if (!viewport) return;
    const syncHeight = () => {
      const nextHeight = Math.floor(viewport.getBoundingClientRect().height);
      if (nextHeight > 0) setHeight(nextHeight);
    };
    syncHeight();
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(syncHeight);
    observer?.observe(viewport);
    window.addEventListener("resize", syncHeight);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", syncHeight);
    };
  }, [enabled]);

  return { height, viewportRef };
}

function ConversationActions({
  session,
  onClose,
}: {
  session: ChatSession;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState(session.topic);
  const [deleting, setDeleting] = useState(false);
  useEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  function update(change: (target: ChatSession) => void) {
    useChatStore.getState().updateTargetSession(session, change);
    onClose();
  }

  return (
    <dialog
      ref={dialogRef}
      className={styles["conversation-actions"]}
      aria-label={copy.actions}
      onCancel={onClose}
      onKeyDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      {deleting ? (
        <div>
          <strong>{Locale.Home.DeleteChat}</strong>
          <p>{session.topic}</p>
          <div className={styles["action-row"]}>
            <button type="button" onClick={onClose}>
              {Locale.UI.Cancel}
            </button>
            <button
              type="button"
              className={styles["danger"]}
              onClick={() => {
                const store = useChatStore.getState();
                const index = store.sessions.findIndex(
                  (item) => item.id === session.id,
                );
                if (index !== -1) store.deleteSession(index);
                onClose();
              }}
            >
              {Locale.Chat.Actions.Delete}
            </button>
          </div>
        </div>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (title.trim())
              update((target) => {
                target.topic = title.trim();
              });
          }}
        >
          <div className={styles["action-row"]}>
            <strong>{copy.actions}</strong>
            <button type="button" onClick={onClose}>
              {Locale.UI.Close}
            </button>
          </div>
          <label htmlFor="conversation-title">{Locale.Chat.Rename}</label>
          <div className={styles["action-row"]}>
            <input
              id="conversation-title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
            <button
              type="submit"
              disabled={!title.trim() || title.trim() === session.topic}
            >
              {Locale.UI.Confirm}
            </button>
          </div>
          <button
            type="button"
            onClick={() =>
              update((target) => {
                target.pinned = !target.pinned;
              })
            }
          >
            {session.pinned ? copy.unpin : copy.pin}
          </button>
          <button
            type="button"
            onClick={() =>
              update((target) => {
                target.archived = !target.archived;
              })
            }
          >
            {session.archived ? copy.restore : copy.archive}
          </button>
          <button
            type="button"
            className={styles["danger"]}
            aria-label={Locale.Home.DeleteChat}
            onClick={() => setDeleting(true)}
          >
            {Locale.Chat.Actions.Delete}
          </button>
        </form>
      )}
    </dialog>
  );
}

export function ChatList(props: { narrow?: boolean }) {
  const chatListSource = useChatStore(
    (state) => [state.sessionListRevision, state.sessions] as const,
    shallow,
  );
  const [archived, setArchived] = useState(false);
  const [managedId, onManage] = useState<string>();
  const managed = managedId
    ? chatListSource[1].find((s) => s.id === managedId)
    : undefined;
  const items = useMemo(
    () => groupConversations(chatListSource[1], archived),
    [chatListSource, archived],
  );
  const selectedId = useChatStore(
    (state) => state.sessions[state.currentSessionIndex]?.id,
  );
  const selectedIndex = items.findIndex((item) => item.id === selectedId);
  const isCompactScreen = useCompactScreen();
  const shouldVirtualize = items.length > CHAT_LIST_VIRTUAL_THRESHOLD;
  const { height, viewportRef } = useVirtualListHeight(shouldVirtualize);
  const virtualListRef = useRef<FixedSizeList>(null);

  useEffect(() => {
    if (
      shouldVirtualize &&
      selectedIndex >= 0 &&
      selectedIndex < items.length
    ) {
      virtualListRef.current?.scrollToItem(selectedIndex, "smart");
    }
  }, [items.length, selectedIndex, shouldVirtualize]);

  const onSelect = useCallback((id: string) => {
    const store = useChatStore.getState();
    const index = store.sessions.findIndex((session) => session.id === id);
    if (index >= 0) store.selectSession(index);
  }, []);
  const onDragEnd: OnDragEndResponder = useCallback(
    (result) => {
      const { destination, source } = result;
      if (!destination) return;
      if (
        destination.droppableId === source.droppableId &&
        destination.index === source.index
      ) {
        return;
      }
      const moved = items[source.index];
      const target = items[destination.index];
      if (!moved || !target || moved.id !== result.draggableId) return;
      if (!!moved.pinned !== !!target.pinned) {
        showToast(copy.moveWithinGroup);
        return;
      }
      const store = useChatStore.getState();
      const from = store.sessions.findIndex((s) => s.id === moved.id);
      const to = store.sessions.findIndex((s) => s.id === target.id);
      if (from >= 0 && to >= 0) store.moveSession(from, to);
    },
    [items],
  );
  const virtualData = useMemo<VirtualChatListData>(
    () => ({
      items,
      selectedIndex,
      narrow: props.narrow,
      onSelect,
      onManage,
    }),
    [items, onSelect, props.narrow, selectedIndex],
  );
  const renderClone = useCallback(
    (
      provided: DraggableProvided,
      _snapshot: unknown,
      rubric: DraggableRubric,
    ) => {
      const item = items[rubric.source.index];
      return item ? (
        <ChatItemBody
          {...item}
          index={rubric.source.index}
          selected={rubric.source.index === selectedIndex}
          narrow={props.narrow}
          onSelect={onSelect}
          onManage={onManage}
          provided={provided}
        />
      ) : null;
    },
    [items, onSelect, props.narrow, selectedIndex],
  );

  return (
    <>
      {!props.narrow && (
        <div
          className={styles["conversation-groups"]}
          role="group"
          aria-label={copy.groups}
        >
          <button
            type="button"
            aria-pressed={!archived}
            onClick={() => setArchived(false)}
          >
            {Locale.SearchChat.Page.Recent}
          </button>
          <button
            id="archive-label"
            type="button"
            aria-pressed={archived}
            onClick={() => setArchived(true)}
          >
            {copy.archived}
          </button>
        </div>
      )}
      {archived && !items.length && (
        <p className={styles["sidebar-section-label"]} role="status">
          {copy.emptyArchive}
        </p>
      )}
      {managed && (
        <ConversationActions
          key={managed.id}
          session={managed}
          onClose={() => onManage(undefined)}
        />
      )}
      <DragDropContext onDragEnd={onDragEnd}>
        <Droppable
          droppableId="chat-list"
          mode={shouldVirtualize ? "virtual" : "standard"}
          renderClone={shouldVirtualize ? renderClone : undefined}
        >
          {(provided, snapshot) =>
            shouldVirtualize ? (
              <div ref={viewportRef} className={styles["chat-list-viewport"]}>
                <VirtualOuterPropsContext.Provider
                  value={{
                    ...provided.droppableProps,
                    role: "list",
                    "aria-label": archived
                      ? copy.archived
                      : Locale.SearchChat.Page.Recent,
                  }}
                >
                  <FixedSizeList
                    className={styles["chat-list-virtual-scroll"]}
                    height={height}
                    itemCount={
                      snapshot.isUsingPlaceholder
                        ? items.length + 1
                        : items.length
                    }
                    itemData={virtualData}
                    itemKey={(index, data) =>
                      (data as VirtualChatListData).items[index]?.id ??
                      `placeholder-${index}`
                    }
                    itemSize={
                      isCompactScreen
                        ? CHAT_LIST_COMPACT_ROW_HEIGHT
                        : CHAT_LIST_ROW_HEIGHT
                    }
                    outerElementType={VirtualOuterElement}
                    outerRef={provided.innerRef}
                    overscanCount={CHAT_LIST_OVERSCAN}
                    ref={virtualListRef}
                    width="100%"
                  >
                    {VirtualChatRow}
                  </FixedSizeList>
                </VirtualOuterPropsContext.Provider>
              </div>
            ) : (
              <div
                className={styles["chat-list"]}
                ref={provided.innerRef}
                {...provided.droppableProps}
                role="list"
                aria-label={Locale.SearchChat.Page.Recent}
                aria-labelledby={archived ? "archive-label" : undefined}
              >
                {items.map((item, index) => (
                  <ChatItem
                    {...item}
                    key={item.id}
                    index={index}
                    selected={index === selectedIndex}
                    narrow={props.narrow}
                    onSelect={onSelect}
                    onManage={onManage}
                  />
                ))}
                {provided.placeholder}
              </div>
            )
          }
        </Droppable>
      </DragDropContext>
    </>
  );
}
