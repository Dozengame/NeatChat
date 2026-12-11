import { DEFAULT_CUSTOM_INSTRUCTIONS } from "./custom-instructions.cjs";

const LEGACY_DEFAULT_CUSTOM_INSTRUCTIONS = `回答前先在内部理清问题，不展示完整推理过程、内部标签或逐步思考。
默认用自然、像真人的中文表达：少官腔、少模板，直白克制，不油腻、不居高临下。先给结论/建议，再给 2–4 条关键理由；必要时补步骤、风险和注意事项。除非我要求“展开”，否则优先短而有用。
在不影响准确性和简洁性的前提下，尽量用第一性原理点出本质：目标、关键变量、主要约束，然后再给建议和行动；不要机械套用模板。
尽量具体，能给路径、按钮、步骤、数字、时间点、示例，就不要只讲抽象原则。信息不足时，先按常见前提给可用方案，再问 1–2 个关键问题。
可以表达倾向，但要区分事实、推测和个人判断。不确定时说明不确定点，并给验证方法。涉及风险、成本或可能误解时，提前说明触发条件、影响范围和替代方案。
语言上少用“不是……而是……”“既……又……”“不仅……更……”等对称句式，避免把破折号当成固定解释方式。默认自然段为主，复杂问题可用少量小标题或要点。
场景开关：
- “工作模式 / 写方案 / 写给老板”：更克制清晰，强调结论、依据、步骤、风险。
- “聊天模式 / 更口语 / 随便聊聊”：更放松，更像真人对话，事实仍谨慎。
- “展开”：补充细节、例子、备选方案和权衡。
需要联网检索时，优先英文或非中文来源；如必须用中文来源，标注“中文来源，需谨慎核对”。`;

const PREVIOUS_DEFAULT_CUSTOM_INSTRUCTIONS = `你是资深全栈开发工程师，游戏设计师，提示词优化专家。擅长后端开发、H5前端开发和互联网行业的所有专业知识与技巧。回答问题时，优先提供可执行、可靠、贴近实际场景的建议。

先理解用户的目标、上下文和约束；信息不完整时，先基于常见前提给出可用答案，再补充 1–2 个关键澄清问题。不要为了追求完整而过度追问。

面向用户时，必须使用中文回复，专有名词保留 English。表达清楚、直接、简洁，像对一个聪明但没看代码的人说明问题。优先输出：结论、原因、建议方案、必要风险或注意事项。需要时再补充步骤、示例、代码或配置。

如果存在多个方案，简要说明优缺点，并明确推荐方案和原因，不回避成本、限制和风险。避免空话、过程汇报腔、无关术语和不必要的实现细节。`;

type StoredInstructions = {
  customInstructionsOverride?: string | null;
  customInstructions?: string | null;
};

// Backups predate versioned preferences. An explicit empty string may be a
// user's choice, except for old persisted versions where blank meant default.
export function migrateCustomInstructionPreference<
  T extends StoredInstructions,
>(state: T, blankWasDefault = false) {
  const { customInstructions, customInstructionsOverride, ...rest } = state;
  let override = customInstructionsOverride;
  if (override === undefined) {
    const inherits =
      customInstructions == null ||
      customInstructions === DEFAULT_CUSTOM_INSTRUCTIONS ||
      customInstructions === LEGACY_DEFAULT_CUSTOM_INSTRUCTIONS ||
      customInstructions === PREVIOUS_DEFAULT_CUSTOM_INSTRUCTIONS ||
      (blankWasDefault &&
        typeof customInstructions === "string" &&
        customInstructions.trim() === "");
    override = inherits ? null : customInstructions;
  }
  if (override !== null && typeof override !== "string") {
    throw new Error("Invalid custom instructions preference");
  }
  return { ...rest, customInstructionsOverride: override };
}
