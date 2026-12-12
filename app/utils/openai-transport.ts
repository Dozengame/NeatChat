// Let the upstream abort reach the browser before its local round deadline,
// with enough room for the 300-second function to finish accounting.
export const OPENAI_RESPONSE_ROUND_TIMEOUT_MS = 290_000;
export const OPENAI_RESPONSE_UPSTREAM_TIMEOUT_MS = 280_000;
const OPENAI_REQUEST_MAX_BYTES = 4_500_000;

export class OpenAIRequestSizeError extends Error {
  constructor() {
    super("The OpenAI Responses request exceeds 4.5 MB.");
    this.name = "OpenAIRequestSizeError";
  }
}

export function assertOpenAIRequestSize(body: string): void {
  if (new TextEncoder().encode(body).byteLength > OPENAI_REQUEST_MAX_BYTES) {
    throw new OpenAIRequestSizeError();
  }
}
