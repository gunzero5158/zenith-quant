import { fetchWithTimeout, resolveBaseUrl, sanitizeModelName } from "./llmProxy";

export interface GeminiConfig {
  apiKey: string;
  baseUrl?: string;
  modelName?: string;
}

export type Question =
  | { type: "choice"; instructions: string; criteria: Record<string, string> }
  | { type: "score"; instructions: string; criteria: string[] }
  | { type: "noul"; instructions: string };
export type Questions = Record<string, Question>;
export type Answer = {
  choice?: string; score?: number; noul?: number;
  probabilities?: Record<string, number>; confidence: number;
};

export function resolveGeminiEndpoint(baseUrl?: string) {
  const url = new URL(resolveBaseUrl(baseUrl, "https://generativelanguage.googleapis.com"));
  if (url.protocol !== "https:" || url.search || url.hash) throw new Error("Expected an HTTPS Decisions API URL");
  const path = url.pathname.replace(/\/+$/, "");
  url.pathname = path.endsWith("/decisions") ? path : (path || "/v1beta") + "/decisions";
  return url.href;
}

const probability = (value: unknown): value is number =>
  typeof value === "number" && value >= 0 && value <= 1;

export function validateAnswers(questions: Questions, answers: Record<string, Answer>) {
  const output: Record<string, Answer> = {};
  for (const [key, question] of Object.entries(questions)) {
    const a = answers?.[key];
    const invalid = new Error("Invalid Gemini decision answer: " + key);
    if (!a || !probability(a.confidence)) throw invalid;
    if (question.type === "noul") {
      if (!probability(a.noul)) throw invalid;
      output[key] = { noul: a.noul, confidence: a.confidence };
      continue;
    }
    const keys = Object.keys(question.criteria);
    const values = keys.map(k => a.probabilities?.[k]);
    // API examples round individual probabilities, so a valid total may be 1.01.
    if (!values.every(probability) || Math.abs(values.reduce((n, v) => n + v, 0) - 1) > 0.015) throw invalid;
    const probabilities = Object.fromEntries(keys.map((k, i) => [k, values[i]]));
    if (question.type === "choice") {
      if (!a.choice || !keys.includes(a.choice) || probabilities[a.choice] < Math.max(...values) - 0.00001) throw invalid;
      output[key] = { choice: a.choice, confidence: a.confidence, probabilities };
    } else {
      if (typeof a.score !== "number" || !Number.isFinite(a.score) || a.score < 0 || a.score > keys.length - 1) throw invalid;
      output[key] = { score: a.score, confidence: a.confidence, probabilities };
    }
  }
  return output;
}

export async function requestDecisions(input: unknown, questions: Questions, config: GeminiConfig, deadline: number) {
  const model = sanitizeModelName(config.modelName, "gemini-decision-2");
  const url = resolveGeminiEndpoint(config.baseUrl);
  const body = JSON.stringify({ model, input: JSON.stringify(input), questions });
  for (let attempt = 0; ; attempt++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error("Gemini decision deadline exhausted");
    const response = await fetchWithTimeout(url, {
      method: "POST", redirect: "error", body,
      headers: { "Content-Type": "application/json", "x-goog-api-key": config.apiKey },
    }, "Gemini Decisions", Math.min(30_000, remaining));
    if (response.ok) {
      const result = await response.json();
      return { model, answers: validateAnswers(questions, result.answers), usage: result.usage };
    }
    await response.body?.cancel();
    if (![429, 503].includes(response.status) || attempt > 0) throw new Error("Gemini Decisions HTTP " + response.status);
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
}
