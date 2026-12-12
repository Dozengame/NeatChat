import { useEffect, useMemo, useState } from "react";
import type { ChatMessage, ChatSession } from "../store/chat";
import { Updater } from "../typing";
import { IconButton } from "./button";
import { MaskAvatar } from "./mask";
import Locale from "../locales";

import styles from "./message-selector.module.scss";
import { conversationText as getMessageTextContent } from "./conversation-content";
import { ConversationCopy as copy } from "../locales/conversations";
import clsx from "clsx";

function useShiftRange() {
  const [startIndex, setStartIndex] = useState<number>();
  const [shiftDown, setShiftDown] = useState(false);

  const getRangeForClick = (index: number) => {
    if (shiftDown && startIndex !== undefined) {
      return [startIndex, index].sort((a, b) => a - b) as [number, number];
    }

    setStartIndex(index);
    return undefined;
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Shift") return;
      setShiftDown(true);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key !== "Shift") return;
      setShiftDown(false);
      setStartIndex(undefined);
    };

    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("keydown", onKeyDown);

    return () => {
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  return {
    getRangeForClick,
    resetRange: () => setStartIndex(undefined),
  };
}

export function useMessageSelector(initialSelection?: Iterable<string>) {
  const [selection, setSelection] = useState(
    () => new Set<string>(initialSelection),
  );
  const updateSelection: Updater<Set<string>> = (updater) => {
    setSelection((selection) => {
      const newSelection = new Set<string>(selection);
      updater(newSelection);
      return newSelection;
    });
  };

  return {
    selection,
    updateSelection,
  };
}

export function MessageSelector(props: {
  messages: ChatMessage[];
  mask: ChatSession["mask"];
  selection: Set<string>;
  updateSelection: Updater<Set<string>>;
}) {
  const [searchInput, setSearchInput] = useState("");
  const [query, setQuery] = useState("");
  const { getRangeForClick, resetRange } = useShiftRange();
  const doSearch = (text: string) => {
    resetRange();
    setQuery(text.trim().toLowerCase());
  };
  const messages = useMemo(
    () =>
      query
        ? props.messages.filter((m) =>
            getMessageTextContent(m).toLowerCase().includes(query),
          )
        : props.messages,
    [props.messages, query],
  );
  const messageCount = messages.length;
  const LATEST_COUNT = Math.min(4, messageCount);
  const hiddenSelected = query
    ? props.messages.filter(
        (m) =>
          props.selection.has(m.id) &&
          !getMessageTextContent(m).toLowerCase().includes(query),
      ).length
    : 0;

  const selectAll = () => {
    props.updateSelection((selection) => {
      selection.clear();
      messages.forEach((m) => selection.add(m.id!));
    });
  };

  return (
    <div className={styles["message-selector"]}>
      <div className={styles["message-filter"]}>
        <input
          type="text"
          aria-label={Locale.Select.Search}
          placeholder={Locale.Select.Search}
          className={clsx(styles["filter-item"], styles["search-bar"])}
          value={searchInput}
          onChange={(e) => {
            setSearchInput(e.currentTarget.value);
            doSearch(e.currentTarget.value);
          }}
        />

        <div className={styles["actions"]}>
          <IconButton
            text={Locale.Select.All}
            bordered
            className={styles["filter-item"]}
            onClick={selectAll}
          />
          <IconButton
            text={Locale.Select.Latest}
            bordered
            className={styles["filter-item"]}
            onClick={() =>
              props.updateSelection((selection) => {
                selection.clear();
                messages
                  .slice(messageCount - LATEST_COUNT)
                  .forEach((m) => selection.add(m.id!));
              })
            }
          />
          <IconButton
            text={Locale.Select.Clear}
            bordered
            className={styles["filter-item"]}
            onClick={() =>
              props.updateSelection((selection) => selection.clear())
            }
          />
        </div>
      </div>

      {hiddenSelected > 0 && (
        <p role="status">{copy.filtered(hiddenSelected)}</p>
      )}
      <div className={styles["messages"]}>
        {messageCount === 0 && (
          <p role="status">
            {query ? Locale.SearchChat.Page.NoResult : copy.noMessages}
          </p>
        )}
        {messages.map((m, i) => {
          const id = m.id!;
          const isSelected = props.selection.has(id);

          return (
            <label
              className={clsx(styles["message"], {
                [styles["message-selected"]]: props.selection.has(m.id!),
              })}
              key={id}
            >
              <div className={styles["avatar"]}>
                {m.role === "user" ? (
                  <div className={styles["empty-avatar"]} />
                ) : (
                  <MaskAvatar
                    avatar={props.mask.avatar}
                    model={m.model || props.mask.modelConfig.model}
                  />
                )}
              </div>
              <div className={styles["body"]}>
                <div className={styles["date"]}>
                  {m.role === "user"
                    ? Locale.Export.MessageFromYou
                    : copy.assistant}{" "}
                  · {new Date(m.date).toLocaleString()}
                </div>
                <div className={clsx(styles["content"], "one-line")}>
                  {getMessageTextContent(m).slice(0, 160)}
                </div>
              </div>

              <div className={styles["checkbox"]}>
                <input
                  type="checkbox"
                  aria-label={getMessageTextContent(m)}
                  checked={isSelected}
                  onChange={() => {
                    const range = getRangeForClick(i);
                    props.updateSelection((selection) => {
                      if (range) {
                        const [start, end] = range;
                        for (let index = start; index <= end; index += 1) {
                          if (messages[index])
                            selection.add(messages[index].id!);
                        }
                        return;
                      }

                      selection.has(id)
                        ? selection.delete(id)
                        : selection.add(id);
                    });
                  }}
                />
              </div>
            </label>
          );
        })}
      </div>
    </div>
  );
}
