// Timestamp: 2026-12-01 15:32
import { withApiUsage } from "@/lib/api-usage";
import { getAuthedUserId } from "@/lib/api-auth";
import { NextResponse } from "next/server";
import { ACTION_COST_MINOR } from "@/lib/credits/config";
import { requireCredits } from "@/lib/credits/runtime";
import { spendCredits } from "@/lib/credits/service";
import { aiBudgetExceededResponse, checkGlobalAiBudget } from "@/lib/security/ai-guard";
import { type DictionaryEntry, lookupDictionary } from "@/lib/dictionary";
import { resolveGermanSeparableVerb } from "@/lib/german-lexicon";
import {
  detectQueryLanguage,
  normalizeLanguage,
  resolveRequestLanguage,
  type LearningLanguage
} from "@/lib/languages";
import {
  deriveScoreSignals,
  findLexiconLookupEntry,
  findConstructionEntry,
  findRelatedPhraseEntries,
  incrementLookupCount,
  scoreLexiconEntry,
  upsertLexiconEntry
} from "@/lib/lexicon";
import { isLemmaInDict } from "@/lib/dictionary";
import { reportLookupFailure } from "@/lib/monitor";
import { getWordWithEncounters } from "@/lib/vocab";
import {
  buildNounArticleCue,
  detectSpanishCognateHint
} from "@/lib/vocab-learning";
import {
  checkRateLimit,
  getRetryAfterSec,
  lookupLimiter
} from "@/lib/ratelimit";
import type { LexiconEntry } from "@prisma/client";

type RelatedPhrase = {
  lemma: string;
  translationZh: string | null;
  kind: string;
};

function creditsErrorMessage(code: "UNAUTHORIZED" | "INSUFFICIENT_CREDITS" | "PLAN_UPGRADE_REQUIRED") {
  if (code === "UNAUTHORIZED") return "请先登录后再使用该功能";
  if (code === "PLAN_UPGRADE_REQUIRED") return "当前方案暂不支持该功能";
  return "积分不足，请先充值或等待下月刷新";
}

function elapsedMs(startedAt: number) {
  return String(Math.max(0, Math.round(performance.now() - startedAt)));
}

function lexiconHeaders(hit: boolean, source: "lexicon" | "external", startedAt: number) {
  return {
    "X-Lexicon-Hit": hit ? "1" : "0",
    "X-Lookup-Source": source,
    "X-Lookup-Latency-Ms": elapsedMs(startedAt)
  };
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function getExamples(value: unknown) {
  return Array.isArray(value)
    ? value.filter(
        (example): example is { es: string; zh: string } =>
          isJsonObject(example) &&
          typeof example.es === "string" &&
          typeof example.zh === "string"
      )
    : [];
}

function getMeanings(entry: LexiconEntry) {
  return [
    entry.translationZh,
    entry.explanationZh
  ].filter((value): value is string => Boolean(value?.trim()));
}

function mapMorphology(entry: LexiconEntry) {
  return isJsonObject(entry.morphology) ? entry.morphology : null;
}

function nounForms(entry: LexiconEntry) {
  const morphology = mapMorphology(entry);
  const singular = typeof morphology?.singular === "string" ? morphology.singular : null;
  const plural = typeof morphology?.plural === "string" ? morphology.plural : null;
  if (!singular || !plural) return undefined;

  const genderFromMorph =
    morphology?.gender === "m" ||
    morphology?.gender === "f" ||
    morphology?.gender === "n" ||
    morphology?.gender === "mf"
      ? morphology.gender
      : null;
  const pos = entry.partOfSpeech?.toLowerCase() ?? "";
  const gender =
    genderFromMorph ??
    (pos.includes("noun_mf") || pos.includes("n.mf")
      ? "mf"
      : pos.includes("noun_f") || pos.includes("n.f")
        ? "f"
        : pos.includes("noun_n") || pos.includes("n.n")
          ? "n"
          : "m");
  return { singular, plural, gender };
}

function adjectiveForms(entry: LexiconEntry) {
  const morphology = mapMorphology(entry);
  const ms = typeof morphology?.masc_sg === "string" ? morphology.masc_sg : null;
  const fs = typeof morphology?.fem_sg === "string" ? morphology.fem_sg : null;
  const mp = typeof morphology?.masc_pl === "string" ? morphology.masc_pl : null;
  const fp = typeof morphology?.fem_pl === "string" ? morphology.fem_pl : null;
  return ms && fs && mp && fp ? { ms, fs, mp, fp } : undefined;
}

function mapLexiconEntryToLookupPayload(entry: LexiconEntry, word: string, relatedPhrases: RelatedPhrase[]) {
  const meanings = getMeanings(entry);
  const morphology = mapMorphology(entry);
  const isVerb = entry.partOfSpeech === "verb" || entry.partOfSpeech?.startsWith("v");

  return {
    word,
    lemma: entry.lemma,
    partOfSpeech: entry.partOfSpeech,
    meanings,
    examples: getExamples(entry.examples),
    phonetic: entry.ipa,
    morphInfo: entry.explanationZh,
    usageNote: entry.kind === "construction" ? entry.explanationZh : null,
    conjugations: isVerb && morphology ? morphology : undefined,
    nounForms: entry.partOfSpeech?.startsWith("noun") ? nounForms(entry) : undefined,
    adjectiveForms: entry.partOfSpeech?.startsWith("adj") ? adjectiveForms(entry) : undefined,
    relatedPhrases
  };
}

function scheduleLexiconBackfill(entry: DictionaryEntry, language: LearningLanguage) {
  setTimeout(() => {
    void (async () => {
      const lemmaInDict = language === "es" ? await isLemmaInDict(entry.lemma) : false;
      const { score, status } = scoreLexiconEntry(deriveScoreSignals(entry, lemmaInDict));

      await upsertLexiconEntry({
        language,
        kind: "word",
        lemma: entry.lemma,
        displayForm: entry.lemma,
        forms: [entry.word, entry.lemma],
        partOfSpeech: entry.partOfSpeech,
        translationZh: entry.meanings[0] ?? null,
        explanationZh: entry.meanings.join("；") || null,
        examples: entry.examples,
        morphology: entry.conjugations ?? entry.nounForms ?? entry.adjectiveForms ?? null,
        sources: ["external-lookup"],
        licenseCode: "external-lookup",
        qualityScore: score,
        status
      });
    })().catch((error) => {
      console.warn("Lexicon backfill failed:", error instanceof Error ? error.message : error);
    });
  }, 0);
}

async function withSavedState<
  T extends {
    lemma: string;
    partOfSpeech?: string | null;
    meanings?: string[];
    nounForms?: unknown;
  }
>(
  payload: T,
  userId: string | null,
  language: LearningLanguage,
  detectedLanguage: LearningLanguage | null
) {
  const savedWord =
    userId && payload.lemma
      ? await getWordWithEncounters(userId, payload.lemma, language)
      : null;

  const cognateHint =
    language === "es"
      ? detectSpanishCognateHint(payload.lemma, payload.meanings ?? [])
      : null;
  const articleCue = buildNounArticleCue({
    lemma: payload.lemma,
    partOfSpeech: payload.partOfSpeech,
    dictData: payload.nounForms ? { nounForms: payload.nounForms } : null,
    language
  });

  return {
    ...payload,
    language,
    detectedLanguage,
    isSaved: Boolean(savedWord),
    wordId: savedWord?.id ?? null,
    wordStatus: savedWord?.status ?? null,
    totalEncounters: savedWord ? savedWord.encounters.length : null,
    cognateHint,
    articleCue
  };
}

export async function GET(request: Request) {
  const userId = await getAuthedUserId(request);
  if (!userId) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: creditsErrorMessage("UNAUTHORIZED") } },
      { status: 401 }
    );
  }
  return withApiUsage(userId, () => handleRequest(request, userId));
}

async function handleRequest(request: Request, userId: string) {
  const startedAt = performance.now();
  // 双通道鉴权:Web 走 cookie session,App 走 Bearer token。
  // 之前只用 getServerSession,App 的 Bearer 解不出来 → isSaved 永远 false、限流只能按 IP。

  const rateLimit = await checkRateLimit(lookupLimiter, request, userId);

  if (!rateLimit.allowed) {
    const retryAfterSec = getRetryAfterSec(rateLimit.reset);

    return NextResponse.json(
      { error: "rate limited", retryAfterSec },
      {
        status: 429,
        headers: { "Retry-After": String(retryAfterSec) }
      }
    );
  }

  const { searchParams } = new URL(request.url);
  const word = searchParams.get("word")?.trim() ?? "";
  const context = searchParams.get("context")?.trim() ?? "";

  if (!word) {
    return NextResponse.json({ error: "word is required" }, { status: 400 });
  }

  const language = await resolveRequestLanguage(
    request,
    searchParams.get("lang") ?? searchParams.get("language"),
    userId
  );
  const detectedLanguage = detectQueryLanguage(word);
  const sepMatch =
    language === "de" ? resolveGermanSeparableVerb(word, context) : null;
  const lookupTerm = sepMatch?.lemma ?? word;

  try {
    const relatedEntries = await findRelatedPhraseEntries(lookupTerm, language);
    const constructionEntry = await findConstructionEntry(lookupTerm, language);
    const relatedPhrases = relatedEntries.map((entry) => ({
      lemma: entry.lemma,
      translationZh: entry.translationZh,
      kind: entry.kind
    }));
    const lexiconEntry = await findLexiconLookupEntry(lookupTerm, language);
    if (lexiconEntry) {
      await incrementLookupCount(lexiconEntry.id);
      const payload = {
        ...mapLexiconEntryToLookupPayload(lexiconEntry, word, relatedPhrases),
        usageNote:
          constructionEntry?.explanationZh ??
          (lexiconEntry.kind === "construction" ? lexiconEntry.explanationZh : null)
      };
      return NextResponse.json(
        await withSavedState(payload, userId, language, detectedLanguage),
        { headers: lexiconHeaders(true, "lexicon", startedAt) }
      );
    }

    const creditGuard = await requireCredits(userId, ACTION_COST_MINOR.lookup_fallback);
    if (!creditGuard.ok) {
      const code = creditGuard.code;
      const status = code === "UNAUTHORIZED" ? 401 : 402;
      return NextResponse.json(
        { error: { code, message: creditsErrorMessage(code) } },
        { status, headers: lexiconHeaders(false, "external", startedAt) }
      );
    }

    const budget = await checkGlobalAiBudget("deepseek", userId, 1);
    if (!budget.allowed) {
      return aiBudgetExceededResponse();
    }

    const entry = await lookupDictionary(word, {
      language: normalizeLanguage(language),
      context: context || undefined
    });

    if (!entry) {
      reportLookupFailure(word, new Error("dictionary returned null"));
      return NextResponse.json({ error: "lookup failed" }, { status: 500 });
    }

    scheduleLexiconBackfill(entry, language);

    if (userId) {
      const spendResult = await spendCredits(
        userId,
        ACTION_COST_MINOR.lookup_fallback,
        "lookup",
        word
      );

      if (!spendResult.ok) {
        console.warn("Lookup credit spend skipped after successful fallback", {
          userId,
          word,
          balanceMinor: spendResult.balanceMinor
        });
      }
    }

    return NextResponse.json(
      await withSavedState({ ...entry, relatedPhrases }, userId, language, detectedLanguage),
      { headers: lexiconHeaders(false, "external", startedAt) }
    );
  } catch (error) {
    reportLookupFailure(word, error);
    return NextResponse.json({ error: "lookup failed" }, { status: 500 });
  }
}
