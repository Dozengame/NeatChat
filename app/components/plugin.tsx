import { useEffect, useRef, useState } from "react";
import OpenAPIClientAxios, {
  type Document as ApiDefinition,
} from "openapi-client-axios";
import yaml from "js-yaml";
import { PLUGINS_REPO_URL } from "../constant";
import { IconButton } from "./button";
import { ErrorBoundary } from "./error";

import styles from "./mask.module.scss";
import pluginStyles from "./plugin.module.scss";

import EditIcon from "../icons/edit.svg";
import AddIcon from "../icons/add.svg";
import CloseIcon from "../icons/close.svg";
import DeleteIcon from "../icons/delete.svg";
import ConfirmIcon from "../icons/confirm.svg";
import ReloadIcon from "../icons/reload.svg";
import GithubIcon from "../icons/github.svg";

import {
  createEmptyPlugin,
  usePluginStore,
  FunctionToolService,
} from "../store/plugin";
import { PasswordInput, List, ListItem, Modal } from "./ui-lib";
import { showConfirm, showToast } from "./ui-lib-actions";
import Locale from "../locales";
import { useNavigate } from "react-router-dom";
import clsx from "clsx";

function isApiDefinition(value: unknown): value is ApiDefinition {
  if (!value || typeof value !== "object") return false;
  return (
    "openapi" in value &&
    typeof value.openapi === "string" &&
    value.openapi.startsWith("3.") &&
    "paths" in value &&
    !!value.paths &&
    typeof value.paths === "object" &&
    "info" in value &&
    !!value.info &&
    typeof value.info === "object" &&
    "title" in value.info &&
    typeof value.info.title === "string" &&
    "version" in value.info &&
    typeof value.info.version === "string"
  );
}

export function PluginPage() {
  return usePluginPageView();
}

function usePluginPageView() {
  const navigate = useNavigate();
  const pluginStore = usePluginStore();

  const allPlugins = pluginStore.getAll();
  const [searchText, onSearch] = useState("");
  const plugins = allPlugins.filter((item) =>
    item.title.toLowerCase().includes(searchText.trim().toLowerCase()),
  );
  const clearSearch = () => onSearch("");
  const [draft, setDraft] = useState<ReturnType<typeof createEmptyPlugin>>();
  const [editingPluginId, setEditingPluginId] = useState<string | undefined>();
  const editingPlugin = draft ?? pluginStore.get(editingPluginId);
  const editingPluginTool = FunctionToolService.get(editingPlugin?.id);
  const editingPluginTools = editingPluginTool?.tools ?? [];
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController>();
  const loadUrlRef = useRef("");
  useEffect(() => () => request.current?.abort(), []);
  const closePluginModal = () => {
    request.current?.abort();
    loadUrlRef.current = "";
    setLoading(false);
    setError("");
    setDraft(undefined);
    setEditingPluginId(undefined);
  };

  function saveDefinition(content: string) {
    if (!editingPlugin || editingPlugin.builtin) return;
    if (editingPlugin.content === content) {
      setError("");
      return;
    }
    try {
      const definition = yaml.load(content);
      if (!isApiDefinition(definition)) throw new Error();
      const api = new OpenAPIClientAxios({ definition });
      api.initSync();
      const { title, version } = api.definition.info;
      if (!title || !version || !api.getOperations().length) throw new Error();
      const plugin = { ...editingPlugin, content, title, version };
      // A changed schema may redirect requests. Credentials need to be re-entered.
      if (plugin.authToken) {
        plugin.authToken = "";
        showToast(Locale.Plugin.Reenter);
      }
      FunctionToolService.add(plugin, true);
      if (draft) {
        const createdPlugin = pluginStore.create(plugin);
        setDraft(undefined);
        setEditingPluginId(createdPlugin.id);
      } else {
        pluginStore.updatePlugin(editingPlugin.id, (item) =>
          Object.assign(item, plugin),
        );
      }
      setError("");
      showToast(Locale.Plugin.Saved);
    } catch {
      setError(Locale.Plugin.EditModal.Error);
    }
  }

  const onChangePlugin = (event: React.FocusEvent<HTMLElement>) => {
    saveDefinition(event.currentTarget.innerText);
  };
  const pluginContentPreview = (
    <div
      className={clsx("markdown-body", pluginStyles["plugin-content"])}
      dir="auto"
    >
      <pre>
        {editingPlugin?.builtin || loading ? (
          <code>{editingPlugin?.content}</code>
        ) : (
          <code
            contentEditable={true}
            suppressContentEditableWarning
            role="textbox"
            aria-label={Locale.Plugin.EditModal.Content}
            aria-multiline="true"
            onBlur={onChangePlugin}
            onPaste={(event) => {
              event.preventDefault();
              document.execCommand(
                "insertText",
                false,
                event.clipboardData.getData("text/plain"),
              );
            }}
          >
            {editingPlugin?.content || "\n"}
          </code>
        )}
      </pre>
    </div>
  );

  const loadFromUrl = async (value: string) => {
    if (loading || !editingPlugin || editingPlugin.builtin) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError("");
    try {
      const url = new URL(value.trim());
      if (
        !["http:", "https:"].includes(url.protocol) ||
        url.username ||
        url.password
      )
        throw new Error();
      const options = {
        signal: controller.signal,
        credentials: "omit" as const,
      };
      let response: Response;
      try {
        response = await fetch(url, options);
      } catch {
        if (controller.signal.aborted) return;
        response = await fetch("/api/proxy" + url.pathname + url.search, {
          signal: controller.signal,
          headers: { "X-Base-URL": url.origin },
        });
      }
      if (!response.ok) throw new Error();
      const content = await response.text();
      if (!controller.signal.aborted) saveDefinition(content);
    } catch {
      if (!controller.signal.aborted) setError(Locale.Plugin.LoadFailed);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  };

  return (
    <ErrorBoundary>
      <div className={styles["mask-page"]}>
        <div className="window-header">
          <div className="window-header-title">
            <div className="window-header-main-title">
              {Locale.Plugin.Page.Title}
            </div>
            <div className="window-header-sub-title">
              {Locale.Plugin.Page.SubTitle(plugins.length)}
            </div>
          </div>

          <div className="window-actions">
            <div className="window-action-button">
              <a
                href={PLUGINS_REPO_URL}
                target="_blank"
                rel="noopener noreferrer"
              >
                <IconButton
                  icon={<GithubIcon />}
                  bordered
                  aria={Locale.Plugin.Page.Title}
                />
              </a>
            </div>
            <div className="window-action-button">
              <IconButton
                icon={<CloseIcon />}
                bordered
                aria={Locale.UI.Close}
                onClick={() => navigate(-1)}
              />
            </div>
          </div>
        </div>

        <div className={styles["mask-page-body"]}>
          <div className={styles["mask-filter"]}>
            <div className={styles["mask-search-box"]}>
              <input
                type="text"
                aria-label={Locale.Plugin.Page.Search}
                className={styles["search-bar"]}
                placeholder={Locale.Plugin.Page.Search}
                value={searchText}
                onChange={(e) => onSearch(e.currentTarget.value)}
              />
              {searchText.length > 0 && (
                <button
                  type="button"
                  className={styles["mask-search-clear"]}
                  aria-label={Locale.UI.Clear}
                  title={Locale.UI.Clear}
                  onClick={clearSearch}
                >
                  <CloseIcon />
                </button>
              )}
            </div>

            <IconButton
              className={styles["mask-create"]}
              icon={<AddIcon />}
              text={Locale.Plugin.Page.Create}
              bordered
              onClick={() => {
                setDraft(createEmptyPlugin());
              }}
            />
          </div>

          <div>
            {plugins.length == 0 && (
              <div className={styles["mask-empty"]}>
                <span>
                  {searchText.length > 0
                    ? Locale.Plugin.Page.NoResult
                    : Locale.Plugin.Page.Find}
                </span>
                <a
                  href={PLUGINS_REPO_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={styles["mask-empty-link"]}
                >
                  <IconButton icon={<GithubIcon />} bordered />
                </a>
              </div>
            )}
            {plugins.map((m) => (
              <div className={styles["mask-item"]} key={m.id}>
                <div className={styles["mask-header"]}>
                  <div className={styles["mask-icon"]}></div>
                  <div className={styles["mask-title"]}>
                    <div className={styles["mask-name"]}>
                      {m.title}@<small>{m.version}</small>
                    </div>
                    <div className={clsx(styles["mask-info"], "one-line")}>
                      {Locale.Plugin.Item.Info(
                        FunctionToolService.add(m).length,
                      )}
                    </div>
                  </div>
                </div>
                <div className={styles["mask-actions"]}>
                  <IconButton
                    className={styles["mask-action"]}
                    icon={<EditIcon />}
                    text={Locale.Plugin.Item.Edit}
                    onClick={() => setEditingPluginId(m.id)}
                  />
                  {!m.builtin && (
                    <IconButton
                      className={styles["mask-action"]}
                      icon={<DeleteIcon />}
                      text={Locale.Plugin.Item.Delete}
                      onClick={async () => {
                        if (
                          await showConfirm(Locale.Plugin.Item.DeleteConfirm)
                        ) {
                          pluginStore.delete(m.id);
                        }
                      }}
                    />
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {editingPlugin && (
        <div className="modal-mask">
          <Modal
            title={Locale.Plugin.EditModal.Title(editingPlugin?.builtin)}
            onClose={closePluginModal}
            actions={[
              <IconButton
                icon={<ConfirmIcon />}
                text={Locale.UI.Confirm}
                key="export"
                bordered
                disabled={!!error || loading || !!draft}
                onClick={closePluginModal}
              />,
            ]}
          >
            <div className={pluginStyles["plugin-edit-modal"]}>
              <p>{Locale.Plugin.Trust}</p>
              {loading && <p role="status">{Locale.Plugin.Loading}</p>}
              {error && <p role="alert">{error}</p>}
              {!draft && (
                <List>
                  <ListItem
                    className={pluginStyles["plugin-auth-row"]}
                    title={Locale.Plugin.EditModal.Auth}
                  >
                    <select
                      aria-label={Locale.Plugin.EditModal.Auth}
                      disabled={loading}
                      value={editingPlugin?.authType || ""}
                      onChange={(e) => {
                        pluginStore.updatePlugin(editingPlugin.id, (plugin) => {
                          plugin.authType = e.target.value;
                          if (!plugin.authType) plugin.authToken = "";
                        });
                      }}
                    >
                      <option value="">{Locale.Plugin.Auth.None}</option>
                      <option value="bearer">
                        {Locale.Plugin.Auth.Bearer}
                      </option>
                      <option value="basic">{Locale.Plugin.Auth.Basic}</option>
                      <option value="custom">
                        {Locale.Plugin.Auth.Custom}
                      </option>
                    </select>
                  </ListItem>
                  {["bearer", "basic", "custom"].includes(
                    editingPlugin.authType as string,
                  ) && (
                    <ListItem
                      className={pluginStyles["plugin-auth-row"]}
                      title={Locale.Plugin.Auth.Location}
                    >
                      <select
                        aria-label={Locale.Plugin.Auth.Location}
                        disabled={loading}
                        value={editingPlugin?.authLocation || "header"}
                        onChange={(e) => {
                          pluginStore.updatePlugin(
                            editingPlugin.id,
                            (plugin) => {
                              plugin.authLocation = e.target.value;
                            },
                          );
                        }}
                      >
                        <option value="header">
                          {Locale.Plugin.Auth.LocationHeader}
                        </option>
                        <option value="query">
                          {Locale.Plugin.Auth.LocationQuery}
                        </option>
                        <option value="body">
                          {Locale.Plugin.Auth.LocationBody}
                        </option>
                      </select>
                    </ListItem>
                  )}
                  {editingPlugin.authType == "custom" && (
                    <ListItem
                      className={pluginStyles["plugin-auth-row"]}
                      title={Locale.Plugin.Auth.CustomHeader}
                    >
                      <input
                        type="text"
                        aria-label={Locale.Plugin.Auth.CustomHeader}
                        disabled={loading}
                        value={editingPlugin?.authHeader || ""}
                        onChange={(e) => {
                          pluginStore.updatePlugin(
                            editingPlugin.id,
                            (plugin) => {
                              plugin.authHeader = e.target.value;
                            },
                          );
                        }}
                      ></input>
                    </ListItem>
                  )}
                  {["bearer", "basic", "custom"].includes(
                    editingPlugin.authType as string,
                  ) && (
                    <ListItem
                      className={pluginStyles["plugin-auth-row"]}
                      title={Locale.Plugin.Auth.Token}
                    >
                      <PasswordInput
                        aria={Locale.Plugin.Auth.Token}
                        type="text"
                        disabled={loading}
                        value={editingPlugin?.authToken || ""}
                        onChange={(e) => {
                          pluginStore.updatePlugin(
                            editingPlugin.id,
                            (plugin) => {
                              plugin.authToken = e.currentTarget.value;
                            },
                          );
                        }}
                      ></PasswordInput>
                    </ListItem>
                  )}
                </List>
              )}
              <List>
                {!editingPlugin.builtin && (
                  <ListItem
                    title={Locale.Plugin.EditModal.Content}
                    subTitle={Locale.Plugin.Hint}
                  >
                    <div className={pluginStyles["plugin-schema"]}>
                      <input
                        type="text"
                        disabled={loading}
                        placeholder="https://"
                        aria-label={Locale.Plugin.EditModal.Load}
                        onInput={(e) => {
                          loadUrlRef.current = e.currentTarget.value;
                        }}
                      ></input>
                      <IconButton
                        icon={<ReloadIcon />}
                        text={Locale.Plugin.EditModal.Load}
                        disabled={loading}
                        bordered
                        onClick={() => loadFromUrl(loadUrlRef.current)}
                      />
                    </div>
                  </ListItem>
                )}
                <ListItem subTitle={pluginContentPreview}></ListItem>
                <ListItem
                  className={pluginStyles["plugin-tools-preview"]}
                  title={Locale.Plugin.EditModal.Method}
                  subTitle={Locale.Plugin.Item.Info(editingPluginTools.length)}
                  vertical
                >
                  {editingPluginTools.length > 0 ? (
                    <div
                      className={pluginStyles["plugin-tools-list"]}
                      role="list"
                      aria-label={Locale.Plugin.EditModal.Method}
                    >
                      {editingPluginTools.map((tool, index) => (
                        <div
                          className={pluginStyles["plugin-tool-item"]}
                          key={tool?.function?.name ?? index}
                          role="listitem"
                        >
                          <div className={pluginStyles["plugin-tool-name"]}>
                            {tool?.function?.name}
                          </div>
                          {tool?.function?.description && (
                            <div
                              className={
                                pluginStyles["plugin-tool-description"]
                              }
                            >
                              {tool?.function?.description}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className={pluginStyles["plugin-tools-empty"]}>
                      {Locale.Plugin.EditModal.NoTools}
                    </div>
                  )}
                </ListItem>
              </List>
            </div>
          </Modal>
        </div>
      )}
    </ErrorBoundary>
  );
}
