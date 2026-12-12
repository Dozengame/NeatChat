import { useState, useMemo, useDeferredValue, useEffect, useRef } from "react";
import { Link, useNavigate, useLocation } from "react-router-dom";

import { ErrorBoundary } from "./error";
import { IconButton } from "./button";
import styles from "./search-chat.module.scss";
import CloseIcon from "../icons/close.svg";
import Locale from "../locales";
import { Path } from "../constant";
import { useChatStore } from "../store/chat";
import { shallow } from "zustand/shallow";
import { ConversationCopy as copy } from "../locales/conversations";
import { findConversations } from "./conversation-content";

function highlight(content: string, text: string) {
  const term = text.trim().toLowerCase();
  const index = content.toLowerCase().indexOf(term);
  if (!term || index < 0) return content;
  return (
    <>
      {content.slice(0, index)}
      <mark>{content.slice(index, index + term.length)}</mark>
      {content.slice(index + term.length)}
    </>
  );
}

const PAGE_SIZE = 50;

export function SearchChatPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const page = useRef<HTMLDivElement>(null);
  const history = useChatStore(
    (state) =>
      [
        state.sessions,
        state.sessionListRevision,
        state.messageProjectionRevision,
      ] as const,
    shallow,
  );
  const [searchText, setSearchText] = useState<string>(
    location.state?.searchText ?? "",
  );
  const [limit, setLimit] = useState<number>(
    location.state?.limit ?? PAGE_SIZE,
  );
  const query = useDeferredValue(searchText);
  const listItems = useMemo(
    () => findConversations(history[0], query),
    [history, query],
  );
  const hasSearchText = searchText.trim().length > 0;
  const listTitle = hasSearchText
    ? Locale.SearchChat.Page.SubTitle(listItems.length)
    : Locale.SearchChat.Page.Recent;

  useEffect(() => {
    if (page.current) page.current.scrollTop = location.state?.scrollTop ?? 0;
  }, [location.state]);

  function selectSession(id: string) {
    const store = useChatStore.getState();
    const index = store.sessions.findIndex((session) => session.id === id);
    if (index < 0) return;
    navigate(Path.SearchChat, {
      replace: true,
      state: { searchText, limit, scrollTop: page.current?.scrollTop },
    });
    store.selectSession(index);
  }

  return (
    <ErrorBoundary>
      <div ref={page} className={styles["search-page"]}>
        <div className={styles["search-close"]}>
          <IconButton
            icon={<CloseIcon />}
            bordered
            onClick={() => navigate(-1)}
            aria={Locale.UI.Close}
          />
        </div>

        <main className={styles["search-body"]}>
          <section className={styles["search-hero"]}>
            <div className={styles["search-title"]}>
              {Locale.SearchChat.Page.Title}
            </div>
            <div className={styles["search-subtitle"]}>{copy.searchHint}</div>
            <div className={styles["search-box"]}>
              <input
                type="text"
                autoFocus={!location.state?.searchText}
                aria-label={Locale.SearchChat.Page.Search}
                aria-controls="search-chat-results"
                className={styles["search-input"]}
                placeholder={Locale.SearchChat.Page.Search}
                value={searchText}
                onChange={(e) => setSearchText(e.currentTarget.value)}
              />
              {searchText.length > 0 && (
                <button
                  type="button"
                  className={styles["clear-search"]}
                  onClick={() => setSearchText("")}
                  aria-label={Locale.UI.Clear}
                >
                  <CloseIcon />
                </button>
              )}
            </div>
          </section>

          <section
            className={styles["result-panel"]}
            aria-labelledby="search-chat-results-heading"
          >
            <div
              className={styles["result-heading"]}
              id="search-chat-results-heading"
              aria-live="polite"
            >
              {listTitle}
            </div>

            {listItems.length === 0 ? (
              <div
                className={styles["empty-state"]}
                id="search-chat-results"
                role="status"
                aria-live="polite"
              >
                {hasSearchText
                  ? Locale.SearchChat.Page.NoResult
                  : Locale.SearchChat.Page.NoData}
              </div>
            ) : (
              <div
                className={styles["result-list"]}
                id="search-chat-results"
                role="list"
                aria-label={listTitle}
              >
                {listItems.slice(0, limit).map((item) => (
                  <div
                    className={styles["result-row"]}
                    key={item.id}
                    role="listitem"
                  >
                    <Link
                      to={Path.Chat}
                      state={
                        item.messageId
                          ? { focusMessageId: item.messageId }
                          : undefined
                      }
                      className={styles["result-item"]}
                      aria-label={`${item.name}: ${item.content.slice(
                        0,
                        120,
                      )} ${Locale.SearchChat.Item.View}`}
                      onClick={() => {
                        selectSession(item.id);
                      }}
                    >
                      <div className={styles["result-content"]}>
                        <div className={styles["result-name"]}>
                          {item.archived && (
                            <span className={styles["archive-label"]}>
                              {copy.archived}
                            </span>
                          )}
                          {highlight(item.name, query)}
                        </div>
                        <div className={styles["result-snippet"]}>
                          {highlight(item.content.slice(0, 120), query)}
                        </div>
                      </div>
                      <span className={styles["result-action"]}>
                        {Locale.SearchChat.Item.View}
                      </span>
                    </Link>
                  </div>
                ))}
              </div>
            )}
            {listItems.length > limit && (
              <button
                className={styles["more-results"]}
                type="button"
                onClick={() => setLimit((value) => value + PAGE_SIZE)}
              >
                {copy.more}
              </button>
            )}
          </section>
        </main>
      </div>
    </ErrorBoundary>
  );
}
