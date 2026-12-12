import React, { useState } from "react";
import { createPortal } from "react-dom";
import type { ChatMessage } from "../store/chat-types";
import { getMessageImages } from "../utils";
import { imageCopy as t, type ImageTurnOptions } from "../utils/image-creation";
import {
  isGptImageFlare,
  isGptImageGenerationModel,
} from "../utils/openai-image";
import type { ModelConfig } from "../store/config";
import { Modal } from "./ui-lib";
import { showPrompt, showToast } from "./ui-lib-actions";
import styles from "./image-creation-controls.module.scss";

function thumb(message: ChatMessage) {
  return message.imageVersion?.thumbnail ?? getMessageImages(message)[0];
}

export function ImageCreationControls(props: {
  versions: ChatMessage[];
  base?: ChatMessage;
  onSelect: (message?: ChatMessage) => void;
  onTemplate: (prompt: string) => void;
  onReview: () => void;
  disabled: boolean;
  canReview: boolean;
  onMark?: () => void;
  marked: boolean;
  compact: boolean;
  onChangeMode?: () => void;
  historyOff: boolean;
}) {
  const [panel, setPanel] = useState<"versions" | "templates" | "more" | null>(
    null,
  );
  const { base, versions } = props;
  const templates = [
    [
      t("商品展示", "Product"),
      t(
        "为「商品名称」制作商品主图，突出材质与质感，使用自然柔光、简洁背景，保持包装文字准确。",
        "Show the product in natural light against a clean background. Preserve the packaging and labels.",
      ),
    ],
    [
      t("宣传海报", "Poster"),
      t(
        "设计一张竖版宣传海报。主视觉为…，标题为「标题」，上方留白，文字准确，不添加其他文案。",
        "Create a portrait poster of … with the exact title “Title” at the top. No additional copy.",
      ),
    ],
    [
      t("人像摄影", "Portrait"),
      t(
        "自然光人像摄影，主体为…，背景为…，保留自然肤质，浅景深。",
        "A natural-light portrait of … in …, with authentic skin texture and shallow depth of field.",
      ),
    ],
    [
      t("插画设计", "Illustration"),
      t(
        "创作一张关于…的插画。画面主体为…，采用柔和配色，突出层次和故事感。",
        "Illustrate … with a clear subject, soft colors, and visual depth.",
      ),
    ],
    [
      t("局部修改", "Edit detail"),
      t(
        "仅将…替换为…，保留原图主体、光影、构图和文字，其余不变。",
        "Only replace … with …, preserving the subject, lighting, framing and text.",
      ),
    ],
  ];
  const close = () => setPanel(null);
  const condensed = props.compact && (!!base || !!props.onChangeMode);
  const secondary = (
    <>
      {base && props.onMark && (
        <button
          type="button"
          disabled={props.disabled}
          onClick={() => {
            close();
            props.onMark?.();
          }}
        >
          {props.marked
            ? t("移除标注", "Clear markup")
            : t("局部修改", "Mark area")}
        </button>
      )}
      <button type="button" onClick={() => setPanel("templates")}>
        {t("创作模板", "Templates")}
      </button>
      <button
        type="button"
        disabled={!props.canReview || props.disabled}
        onClick={() => {
          close();
          props.onReview();
        }}
        title={t(
          "用聊天模型整理需求，确认后再出图",
          "Refine with the chat model and review before generating",
        )}
      >
        {t("完善描述", "Refine")}
      </button>
    </>
  );
  return (
    <>
      <div
        className={styles.controls}
        role="group"
        aria-label={t("图片创作", "Image creation")}
      >
        {props.onChangeMode && (
          <button type="button" onClick={props.onChangeMode}>
            {t("转聊天", "Chat")}
          </button>
        )}
        {base && (
          <button
            className={styles.base}
            type="button"
            onClick={() => setPanel("versions")}
            title={t("更换底图", "Change base")}
            aria-label={
              t("更换底图，当前版本 ", "Change base, current version ") +
              (versions.indexOf(base) + 1)
            }
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img alt="" src={thumb(base)} />
            {t("修改", "Edit")} V{versions.indexOf(base) + 1}{" "}
            <span aria-hidden="true">⌄</span>
          </button>
        )}
        {!base && versions.length > 0 && !props.historyOff && (
          <button type="button" onClick={() => setPanel("versions")}>
            {t("历史版本", "Versions")}
          </button>
        )}
        {base && (
          <button
            type="button"
            disabled={props.disabled}
            onClick={() => props.onSelect()}
          >
            {t("新建图片", "New image")}
          </button>
        )}
        {!base && !condensed && (
          <span className={styles.hint}>
            {props.historyOff
              ? t("历史关闭", "History off")
              : t("图片创作", "Create image")}
          </span>
        )}
        {condensed ? (
          <button
            type="button"
            aria-label={t("更多图片工具", "More image tools")}
            onClick={() => setPanel("more")}
          >
            {props.marked ? t("已标注", "Marked") : "•••"}
          </button>
        ) : (
          secondary
        )}
      </div>
      {panel &&
        createPortal(
          <div className="modal-mask">
            <Modal
              title={
                panel === "more"
                  ? t("图片工具", "Image tools")
                  : panel === "versions"
                  ? t("选择底图", "Choose base image")
                  : t("图片创作模板", "Image templates")
              }
              onClose={close}
            >
              <div className={styles.choices}>
                {panel === "more"
                  ? secondary
                  : panel === "versions"
                  ? versions.map((m, i) => (
                      <button
                        key={m.id}
                        type="button"
                        disabled={props.disabled}
                        aria-pressed={m.id === base?.id}
                        onClick={() => {
                          props.onSelect(m);
                          close();
                        }}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={thumb(m)} alt="" />
                        <strong>V{i + 1}</strong>
                        <span>{m.imageVersion?.originalPrompt || m.date}</span>
                      </button>
                    ))
                  : templates.map(([name, prompt]) => (
                      <button
                        type="button"
                        key={name}
                        onClick={() => {
                          props.onTemplate(prompt);
                          close();
                        }}
                      >
                        <strong>{name}</strong>
                        <span>{prompt}</span>
                      </button>
                    ))}
              </div>
            </Modal>
          </div>,
          document.body,
        )}
    </>
  );
}

export function ImageResultActions(props: {
  message: ChatMessage;
  number: number;
  onSelect: () => void;
  onRetry: (options?: ImageTurnOptions) => void;
  onDownload: (src: string) => void;
  onDelete: () => void;
  disabled: boolean;
  historyOff: boolean;
}) {
  const { message, onRetry, disabled } = props;
  const [expanded, setExpanded] = useState(false);
  const src = getMessageImages(message)[0];
  const version = message.imageVersion;
  const edit = async () => {
    const title = t(
      "编辑描述并生成新版本",
      "Edit prompt and generate a version",
    );
    const prompt = await showPrompt(title, version?.effectivePrompt, 8, {
      ariaLabel: title,
    });
    if (prompt.trim()) onRetry({ promptOverride: prompt });
  };
  const clarify = async () => {
    const answer = await showPrompt(t("补充创作要求", "Add details"), "", 3);
    if (answer.trim()) onRetry({ additionalRequest: answer });
  };
  return (
    <div className={styles.actions}>
      {src && (
        <>
          <strong>V{props.number}</strong>
          <button
            type="button"
            disabled={disabled || props.historyOff}
            onClick={props.onSelect}
          >
            {t("继续修改", "Edit image")}
          </button>
          <button type="button" disabled={disabled} onClick={() => onRetry()}>
            {t("再生成一版", "Variation")}
          </button>
          <button type="button" onClick={() => props.onDownload(src)}>
            {t("下载", "Download")}
          </button>
        </>
      )}
      {message.imageIssue === "clarify" && (
        <button type="button" disabled={disabled} onClick={clarify}>
          {t("补充说明", "Add details")}
        </button>
      )}
      {message.imageIssue === "review" && (
        <button
          type="button"
          disabled={disabled}
          onClick={() => onRetry({ confirmReview: true })}
        >
          {t("按此生成", "Generate")}
        </button>
      )}
      {message.imageIssue === "optimize" && (
        <button
          type="button"
          disabled={disabled}
          onClick={() => onRetry({ skipOptimization: true })}
        >
          {t("使用原描述", "Use original")}
        </button>
      )}
      {message.imageIssue &&
        !["review", "clarify"].includes(message.imageIssue) && (
          <button
            type="button"
            disabled={disabled}
            onClick={() =>
              onRetry(
                message.imageIssue === "optimize"
                  ? { review: true }
                  : undefined,
              )
            }
          >
            {t("重试", "Retry")}
          </button>
        )}
      {version && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {t("描述与参数", "Prompt & settings")}
        </button>
      )}
      {expanded && version && (
        <div className={styles.details}>
          <p>{version.effectivePrompt}</p>
          <small>
            {[
              version.model,
              version.parameters.size,
              version.parameters.quality,
              version.parameters.output_format,
            ]
              .filter(Boolean)
              .join(" · ")}
          </small>
          <div>
            <button type="button" disabled={disabled} onClick={edit}>
              {t("编辑描述并生成", "Edit and generate")}
            </button>
            {src && (
              <button
                type="button"
                onClick={async () => {
                  try {
                    const response = await fetch(src);
                    if (!response.ok) throw Error();
                    const blob = await response.blob();
                    let png = blob;
                    if (blob.type !== "image/png") {
                      const bitmap = await createImageBitmap(blob);
                      const canvas = document.createElement("canvas");
                      canvas.width = bitmap.width;
                      canvas.height = bitmap.height;
                      const ctx = canvas.getContext("2d");
                      if (!ctx) throw Error();
                      ctx.drawImage(bitmap, 0, 0);
                      bitmap.close();
                      png = await new Promise<Blob>((resolve, reject) =>
                        canvas.toBlob((value) =>
                          value ? resolve(value) : reject(),
                        ),
                      );
                    }
                    await navigator.clipboard.write([
                      new ClipboardItem({ "image/png": png }),
                    ]);
                    showToast(t("图片已复制", "Image copied"));
                  } catch {
                    showToast(
                      t(
                        "无法复制图片，请下载原图。",
                        "Unable to copy. Download the original instead.",
                      ),
                    );
                  }
                }}
              >
                {t("复制图片", "Copy image")}
              </button>
            )}
            <button type="button" disabled={disabled} onClick={props.onDelete}>
              {t("删除", "Delete")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function ImageOptions(props: {
  config: ModelConfig;
  sizes: readonly ModelConfig["size"][];
  qualities: readonly ModelConfig["quality"][];
  size: ModelConfig["size"];
  quality: ModelConfig["quality"];
  locked: (key: string) => boolean;
  onSize: (s: ModelConfig["size"]) => void;
  onQuality: (q: ModelConfig["quality"]) => void;
  onChange: (
    config: Partial<Pick<ModelConfig, "background" | "output_format">>,
  ) => void;
}) {
  const { config } = props;
  const names: Record<string, string> = {
    auto: t("自动", "Auto"),
    low: t("草稿", "Draft"),
    medium: t("标准", "Standard"),
    high: t("高清", "High"),
    xhigh: t("超高清", "Extra high"),
    max: t("最高", "Max"),
    standard: t("标准", "Standard"),
    hd: t("高清", "HD"),
  };
  const format = config.output_format ?? "png";
  return (
    <div className={styles.options}>
      <fieldset id="chat-image-size-options">
        <legend>{t("图片尺寸", "Size")}</legend>
        {props.sizes.map((size) => {
          const [w, h] = size.split("x").map(Number);
          const ratio =
            w === h
              ? "1:1"
              : w / h === 16 / 9
              ? "16:9"
              : h / w === 16 / 9
              ? "9:16"
              : w / h === 1.5
              ? "3:2"
              : h / w === 1.5
              ? "2:3"
              : w > h
              ? t("横版", "Wide")
              : t("竖版", "Tall");
          return (
            <button
              key={size}
              type="button"
              data-model-menu-control="true"
              aria-pressed={props.size === size}
              disabled={props.locked("size")}
              onClick={() => props.onSize(size)}
            >
              {size === "auto" ? names.auto : ratio}
              {size !== "auto" && <small>{size.replace("x", "×")}</small>}
            </button>
          );
        })}
      </fieldset>
      {!!props.qualities.length && (
        <fieldset id="chat-image-quality-options">
          <legend>{t("图片画质", "Quality")}</legend>
          {props.qualities.map((q) => (
            <button
              key={q}
              type="button"
              data-model-menu-control="true"
              aria-pressed={props.quality === q}
              disabled={props.locked("quality")}
              onClick={() => props.onQuality(q)}
            >
              {names[q]}
            </button>
          ))}
        </fieldset>
      )}
      {isGptImageGenerationModel(config.model) && (
        <fieldset>
          <legend>{t("文件格式", "Format")}</legend>
          {(["png", "jpeg", "webp"] as const).map((f) => (
            <button
              type="button"
              data-model-menu-control="true"
              key={f}
              aria-pressed={format === f}
              disabled={
                props.locked("output_format") ||
                (props.locked("background") &&
                  config.background === "transparent" &&
                  f === "jpeg")
              }
              onClick={() =>
                props.onChange({
                  output_format: f,
                  ...(f === "jpeg" && config.background === "transparent"
                    ? { background: "auto" }
                    : {}),
                })
              }
            >
              {f.toUpperCase()}
            </button>
          ))}
          {isGptImageFlare(config.model) && (
            <button
              type="button"
              data-model-menu-control="true"
              aria-pressed={config.background === "transparent"}
              disabled={props.locked("background") || format === "jpeg"}
              onClick={() =>
                props.onChange({
                  background:
                    config.background === "transparent"
                      ? "auto"
                      : "transparent",
                })
              }
            >
              {t("透明背景", "Transparent")}
            </button>
          )}
        </fieldset>
      )}
    </div>
  );
}
