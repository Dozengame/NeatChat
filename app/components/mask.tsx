import { IconButton } from "./button";
import { ErrorBoundary } from "./error";

import styles from "./mask.module.scss";

import DownloadIcon from "../icons/download.svg";
import UploadIcon from "../icons/upload.svg";
import EditIcon from "../icons/edit.svg";
import AddIcon from "../icons/add.svg";
import CloseIcon from "../icons/close.svg";
import DeleteIcon from "../icons/delete.svg";
import EyeIcon from "../icons/eye.svg";
import CopyIcon from "../icons/copy.svg";
import DragIcon from "../icons/drag.svg";

import {
  DEFAULT_MASK_AVATAR,
  MASK_LANGUAGE_FILTER_ALL,
  MASK_LANGUAGE_FILTER_APP,
  Mask,
  resolveMaskLanguageFilter,
  useMaskStore,
} from "../store/mask";
import { ChatMessage, createMessage, useChatStore } from "../store/chat";
import { ModelConfig, ModelType, useAppConfig } from "../store/config";
import { MultimodalContent, ROLES } from "../client/types";
import { Input, List, ListItem, Modal, Popover, Select } from "./ui-lib";
import { showConfirm, showToast } from "./ui-lib-actions";
import { AvatarPicker } from "./emoji";
import { Avatar } from "./avatar";
import Locale, { AllLangs, ALL_LANG_OPTIONS, getLang, Lang } from "../locales";
import { useNavigate } from "react-router-dom";

import chatStyle from "./chat.module.scss";
import { useState } from "react";
import {
  copyToClipboard,
  downloadAs,
  getMessageImages,
  readFromFile,
} from "../utils";
import { Updater } from "../typing";
import { ModelConfigList } from "./model-config";
import { FileName, Path } from "../constant";
import { BUILTIN_MASK_STORE } from "../masks";
import {
  DragDropContext,
  Droppable,
  Draggable,
  OnDragEndResponder,
} from "@hello-pangea/dnd";
import { getMessageTextContent } from "../utils";
import clsx from "clsx";
import { createConfigFieldMeta } from "../utils/public-app-config";

// drag and drop helper function
function reorder<T>(list: T[], startIndex: number, endIndex: number): T[] {
  const result = [...list];
  const [removed] = result.splice(startIndex, 1);
  result.splice(endIndex, 0, removed);
  return result;
}

export function MaskAvatar(props: { avatar: string; model?: ModelType }) {
  return props.avatar !== DEFAULT_MASK_AVATAR ? (
    <Avatar avatar={props.avatar} />
  ) : (
    <Avatar model={props.model} />
  );
}

export function MaskConfig(props: {
  mask: Mask;
  updateMask: Updater<Mask>;
  extraListItems?: JSX.Element;
  readonly?: boolean;
  shouldSyncFromGlobal?: boolean;
}) {
  const [showPicker, setShowPicker] = useState(false);

  const updateConfig = (updater: (config: ModelConfig) => void) => {
    if (props.readonly) return;

    const config = { ...props.mask.modelConfig };
    updater(config);
    props.updateMask((mask) => {
      mask.modelConfig = config;
      // if user changed current session mask, it will disable auto sync
      mask.syncGlobalConfig = false;
    });
  };
  const markModelConfigOverride = (fields: string[]) => {
    props.updateMask((mask) => {
      mask.modelConfigMeta = { ...(mask.modelConfigMeta ?? {}) };
      fields.forEach((field) => {
        mask.modelConfigMeta![field] = createConfigFieldMeta({
          source: "conversation_override",
          publicConfig: globalConfig.serverConfigSnapshot,
        });
      });
    });
  };
  const clearModelConfigOverride = (fields: string[]) => {
    props.updateMask((mask) => {
      mask.modelConfigMeta = { ...(mask.modelConfigMeta ?? {}) };
      fields.forEach((field) => delete mask.modelConfigMeta![field]);
    });
  };

  const copyMaskLink = () => {
    const maskLink = `${location.protocol}//${location.host}/#${Path.NewChat}?mask=${props.mask.id}`;
    copyToClipboard(maskLink);
  };

  const globalConfig = useAppConfig();

  return (
    <>
      <ContextPrompts
        context={props.mask.context}
        updateContext={(updater) => {
          const context = props.mask.context.slice();
          updater(context);
          props.updateMask((mask) => (mask.context = context));
        }}
      />

      <List>
        <ListItem title={Locale.Mask.Config.Avatar}>
          <Popover
            content={
              <AvatarPicker
                onEmojiClick={(emoji) => {
                  props.updateMask((mask) => (mask.avatar = emoji));
                  setShowPicker(false);
                }}
              ></AvatarPicker>
            }
            open={showPicker}
            onClose={() => setShowPicker(false)}
          >
            <button
              type="button"
              aria-label={Locale.Mask.Config.Avatar}
              onClick={() => setShowPicker(true)}
              style={{
                background: "none",
                border: 0,
                cursor: "pointer",
                padding: 0,
              }}
            >
              <MaskAvatar
                avatar={props.mask.avatar}
                model={props.mask.modelConfig.model}
              />
            </button>
          </Popover>
        </ListItem>
        <ListItem title={Locale.Mask.Config.Name}>
          <input
            aria-label={Locale.Mask.Config.Name}
            type="text"
            value={props.mask.name}
            onChange={(e) =>
              props.updateMask((mask) => {
                mask.name = e.currentTarget.value;
              })
            }
          ></input>
        </ListItem>
        <ListItem
          title={Locale.Mask.Config.HideContext.Title}
          subTitle={Locale.Mask.Config.HideContext.SubTitle}
        >
          <input
            aria-label={Locale.Mask.Config.HideContext.Title}
            type="checkbox"
            checked={props.mask.hideContext}
            onChange={(e) => {
              props.updateMask((mask) => {
                mask.hideContext = e.currentTarget.checked;
              });
            }}
          ></input>
        </ListItem>

        {globalConfig.enableArtifacts && (
          <ListItem
            title={Locale.Mask.Config.Artifacts.Title}
            subTitle={Locale.Mask.Config.Artifacts.SubTitle}
          >
            <input
              aria-label={Locale.Mask.Config.Artifacts.Title}
              type="checkbox"
              checked={props.mask.enableArtifacts !== false}
              onChange={(e) => {
                props.updateMask((mask) => {
                  mask.enableArtifacts = e.currentTarget.checked;
                });
              }}
            ></input>
          </ListItem>
        )}
        {globalConfig.enableCodeFold && (
          <ListItem
            title={Locale.Mask.Config.CodeFold.Title}
            subTitle={Locale.Mask.Config.CodeFold.SubTitle}
          >
            <input
              aria-label={Locale.Mask.Config.CodeFold.Title}
              type="checkbox"
              checked={props.mask.enableCodeFold !== false}
              onChange={(e) => {
                props.updateMask((mask) => {
                  mask.enableCodeFold = e.currentTarget.checked;
                });
              }}
            ></input>
          </ListItem>
        )}

        {!props.shouldSyncFromGlobal ? (
          <ListItem
            title={Locale.Mask.Config.Share.Title}
            subTitle={Locale.Mask.Config.Share.SubTitle}
          >
            <IconButton
              aria={Locale.Mask.Config.Share.Title}
              icon={<CopyIcon />}
              text={Locale.Mask.Config.Share.Action}
              onClick={copyMaskLink}
            />
          </ListItem>
        ) : null}

        {props.shouldSyncFromGlobal ? (
          <ListItem
            title={Locale.Mask.Config.Sync.Title}
            subTitle={Locale.Mask.Config.Sync.SubTitle}
          >
            <input
              aria-label={Locale.Mask.Config.Sync.Title}
              type="checkbox"
              checked={props.mask.syncGlobalConfig}
              onChange={async (e) => {
                const checked = e.currentTarget.checked;
                if (
                  checked &&
                  (await showConfirm(Locale.Mask.Config.Sync.Confirm))
                ) {
                  props.updateMask((mask) => {
                    mask.syncGlobalConfig = checked;
                    mask.modelConfig = { ...globalConfig.modelConfig };
                    mask.modelConfigMeta = {
                      ...(globalConfig.modelConfigMeta ?? {}),
                    };
                  });
                } else if (!checked) {
                  props.updateMask((mask) => {
                    mask.syncGlobalConfig = checked;
                  });
                }
              }}
            ></input>
          </ListItem>
        ) : null}
      </List>

      <List>
        <ModelConfigList
          modelConfig={{ ...props.mask.modelConfig }}
          modelConfigMeta={props.mask.modelConfigMeta}
          markOverride={markModelConfigOverride}
          clearOverride={clearModelConfigOverride}
          updateConfig={updateConfig}
        />
        {props.extraListItems}
      </List>
    </>
  );
}

function ContextPromptItem(props: {
  index: number;
  prompt: ChatMessage;
  update: (prompt: ChatMessage) => void;
  remove: () => void;
}) {
  const [focusingInput, setFocusingInput] = useState(false);

  return (
    <div className={chatStyle["context-prompt-row"]}>
      {!focusingInput && (
        <>
          <div className={chatStyle["context-drag"]}>
            <DragIcon />
          </div>
          <Select
            value={props.prompt.role}
            className={chatStyle["context-role"]}
            onChange={(e) =>
              props.update({
                ...props.prompt,
                role: e.target.value as any,
              })
            }
          >
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </Select>
        </>
      )}
      <Input
        value={getMessageTextContent(props.prompt)}
        type="text"
        className={chatStyle["context-content"]}
        rows={focusingInput ? 5 : 1}
        onFocus={() => setFocusingInput(true)}
        onBlur={() => {
          setFocusingInput(false);
          // If the selection is not removed when the user loses focus, some
          // extensions like "Translate" will always display a floating bar
          window?.getSelection()?.removeAllRanges();
        }}
        onInput={(e) =>
          props.update({
            ...props.prompt,
            content: e.currentTarget.value as any,
          })
        }
      />
      {!focusingInput && (
        <IconButton
          icon={<DeleteIcon />}
          className={chatStyle["context-delete-button"]}
          onClick={() => props.remove()}
          bordered
        />
      )}
    </div>
  );
}

export function ContextPrompts(props: {
  context: ChatMessage[];
  updateContext: (updater: (context: ChatMessage[]) => void) => void;
}) {
  const context = props.context;

  const addContextPrompt = (prompt: ChatMessage, i: number) => {
    props.updateContext((context) => context.splice(i, 0, prompt));
  };
  const addEmptyContextPrompt = (index: number) => {
    addContextPrompt(
      createMessage({
        role: "user",
        content: "",
        date: new Date().toLocaleString(),
      }),
      index,
    );
  };

  const removeContextPrompt = (i: number) => {
    props.updateContext((context) => context.splice(i, 1));
  };

  const updateContextPrompt = (i: number, prompt: ChatMessage) => {
    props.updateContext((context) => {
      const images = getMessageImages(context[i]);
      context[i] = prompt;
      if (images.length > 0) {
        const text = getMessageTextContent(context[i]);
        const newContext: MultimodalContent[] = [{ type: "text", text }];
        for (const img of images) {
          newContext.push({ type: "image_url", image_url: { url: img } });
        }
        context[i].content = newContext;
      }
    });
  };

  const onDragEnd: OnDragEndResponder = (result) => {
    if (!result.destination) {
      return;
    }
    const newContext = reorder(
      context,
      result.source.index,
      result.destination.index,
    );
    props.updateContext((context) => {
      context.splice(0, context.length, ...newContext);
    });
  };

  return (
    <>
      <div className={chatStyle["context-prompt"]} style={{ marginBottom: 20 }}>
        <DragDropContext onDragEnd={onDragEnd}>
          <Droppable droppableId="context-prompt-list">
            {(provided) => (
              <div ref={provided.innerRef} {...provided.droppableProps}>
                {context.map((c, i) => (
                  <Draggable
                    draggableId={c.id || i.toString()}
                    index={i}
                    key={c.id}
                  >
                    {(provided) => (
                      <div
                        ref={provided.innerRef}
                        {...provided.draggableProps}
                        {...provided.dragHandleProps}
                      >
                        <ContextPromptItem
                          index={i}
                          prompt={c}
                          update={(prompt) => updateContextPrompt(i, prompt)}
                          remove={() => removeContextPrompt(i)}
                        />
                        <button
                          type="button"
                          className={chatStyle["context-prompt-insert"]}
                          onClick={() => addEmptyContextPrompt(i + 1)}
                        >
                          <AddIcon />
                        </button>
                      </div>
                    )}
                  </Draggable>
                ))}
                {provided.placeholder}
              </div>
            )}
          </Droppable>
        </DragDropContext>

        {props.context.length === 0 && (
          <div className={chatStyle["context-prompt-row"]}>
            <IconButton
              icon={<AddIcon />}
              text={Locale.Context.Add}
              bordered
              className={chatStyle["context-prompt-button"]}
              onClick={() =>
                addContextPrompt(
                  createMessage({
                    role: "user",
                    content: "",
                    date: "",
                  }),
                  props.context.length,
                )
              }
            />
          </div>
        )}
      </div>
    </>
  );
}

export function isValidRolePreset(value: unknown): value is Partial<Mask> {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<Mask>;
  if (typeof item.name !== "string" || !item.name.trim()) return false;
  if (item.lang !== undefined && !AllLangs.includes(item.lang)) return false;
  if (
    item.modelConfig !== undefined &&
    (!item.modelConfig || typeof item.modelConfig.model !== "string")
  )
    return false;
  return (
    item.context === undefined ||
    (Array.isArray(item.context) &&
      item.context.every(
        (message) =>
          message &&
          ROLES.some((role) => role === message.role) &&
          (typeof message.content === "string" ||
            (Array.isArray(message.content) &&
              message.content.every(
                (part) =>
                  (part?.type === "text" && typeof part.text === "string") ||
                  (part?.type === "image_url" &&
                    typeof part.image_url?.url === "string"),
              ))),
      ))
  );
}

export function MaskPage() {
  const navigate = useNavigate();

  const maskStore = useMaskStore();
  const chatStore = useChatStore();

  const filterLang = resolveMaskLanguageFilter(maskStore);
  const filterValue =
    maskStore.languageFilterMode === "app"
      ? MASK_LANGUAGE_FILTER_APP
      : maskStore.languageFilterMode === "all"
      ? MASK_LANGUAGE_FILTER_ALL
      : filterLang ?? getLang();

  const [category, setCategory] = useState<"all" | "mine" | "builtin">("all");
  const allMasks = maskStore
    .getAll()
    .filter((m) => !filterLang || m.lang === filterLang)
    .filter(
      (m) => category === "all" || (category === "builtin") === !!m.builtin,
    );

  const [searchText, setSearchText] = useState("");
  const normalizedSearchText = searchText.trim().toLowerCase();
  const masks = normalizedSearchText
    ? allMasks.filter((mask) =>
        mask.name.toLowerCase().includes(normalizedSearchText),
      )
    : allMasks;

  const onSearch = (text: string) => {
    setSearchText(text);
  };
  const clearSearch = () => onSearch("");

  const [editingMaskId, setEditingMaskId] = useState<string | undefined>();
  const editingMask =
    maskStore.get(editingMaskId) ?? BUILTIN_MASK_STORE.get(editingMaskId);
  const closeMaskModal = () => setEditingMaskId(undefined);

  const downloadAll = () => {
    downloadAs(JSON.stringify(Object.values(maskStore.masks)), FileName.Masks);
  };

  const importFromFile = async () => {
    try {
      const parsed = JSON.parse(await readFromFile());
      const candidates = Array.isArray(parsed) ? parsed : [parsed];
      if (!candidates.length || !candidates.every(isValidRolePreset)) {
        showToast(Locale.Mask.Page.ImportError);
        return;
      }
      candidates.forEach((item) => maskStore.create(item));
      setCategory("mine");
      clearSearch();
      showToast(Locale.Mask.Page.Imported(candidates.length));
    } catch {
      showToast(Locale.Mask.Page.ImportError);
    }
  };

  return (
    <ErrorBoundary>
      <div className={styles["mask-page"]}>
        <div className="window-header">
          <div className="window-header-title">
            <div className="window-header-main-title">
              {Locale.Mask.Page.Title}
            </div>
            <div className="window-header-sub-title">
              {Locale.Mask.Page.SubTitle(allMasks.length)}
            </div>
          </div>

          <div className="window-actions">
            <div className="window-action-button">
              <IconButton
                icon={<DownloadIcon />}
                bordered
                onClick={downloadAll}
                text={Locale.UI.Export}
                aria={Locale.Mask.Page.ExportMine}
                title={Locale.Mask.Page.ExportMine}
                disabled={!Object.keys(maskStore.masks).length}
              />
            </div>
            <div className="window-action-button">
              <IconButton
                icon={<UploadIcon />}
                text={Locale.UI.Import}
                aria={Locale.UI.Import}
                bordered
                onClick={() => importFromFile()}
              />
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

        <div className={clsx(styles["mask-page-body"], styles["mask-presets"])}>
          <p className={styles["mask-guide"]}>{Locale.Mask.Page.Guide}</p>
          <div
            className={styles["mask-categories"]}
            role="group"
            aria-label={Locale.Mask.Page.Category}
          >
            {(["all", "mine", "builtin"] as const).map((key) => (
              <button
                type="button"
                key={key}
                aria-pressed={category === key}
                onClick={() => setCategory(key)}
              >
                {key === "all"
                  ? Locale.Mask.Page.All
                  : key === "mine"
                  ? Locale.Mask.Page.Mine
                  : Locale.Mask.Page.Builtin}
              </button>
            ))}
          </div>
          <div className={styles["mask-filter"]}>
            <div className={styles["mask-search-box"]}>
              <input
                type="text"
                aria-label={Locale.Mask.Page.Search}
                className={styles["search-bar"]}
                placeholder={Locale.Mask.Page.Search}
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
            <Select
              className={styles["mask-filter-lang"]}
              value={filterValue}
              aria-label={Locale.Settings.Lang.Name}
              onChange={(e) => {
                const value = e.currentTarget.value;
                if (value === MASK_LANGUAGE_FILTER_APP) {
                  maskStore.followAppLanguage();
                } else if (value === MASK_LANGUAGE_FILTER_ALL) {
                  maskStore.setLanguage(undefined);
                } else {
                  maskStore.setLanguage(value as Lang);
                }
              }}
            >
              <option key="app" value={MASK_LANGUAGE_FILTER_APP}>
                {Locale.Settings.Lang.FollowApp}
              </option>
              <option key="all" value={MASK_LANGUAGE_FILTER_ALL}>
                {Locale.Settings.Lang.All}
              </option>
              {AllLangs.map((lang) => (
                <option value={lang} key={lang}>
                  {ALL_LANG_OPTIONS[lang]}
                </option>
              ))}
            </Select>

            <IconButton
              className={styles["mask-create"]}
              icon={<AddIcon />}
              text={Locale.Mask.Page.Create}
              bordered
              onClick={() => {
                setCategory("mine");
                clearSearch();
                const createdMask = maskStore.create();
                setEditingMaskId(createdMask.id);
              }}
            />
          </div>

          <div>
            {masks.length === 0 && (
              <div className={styles["mask-empty"]}>
                {Locale.Mask.Page.NoResult}
              </div>
            )}
            {masks.map((m) => (
              <div className={styles["mask-item"]} key={m.id}>
                <div className={styles["mask-header"]}>
                  <div className={styles["mask-icon"]}>
                    <MaskAvatar avatar={m.avatar} model={m.modelConfig.model} />
                  </div>
                  <div className={styles["mask-title"]}>
                    <div className={styles["mask-name"]}>{m.name}</div>
                    <div className={clsx(styles["mask-info"], "one-line")}>
                      {`${Locale.Mask.Item.Info(m.context.length)} / ${
                        ALL_LANG_OPTIONS[m.lang]
                      } / ${m.modelConfig.model}`}
                    </div>
                  </div>
                </div>
                <div className={styles["mask-actions"]}>
                  <IconButton
                    className={styles["mask-action"]}
                    icon={<AddIcon />}
                    text={Locale.Mask.Item.Chat}
                    onClick={() => {
                      chatStore.newSession(m);
                      navigate(Path.Chat);
                    }}
                  />
                  {m.builtin ? (
                    <IconButton
                      className={styles["mask-action"]}
                      icon={<EyeIcon />}
                      text={Locale.Mask.Item.View}
                      onClick={() => setEditingMaskId(m.id)}
                    />
                  ) : (
                    <IconButton
                      className={styles["mask-action"]}
                      icon={<EditIcon />}
                      text={Locale.Mask.Item.Edit}
                      onClick={() => setEditingMaskId(m.id)}
                    />
                  )}
                  {!m.builtin && (
                    <IconButton
                      className={styles["mask-action"]}
                      icon={<DeleteIcon />}
                      text={Locale.Mask.Item.Delete}
                      onClick={async () => {
                        if (await showConfirm(Locale.Mask.Item.DeleteConfirm)) {
                          maskStore.delete(m.id);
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

      {editingMask && (
        <div className="modal-mask">
          <Modal
            title={Locale.Mask.EditModal.Title(editingMask?.builtin)}
            onClose={closeMaskModal}
            actions={[
              <IconButton
                icon={<DownloadIcon />}
                text={Locale.Mask.EditModal.Download}
                key="export"
                bordered
                onClick={() =>
                  downloadAs(
                    JSON.stringify(editingMask),
                    `${editingMask.name}.json`,
                  )
                }
              />,
              <IconButton
                key="copy"
                icon={<CopyIcon />}
                bordered
                text={Locale.Mask.EditModal.Clone}
                onClick={() => {
                  const created = maskStore.create(editingMask);
                  setCategory("mine");
                  clearSearch();
                  setEditingMaskId(created.id);
                }}
              />,
            ]}
          >
            <MaskConfig
              mask={editingMask}
              updateMask={(updater) =>
                maskStore.updateMask(editingMaskId!, updater)
              }
              readonly={editingMask.builtin}
            />
          </Modal>
        </div>
      )}
    </ErrorBoundary>
  );
}
