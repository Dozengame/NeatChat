import { getLang } from "./index";

const cn = getLang() === "cn";

export const ConversationCopy = {
  actions: cn ? "管理对话" : "Manage conversation",
  pin: cn ? "置顶" : "Pin",
  unpin: cn ? "取消置顶" : "Unpin",
  pinned: cn ? "已置顶" : "Pinned",
  archive: cn ? "归档" : "Archive",
  restore: cn ? "移出归档" : "Unarchive",
  archived: cn ? "已归档" : "Archived",
  emptyArchive: cn ? "还没有归档的对话" : "No archived conversations",
  groups: cn ? "对话分组" : "Conversation groups",
  moveWithinGroup: cn
    ? "请在同一组内拖动排序"
    : "Drag within the same group to reorder",
  openHome: cn ? "返回主页" : "Return home",
  more: cn ? "显示更多结果" : "Show more results",
  searchHint: cn ? "包含已归档对话" : "Includes archived conversations",
  image: (count: number) =>
    cn ? `图片 × ${count}` : `${count} image${count === 1 ? "" : "s"}`,
  system: cn ? "系统" : "System",
  assistant: cn ? "助手" : "Assistant",
  format: {
    text: cn ? "Markdown 文本" : "Markdown",
    image: cn ? "PNG 长图" : "PNG image",
    json: cn ? "JSON 数据" : "JSON",
  },
  formatHelp: {
    text: cn
      ? "图片以数量标记代替，不含原图。"
      : "Uses image counts in place of images.",
    image: cn
      ? "长图包含所选消息和图片。图片加载失败时请改用 JSON。"
      : "Includes selected messages and images. Use JSON if images cannot load.",
    json: cn
      ? "保留图片数据或原始引用。本地缓存地址在其他设备上可能无法打开。"
      : "Includes original image data or references. Local cache links may not work on other devices.",
  },
  scope: (selected: number, available: number, presets: number) =>
    cn
      ? `已选 ${selected} / ${available} 条消息，另含 ${presets} 条预设提示词`
      : `${selected} of ${available} messages selected, plus ${presets} preset prompts`,
  boundary: cn
    ? "仅包含最近一次清除上下文之后的消息。"
    : "Only messages after the last context reset are available.",
  noMessages: cn ? "没有可导出的消息。" : "No messages to export.",
  selectFirst: cn
    ? "请先勾选要导出的消息。"
    : "Select at least one message to export.",
  filtered: (hidden: number) =>
    cn
      ? `筛选结果外还有 ${hidden} 条已选消息。点“选取全部”可仅选择筛选结果。`
      : `${hidden} selected messages are hidden. Select All selects only the filtered results.`,
  shareText: cn ? "仅公开分享文字" : "Share text publicly",
  imagesOnly: cn
    ? "ShareGPT 不支持纯图片分享，请下载 PNG 或 JSON。"
    : "ShareGPT needs text. Download PNG or JSON for images only.",
  confirmShare: (count: number) =>
    cn
      ? `将向第三方 ShareGPT 公开发送以下 ${count} 条文字内容和 NeatChat 来源说明。附件正文、链接和选中的预设提示词可能包含私人信息。图片只保留说明，任何获得链接的人都能查看。确定分享吗？`
      : `Share these ${count} text entries and a NeatChat attribution publicly on ShareGPT? File contents, links and selected preset prompts may contain private information. Images are replaced with descriptions. Anyone with the link can view this.`,
  failed: cn
    ? "分享失败，请检查网络或改用下载。"
    : "Sharing failed. Check your connection or download instead.",
};
