/* eslint-disable @next/next/no-img-element */
import { type ChatMessage, useChatStore } from "../store/chat";
import { useAppConfig } from "../store/config";
import { REPO_URL } from "../constant";
import Locale from "../locales";
import { ConversationCopy as labels } from "../locales/conversations";
import {
  exportChoices,
  selectExportMessages,
  exportJson,
  exportMarkdown,
  shareText,
} from "./conversation-content";
import styles from "./exporter.module.scss";
import { List, ListItem, Modal, Select } from "./ui-lib";
import { showImageModal, showModal, showToast } from "./ui-lib-actions";
import { IconButton } from "./button";
import {
  copyToClipboard,
  downloadAs,
  getMessageImages,
  useMobileScreen,
} from "../utils";

import CopyIcon from "../icons/copy.svg";
import LoadingIcon from "../icons/three-dots.svg";
import ShareIcon from "../icons/share.svg";
import NeatIcon from "../icons/neat.svg";

import DownloadIcon from "../icons/download.svg";
import { useMemo, useRef, useState } from "react";
import { MessageSelector, useMessageSelector } from "./message-selector";
import { Markdown } from "./markdown";
import Image from "next/image";

import { toBlob, toPng } from "html-to-image";

import { getClientConfig } from "../config/client";
import { getClientApi } from "../client/api";
import { getMessageTextContent } from "../utils";
import clsx from "clsx";
import { shallow } from "zustand/shallow";
import { MaskAvatar } from "./mask";

const EXPORT_STEPS = [
  {
    name: Locale.Export.Steps.Select,
    value: "select",
  },
  {
    name: Locale.Export.Steps.Preview,
    value: "preview",
  },
];

const EXPORT_FORMATS = ["text", "image", "json"] as const;
type ExportFormat = (typeof EXPORT_FORMATS)[number];

export function ExportMessageModal(props: { onClose: () => void }) {
  return (
    <div className="modal-mask">
      <Modal title={Locale.Export.Title} onClose={props.onClose}>
        <div style={{ minHeight: "40vh" }}>
          <MessageExporter />
        </div>
      </Modal>
    </div>
  );
}

function useSteps(
  steps: Array<{
    name: string;
    value: string;
  }>,
) {
  const stepCount = steps.length;
  const [currentStepIndex, setCurrentStepIndex] = useState(0);
  const nextStep = () =>
    setCurrentStepIndex((currentStepIndex + 1) % stepCount);
  const prevStep = () =>
    setCurrentStepIndex((currentStepIndex - 1 + stepCount) % stepCount);

  return {
    currentStepIndex,
    setCurrentStepIndex,
    nextStep,
    prevStep,
    currentStep: steps[currentStepIndex],
  };
}

function Steps<
  T extends {
    name: string;
    value: string;
  }[],
>(props: {
  steps: T;
  canPreview: boolean;
  onStepChange?: (index: number) => void;
  index: number;
}) {
  const steps = props.steps;
  const stepCount = steps.length;

  return (
    <div className={styles["steps"]}>
      <div className={styles["steps-progress"]}>
        <div
          className={styles["steps-progress-inner"]}
          style={{
            width: `${((props.index + 1) / stepCount) * 100}%`,
          }}
        ></div>
      </div>
      <div className={styles["steps-inner"]}>
        {steps.map((step, i) => {
          return (
            <button
              type="button"
              key={step.value}
              aria-current={i === props.index ? "step" : undefined}
              disabled={i === 1 && !props.canPreview}
              className={clsx("clickable", styles["step"], {
                [styles["step-finished"]]: i <= props.index,
                [styles["step-current"]]: i === props.index,
              })}
              onClick={() => {
                props.onStepChange?.(i);
              }}
            >
              <span className={styles["step-index"]}>{i + 1}</span>
              <span className={styles["step-name"]}>{step.name}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function MessageExporter() {
  const { currentStep, setCurrentStepIndex, currentStepIndex } =
    useSteps(EXPORT_STEPS);

  const [exportConfig, setExportConfig] = useState({
    format: "image" as ExportFormat,
    includeContext: false,
  });

  function updateExportConfig(updater: (config: typeof exportConfig) => void) {
    const config = { ...exportConfig };
    updater(config);
    setExportConfig(config);
  }

  const source = useChatStore(
    (state) =>
      [state.currentSession(), state.messageProjectionRevision] as const,
    shallow,
  );
  const session = source[0];
  const choices = useMemo(() => exportChoices(source[0]), [source]);
  const { selection, updateSelection } = useMessageSelector(
    choices.messages.map((m) => m.id),
  );
  const selectedMessages = useMemo(
    () => selectExportMessages(choices, selection, exportConfig.includeContext),
    [choices, selection, exportConfig.includeContext],
  );
  const presetCount =
    exportConfig.includeContext && selectedMessages.length
      ? choices.presets.length
      : 0;
  const canPreview = selectedMessages.length > 0;
  function preview() {
    if (exportConfig.format === "text") {
      return (
        <MarkdownPreviewer messages={selectedMessages} topic={session.topic} />
      );
    } else if (exportConfig.format === "json") {
      return (
        <JsonPreviewer messages={selectedMessages} topic={session.topic} />
      );
    } else {
      return (
        <ImagePreviewer messages={selectedMessages} topic={session.topic} />
      );
    }
  }
  return (
    <>
      <Steps
        steps={EXPORT_STEPS}
        index={currentStepIndex}
        canPreview={canPreview}
        onStepChange={setCurrentStepIndex}
      />
      <div className={styles["scope"]} role="status">
        <strong>
          {labels.scope(
            selectedMessages.length - presetCount,
            choices.messages.length,
            presetCount,
          )}
        </strong>
        {session.clearContextIndex !== undefined && (
          <div>{labels.boundary}</div>
        )}
        <div>{labels.formatHelp[exportConfig.format]}</div>
        {!canPreview && choices.messages.length > 0 && (
          <div>{labels.selectFirst}</div>
        )}
      </div>
      <div
        className={styles["message-exporter-body"]}
        hidden={currentStep.value !== "select" && canPreview}
      >
        <List>
          <ListItem
            title={Locale.Export.Format.Title}
            subTitle={Locale.Export.Format.SubTitle}
          >
            <Select
              aria-label={Locale.Export.Format.Title}
              value={exportConfig.format}
              onChange={(e) =>
                updateExportConfig(
                  (config) =>
                    (config.format = e.currentTarget.value as ExportFormat),
                )
              }
            >
              {EXPORT_FORMATS.map((f) => (
                <option key={f} value={f}>
                  {labels.format[f]}
                </option>
              ))}
            </Select>
          </ListItem>
          {choices.presets.length > 0 && (
            <ListItem
              title={Locale.Export.IncludeContext.Title}
              subTitle={Locale.Export.IncludeContext.SubTitle}
            >
              <input
                type="checkbox"
                aria-label={Locale.Export.IncludeContext.Title}
                checked={exportConfig.includeContext}
                onChange={(e) => {
                  updateExportConfig(
                    (config) =>
                      (config.includeContext = e.currentTarget.checked),
                  );
                }}
              ></input>
            </ListItem>
          )}
        </List>
        <MessageSelector
          messages={choices.messages}
          mask={session.mask}
          selection={selection}
          updateSelection={updateSelection}
        />
      </div>
      {currentStep.value === "preview" && canPreview && (
        <div className={styles["message-exporter-body"]}>{preview()}</div>
      )}
    </>
  );
}

function PreviewActions(props: {
  download: () => void;
  copy: () => void;
  showCopy?: boolean;
  messages: ChatMessage[];
}) {
  const [loading, setLoading] = useState(false);
  const [review, setReview] = useState<ChatMessage[]>();
  const messages = useMemo(() => shareText(props.messages), [props.messages]);
  const provider = useAppConfig((state) => state.modelConfig.providerName);

  async function share() {
    if (!messages.length || loading || review !== messages) return;
    setLoading(true);
    try {
      const url = await getClientApi(provider).share(messages);
      if (!url) throw new Error("Missing share URL");
      showModal({
        title: Locale.Export.Share,
        children: (
          <input
            type="text"
            aria-label={Locale.Export.Share}
            value={url}
            style={{ width: "100%", maxWidth: "unset" }}
            readOnly
            onClick={(event) => event.currentTarget.select()}
          />
        ),
        actions: [
          <IconButton
            key="copy"
            icon={<CopyIcon />}
            text={Locale.Chat.Actions.Copy}
            onClick={() => copyToClipboard(url)}
          />,
        ],
      });
    } catch {
      showToast(labels.failed);
    } finally {
      setReview(undefined);
      setLoading(false);
    }
  }

  if (review === messages) {
    return (
      <div className={styles["share-review"]}>
        <p>{labels.confirmShare(messages.length)}</p>
        <div className={styles["share-entries"]}>
          {messages.map((message, index) => (
            <pre key={index}>{String(message.content)}</pre>
          ))}
        </div>
        <div className={styles["preview-actions"]}>
          <IconButton
            autoFocus
            text={Locale.UI.Cancel}
            disabled={loading}
            bordered
            onClick={() => setReview(undefined)}
          />
          <IconButton
            type="primary"
            text={Locale.Export.Share}
            disabled={loading}
            icon={loading ? <LoadingIcon /> : <ShareIcon />}
            onClick={share}
          />
        </div>
      </div>
    );
  }
  return (
    <>
      <div className={styles["preview-actions"]}>
        {props.showCopy && (
          <IconButton
            text={Locale.Export.Copy}
            bordered
            shadow
            icon={<CopyIcon />}
            onClick={props.copy}
          />
        )}
        <IconButton
          text={Locale.Export.Download}
          type="primary"
          icon={<DownloadIcon />}
          onClick={props.download}
        />
        <IconButton
          text={labels.shareText}
          bordered
          disabled={!messages.length || loading}
          icon={<ShareIcon />}
          onClick={() => setReview(messages)}
        />
      </div>
      {!messages.length && (
        <div className={styles["scope"]}>{labels.imagesOnly}</div>
      )}
    </>
  );
}

async function ensureImagesLoaded(dom: HTMLElement) {
  await Promise.all(
    Array.from(dom.querySelectorAll("img"), async (image) => {
      image.loading = "eager";
      await image.decode();
    }),
  );
}

function ImagePreviewer(props: { messages: ChatMessage[]; topic: string }) {
  const chatStore = useChatStore();
  const session = chatStore.currentSession();
  const mask = session.mask;
  const config = useAppConfig();
  const lastMessageDate = props.messages.at(-1)?.date;

  const previewRef = useRef<HTMLDivElement>(null);

  const copy = () => {
    showToast(Locale.Export.Image.Toast);
    const dom = previewRef.current;
    if (!dom) return;
    void ensureImagesLoaded(dom)
      .then(() =>
        toBlob(dom).then(async (blob) => {
          if (!blob) throw new Error("Cannot capture image");
          await navigator.clipboard.write([
            new ClipboardItem({ "image/png": blob }),
          ]);
          showToast(Locale.Copy.Success);
        }),
      )
      .catch(() => showToast(Locale.Copy.Failed));
  };

  const isMobileScreen = useMobileScreen();

  const download = async () => {
    showToast(Locale.Export.Image.Toast);
    const dom = previewRef.current;
    if (!dom) return;

    const isApp = getClientConfig()?.isApp;

    try {
      await ensureImagesLoaded(dom);
      const blob = await toPng(dom);
      if (!blob || blob === "data:,") throw new Error("Cannot capture image");

      if (isMobileScreen || (isApp && window.__TAURI__)) {
        if (isApp && window.__TAURI__) {
          const result = await window.__TAURI__.dialog.save({
            defaultPath: `${props.topic}.png`,
            filters: [
              {
                name: "PNG Files",
                extensions: ["png"],
              },
              {
                name: "All Files",
                extensions: ["*"],
              },
            ],
          });

          if (result !== null) {
            const response = await fetch(blob);
            const buffer = await response.arrayBuffer();
            const uint8Array = new Uint8Array(buffer);
            await window.__TAURI__.fs.writeBinaryFile(result, uint8Array);
            showToast(Locale.Download.Success);
          } else {
            showToast(Locale.Download.Failed);
          }
        } else {
          showImageModal(blob);
        }
      } else {
        const link = document.createElement("a");
        link.download = `${props.topic}.png`;
        link.href = blob;
        link.click();
      }
    } catch (error) {
      showToast(Locale.Download.Failed);
    }
  };

  return (
    <div className={styles["image-previewer"]}>
      <PreviewActions
        copy={copy}
        download={download}
        showCopy={!isMobileScreen}
        messages={props.messages}
      />
      <div
        className={clsx(styles["preview-body"], styles["default-theme"])}
        ref={previewRef}
      >
        <div className={styles["chat-info"]}>
          <div className={clsx(styles["logo"], "no-dark")}>
            <NeatIcon width={50} height={50} />
          </div>

          <div>
            <div className={styles["main-title"]}>NeatChat</div>
            <div className={styles["sub-title"]}>
              {REPO_URL.replace(/^https?:\/\//, "")}
            </div>
          </div>
          <div>
            <div className={styles["chat-info-item"]}>
              {Locale.Exporter.Model}: {mask.modelConfig.model}
            </div>
            <div className={styles["chat-info-item"]}>
              {Locale.Exporter.Messages}: {props.messages.length}
            </div>
            <div className={styles["chat-info-item"]}>
              {Locale.Exporter.Topic}: {session.topic}
            </div>
            <div className={styles["chat-info-item"]}>
              {Locale.Exporter.Time}:{" "}
              {lastMessageDate
                ? new Date(lastMessageDate).toLocaleString()
                : ""}
            </div>
          </div>
        </div>
        {props.messages.map((m, i) => {
          const images = getMessageImages(m);
          return (
            <div
              className={clsx(styles["message"], styles["message-" + m.role])}
              key={`${i}:${m.id}`}
            >
              <div className={styles["avatar"]}>
                {m.role === "user" ? (
                  <div className={styles["empty-avatar"]} />
                ) : (
                  <MaskAvatar
                    avatar={mask.avatar}
                    model={m.model || mask.modelConfig.model}
                  />
                )}
              </div>

              <div className={styles["body"]}>
                <Markdown
                  content={getMessageTextContent(m)}
                  fontSize={config.fontSize}
                  fontFamily={config.fontFamily}
                  enableArtifacts={false}
                  enableCodeFold={false}
                  defaultShow
                />
                {images.length === 1 && (
                  <Image
                    unoptimized
                    src={images[0]}
                    loading="eager"
                    alt={labels.image(1)}
                    width={512}
                    height={512}
                    className={styles["message-image"]}
                  />
                )}
                {images.length > 1 && (
                  <div
                    className={styles["message-images"]}
                    style={
                      {
                        "--image-count": images.length,
                      } as React.CSSProperties
                    }
                  >
                    {images.map((src, i) => (
                      <Image
                        unoptimized
                        key={i}
                        src={src}
                        loading="eager"
                        alt={labels.image(1)}
                        width={512}
                        height={512}
                        className={styles["message-image-multi"]}
                      />
                    ))}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function MarkdownPreviewer(props: { messages: ChatMessage[]; topic: string }) {
  const mdText = exportMarkdown(props.topic, props.messages);
  return (
    <>
      <PreviewActions
        copy={() => copyToClipboard(mdText)}
        download={() => downloadAs(mdText, `${props.topic}.md`)}
        showCopy
        messages={props.messages}
      />
      <pre className={styles["export-content"]}>{mdText}</pre>
    </>
  );
}

function JsonPreviewer(props: { messages: ChatMessage[]; topic: string }) {
  const json = exportJson(props.messages);
  return (
    <>
      <PreviewActions
        copy={() => copyToClipboard(json)}
        download={() => downloadAs(json, `${props.topic}.json`)}
        showCopy
        messages={props.messages}
      />
      <pre className={styles["export-content"]}>{json}</pre>
    </>
  );
}
