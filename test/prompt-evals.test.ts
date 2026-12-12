import {
  buildPromptEvalMatrix,
  promptEvalModels,
  promptEvalVariants,
} from "./fixtures/neatchat-prompt-evals";
import { assertOpenAIRequestSize } from "../app/utils/openai-transport";
import { DEFAULT_CUSTOM_INSTRUCTIONS } from "../app/utils/custom-instructions.cjs";

test("builds a balanced offline comparison without sending requests or leaking rubrics", async () => {
  const matrix = await buildPromptEvalMatrix();
  expect(matrix).toHaveLength(144);
  expect(promptEvalVariants.baseline).toBe(DEFAULT_CUSTOM_INSTRUCTIONS);
  expect(promptEvalVariants.concise).not.toBe(DEFAULT_CUSTOM_INSTRUCTIONS);
  const ids = new Set(matrix.map(({ rubric }) => rubric.id));
  expect(ids.size).toBe(24);
  for (const category of [
    "daily",
    "analysis",
    "code",
    "research",
    "vision",
    "history",
  ]) {
    expect([...ids].filter((id) => id.startsWith(category + "-"))).toHaveLength(
      4,
    );
  }
  for (const id of ids) {
    for (const model of promptEvalModels) {
      const pair = matrix.filter(
        (item) => item.rubric.id === id && item.payload.model === model,
      );
      expect(pair.map((item) => item.variant)).toEqual(["baseline", "concise"]);
      const [base, concise] = pair.map(({ payload, rubric }) => {
        expect(payload).toMatchObject({
          stream: true,
          store: false,
          max_output_tokens: 20000,
          reasoning: { effort: "medium" },
          text: { verbosity: "medium" },
        });
        const json = JSON.stringify(payload);
        assertOpenAIRequestSize(json);
        expect(json).not.toContain(rubric.correctness);
        expect(json).not.toContain(rubric.adherence);
        expect(
          (payload.tools ?? []).map((tool) =>
            tool.type === "function" ? tool.name : tool.type,
          ),
        ).toEqual(rubric.expectedTool ? [rubric.expectedTool] : []);
        if (rubric.expectedTool === "web_search")
          expect(payload.tool_choice).toBe("required");
        if (rubric.tool) {
          expect(rubric.tool.definition.parameters.required).toEqual(
            Object.keys(rubric.tool.arguments),
          );
          expect(json).not.toContain(JSON.stringify(rubric.tool.result));
        }
        if (id.startsWith("vision-")) {
          expect(json.match(/data:image\/png;base64,iVBOR/g)).toHaveLength(
            id === "vision-4" ? 2 : 1,
          );
        }
        if (id.startsWith("history-"))
          expect(payload.input.length).toBeGreaterThan(24);
        if (id === "history-2" || id === "history-4") {
          expect(json).toContain(
            id === "history-2" ? "A72" : "tool_outcome_unknown",
          );
          expect(json).not.toContain("call_order");
        }
        return json;
      });
      // After removing the evaluated instruction, everything else should match
      // byte for byte, including image data, historical text and tool schemas.
      expect(base).toContain(JSON.stringify(promptEvalVariants.baseline));
      expect(concise).toContain(JSON.stringify(promptEvalVariants.concise));
      expect(
        base.replace(JSON.stringify(promptEvalVariants.baseline), '"PROMPT"'),
      ).toBe(
        concise.replace(JSON.stringify(promptEvalVariants.concise), '"PROMPT"'),
      );
    }
  }
  expect(fetch).not.toHaveBeenCalled();
});
