import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import type { ChatFactory } from "./engine.js";

export function geminiFactory(): ChatFactory {
  if (!process.env.GOOGLE_API_KEY) throw new Error("GOOGLE_API_KEY is missing. Put it in .env");
  const base = new ChatGoogleGenerativeAI({ model: process.env.GEMINI_MODEL ?? "gemini-2.5-flash", temperature: 0, maxRetries: 1, apiKey: process.env.GOOGLE_API_KEY });
  return (tools) => (base as any).bindTools(tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })));
}
