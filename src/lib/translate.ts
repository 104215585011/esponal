// Timestamp: 2026-12-01 09:26
import { meteredFetch } from "./api-usage.ts";
// Spanish/multilingual → Chinese translation via DeepSeek.
//
// The original Tencent TMT and DashScope text LLM (glm-5) free quotas
// exhausted; DeepSeek handles all sentence translations directly with low
// latency and built-in timeout protection.

type TranslateResult = {
  translation: string;
  provider: string;
};

function isConfiguredSecret(value: string | undefined): boolean {
  return Boolean(
    value &&
      !value.toLowerCase().includes("replace-with") &&
      !value.toLowerCase().includes("placeholder")
  );
}

function containsChinese(text: string): boolean {
  return /[一-鿿]/.test(text);
}

function extractContent(
  data: { choices?: Array<{ message?: { content?: string } }> } | null
): string {
  return data?.choices?.[0]?.message?.content?.trim() ?? "";
}

const LANG_NAME: Record<string, string> = {
  es: "Spanish",
  de: "German",
  en: "English",
  fr: "French",
  ja: "Japanese"
};

async function translateWithOpenAICompatible(
  provider: string,
  baseUrl: string,
  apiKey: string,
  model: string,
  text: string,
  sourceLang = "es"
): Promise<TranslateResult> {
  const sourceName = LANG_NAME[sourceLang] ?? "Spanish";
  const response = await meteredFetch({ provider, feature: "translation", unit: "tokens" }, `${baseUrl.replace(/\/+$/, "")}/v1/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model,
      temperature: 0.1,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content: [
            `You translate ${sourceName} text into natural Simplified Chinese.`,
            "Return JSON only with a single key `translation`.",
            "Preserve tone, nuances and meaning naturally.",
            "Never output the source text unchanged; always give real Chinese."
          ].join(" ")
        },
        {
          role: "user",
          content: JSON.stringify({ text })
        }
      ]
    }),
    signal: AbortSignal.timeout(10_000)
  }, true);

  if (!response.ok) {
    throw new Error(`${provider} translate failed: ${response.status}`);
  }

  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const raw = extractContent(data);

  let parsed: { translation?: string } = {};
  try {
    parsed = JSON.parse(raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/, ""));
  } catch {
    // Some models return plain text despite response_format; accept it.
    parsed = { translation: raw };
  }

  const translation = parsed.translation?.trim() ?? "";

  if (!translation) {
    throw new Error(`${provider} translate returned empty response`);
  }

  return { translation, provider };
}

async function translateWithDeepSeek(text: string, sourceLang = "es"): Promise<TranslateResult> {
  const apiKey = process.env.DEEPSEEK_API_KEY ?? "";
  const baseUrl = process.env.DEEPSEEK_BASE_URL ?? "https://api.deepseek.com";
  const model = process.env.DEEPSEEK_MODEL ?? "deepseek-chat";

  if (!isConfiguredSecret(apiKey)) {
    throw new Error("DeepSeek not configured");
  }

  return translateWithOpenAICompatible("deepseek", baseUrl, apiKey, model, text, sourceLang);
}

export async function translateTextToZh(
  text: string,
  sourceLang = "es"
): Promise<TranslateResult | null> {
  const providers = [translateWithDeepSeek];

  for (const provider of providers) {
    try {
      const result = await provider(text, sourceLang);

      const sameAsSource = result.translation.trim().toLowerCase() === text.trim().toLowerCase();
      if (sameAsSource || !containsChinese(result.translation)) {
        // A "translation" with no Chinese is a model echo, not a result.
        continue;
      }

      return result;
    } catch (error) {
      console.warn("Translation provider failed, trying next", error);
    }
  }

  return null;
}

// Try each provider in order. Returns null when every provider is missing or
// fails, so the caller can fall back to echoing the source.
export async function translateEsToZh(text: string): Promise<TranslateResult | null> {
  return translateTextToZh(text, "es");
}
