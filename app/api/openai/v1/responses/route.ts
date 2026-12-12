import type { NextRequest } from "next/server";
import { handle as openaiHandler } from "../../../openai";
import { OpenaiPath } from "@/app/constant";

export const runtime = "nodejs";
export const maxDuration = 300;

export function POST(req: NextRequest) {
  return openaiHandler(req, {
    params: { path: OpenaiPath.ResponsesPath.split("/") },
  });
}

export const OPTIONS = POST;
