import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Path } from "../constant";
import Locale from "../locales";
import { getClientConfig } from "../config/client";
import { IconButton } from "./button";
import styles from "./settings.module.scss";

const groups = Locale.Settings.Sections;
const categories = [
  ["general", groups.General],
  ["dialog", groups.Chat],
  ["data", groups.Data],
  ["model", groups.Model],
  ["advanced", groups.Advanced],
] as const;

function jumpTo(target: HTMLElement | null) {
  const scroller = target?.closest<HTMLElement>("[data-settings-scroll]");
  if (!target || !scroller) return;
  const details = target.closest("details");
  if (details) details.open = true;
  target.focus({ preventScroll: true });
  // scrollIntoView also moves overflow-hidden ancestors, including the
  // mobile app shell. Only the list below the navigation owns this scroll.
  const rect = target.getBoundingClientRect();
  const relativeTop = rect.top - scroller.getBoundingClientRect().top;
  const inset = target.matches("section")
    ? parseFloat(getComputedStyle(scroller).paddingTop) || 0
    : Math.max(0, (scroller.clientHeight - rect.height) / 2);
  scroller.scrollTop += relativeTop - inset;
}

// Search only exposed labels. Never index field values, secrets or drafts.
function getMatches(query: string) {
  const matches = new Map<string, HTMLElement>();
  for (const [key, group] of categories) {
    const section = document.getElementById("settings-section-" + key);
    if (!section) continue;
    if ((group.Title + " " + group.Description).toLowerCase().includes(query))
      matches.set(group.Title, section);
    section
      .querySelectorAll<HTMLElement>(
        "input[aria-label],textarea[aria-label],select[aria-label],button[aria-label],summary",
      )
      .forEach((control) => {
        const name =
          control.getAttribute("aria-label") || control.textContent?.trim();
        if (
          name &&
          (
            name +
            (name === Locale.Settings.Tools ? " MCP " + Locale.Plugin.Name : "")
          )
            .toLowerCase()
            .includes(query) &&
          !matches.has(name)
        ) {
          matches.set(name, control);
        }
      });
  }
  return Array.from(matches);
}

export function SettingsNavigator() {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const matches = needle ? getMatches(needle) : [];
  const select = (target: HTMLElement | null) => {
    setQuery("");
    requestAnimationFrame(() => jumpTo(target));
  };
  return (
    <nav
      aria-label={Locale.Settings.Navigate}
      className={styles["settings-navigation"]}
    >
      <input
        type="search"
        aria-label={Locale.Settings.Find}
        placeholder={Locale.Settings.Find}
        value={query}
        onChange={(event) => setQuery(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && query) {
            event.preventDefault();
            event.stopPropagation();
            setQuery("");
          } else if (
            event.key === "Enter" &&
            matches.length &&
            !event.nativeEvent.isComposing
          ) {
            select(matches[0][1]);
          }
        }}
      />
      {needle ? (
        <div className={styles["settings-matches"]}>
          {!matches.length && (
            <span role="status">{Locale.Settings.FindEmpty}</span>
          )}
          {matches.map(([name, target]) => (
            <button key={name} type="button" onClick={() => select(target)}>
              {name}
            </button>
          ))}
        </div>
      ) : (
        <div className={styles["settings-categories"]}>
          {categories.map(([key, group]) => (
            <button
              key={key}
              type="button"
              onClick={() =>
                select(document.getElementById("settings-section-" + key))
              }
            >
              {group.Title}
            </button>
          ))}
        </div>
      )}
    </nav>
  );
}

export function ExtensionLinks() {
  const navigate = useNavigate();
  const [expanded, setExpanded] = useState(false);
  const [access, setAccess] = useState<
    "loading" | "allowed" | "denied" | "disabled" | "failed"
  >("loading");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!expanded || getClientConfig()?.isApp) return;
    let active = true;
    setAccess("loading");
    import("../mcp/actions")
      .then((api) => api.getMcpManagementAccess())
      .then((result) => {
        if (active) setAccess(result);
      })
      .catch(() => {
        if (active) setAccess("failed");
      });
    return () => {
      active = false;
    };
  }, [expanded, attempt]);
  const copy = Locale.Mcp.Market;
  return (
    <details
      className={styles["settings-extensions"]}
      onToggle={(e) => setExpanded(e.currentTarget.open)}
    >
      <summary>{Locale.Settings.Tools}</summary>
      <p>{Locale.Settings.ToolsHint}</p>
      <div>
        <IconButton
          bordered
          text={Locale.Plugin.Name}
          onClick={() => navigate(Path.Plugins)}
        />
        {!getClientConfig()?.isApp &&
          expanded &&
          (access === "allowed" ? (
            <IconButton
              bordered
              text={copy.Title}
              onClick={() => navigate(Path.McpMarket)}
            />
          ) : (
            <span role="status">
              {access === "loading"
                ? copy.Loading
                : access === "disabled"
                ? copy.Disabled
                : access === "denied"
                ? copy.Denied
                : copy.Errors.InitFailed}
              {access === "failed" && (
                <IconButton
                  text={Locale.Startup.Retry}
                  onClick={() => setAttempt((n) => n + 1)}
                />
              )}
            </span>
          ))}
      </div>
    </details>
  );
}
