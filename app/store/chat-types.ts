import type { RequestMessage } from "../client/types";
import Locale from "../locales";
import type { ModelType } from "./config";

export type ChatMessageTool = {
  id: string;
  index?: number;
  type?: string;
  function?: {
    name: string;
    arguments?: string;
  };
  content?: string;
  isError?: boolean;
  errorMsg?: string;
};

export type ChatMessage = RequestMessage & {
  date: string;
  imageVersion?: import("../utils/image-creation").ImageVersion;
  retryOf?: string;
  replyTo?: string;
  // Stays with the originating request if its tool reply is later removed.
  toolRetryBlocked?: boolean;
  imageIssue?: "clarify" | "review" | "optimize" | "failed" | "cancelled";
  // Retrying a planning request must not become a generation if its reply is removed.
  imagePlanOnly?: boolean;
  // True after interruption, false after a manual edit, absent on legacy records.
  imagePlaceholder?: boolean;
  streaming?: boolean;
  isError?: boolean;
  id: string;
  model?: ModelType;
  openaiResponseId?: string;
  openaiResponseStored?: boolean;
  openaiResponsesOutput?: unknown[];
  openaiResponsesRecoveryPending?: boolean;
  tools?: ChatMessageTool[];
  audio_url?: string;
  isMcpResponse?: boolean;
};

export const DEFAULT_TOPIC = Locale.Store.DefaultTopic;
