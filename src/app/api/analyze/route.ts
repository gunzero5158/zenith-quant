import { NextResponse } from "next/server";
import { createHash, randomUUID } from "node:crypto";
import YahooFinance from "yahoo-finance2";
import { fetchSingleQuote } from "@/lib/analysis/quoteService";
import { Candle, IchimokuResult } from "@/lib/analysis/indicators";
import { VolumeAnalysisResult } from "@/lib/analysis/volumeForce";
import { SupportResistanceResult } from "@/lib/analysis/supportResistance";
import { WaveAnalysisResult } from "@/lib/analysis/waveTheory";
import { ChanLunResult } from "@/lib/analysis/chanlun";
import { PatternResult } from "@/lib/analysis/patterns";
import { EntryAssessment, ScoreDetail, toLegacyScoreDetail } from "@/lib/analysis/scoring";
import { generateLocalReport } from "@/lib/analysis/fallbackReport";
import { LLMConfig } from "@/lib/analysis/llmProxy";
import { getMarketCurrencySymbol, replaceDollarPriceSymbols } from "@/lib/analysis/market";
import { fetchKabutanMarketData, getKabutanCode } from "@/lib/analysis/kabutan";
import { fetchProviderMarketData, hasConfiguredMarketDataProvider } from "@/lib/analysis/marketDataProviders";
import { fetchTencentMarketData } from "@/lib/analysis/tencent";
import { buildEastMoneyKlineUrl, fetchEastMoneyJson } from "@/lib/analysis/eastmoneyHttp";
import { fetchTonghuashunMarketData } from "@/lib/analysis/tonghuashun";
import {
  convertSymbolToEastMoneyAShareSecid,
  fetchAShareRealtimeQuote,
  mergeRealtimeQuoteIntoDailyCandles,
} from "@/lib/analysis/ashareRealtime";
import { convertSymbolToEastMoneySecid, getEastMoneySecidCandidates } from "@/lib/analysis/symbolConversion";
import {
  fetchEastMoneySymbolSuggestions,
  isSupportedEastMoneySuggestion,
  normalizeEastMoneySymbol,
  resolveInputSymbol,
} from "@/lib/analysis/symbolResolver";
import { buildDataQuality } from "@/lib/analysis/dataQuality";
import { toIsoDateKey, buildWeeklyCandles as buildWeeklyCandlesFromDaily } from "@/lib/analysis/weeklyCandles";
import { buildYahooChartCandles, YahooChartMeta, YahooChartQuoteSeries } from "@/lib/analysis/yahooChartCandles";
import { runAnalysisEngine } from "@/lib/analysis/analysisEngine";
import { EvidenceSnapshot } from "@/lib/analysis/evidence";
import { buildStrategyAdvice, StrategyAdvice } from "@/lib/analysis/strategyAdvice";
import { requestValidatedReport } from "@/lib/analysis/modelReport";
import {
  applyAnalysisQuoteSnapshot,
  getShanghaiDateKey,
  parseAnalysisQuoteSnapshot,
  shouldRefreshForQuoteSnapshot,
} from "@/lib/analysis/analysisQuoteSnapshot";
import {
  isMarketDataCacheReusable,
  MARKET_DATA_CACHE_MAX_RETENTION_MS,
} from "@/lib/analysis/analysisCache";
import { runSequentialProviderChain } from "@/lib/analysis/providerCircuitBreaker";
import { getMarketDataPriority, MarketDataProvider } from "@/lib/analysis/marketDataPriority";
import { DEFAULT_ANALYSIS_MODE, isAnalysisMode } from "@/lib/analysis/analysisMode";
import { fetchYahooJsonViaWindows } from "@/lib/analysis/windowsHttpFallback";
import { AI_NATIVE_SYSTEM_BOUNDARY, buildAiNativeAnalystPrompt } from "@/lib/analysis/aiNativeAnalysisPrompt";
import { validateAiAnalysisResult, toLegacyAiScoreDetail } from "@/lib/analysis/aiAnalysisResult";
import { composeAiNativeReport } from "@/lib/analysis/aiNativeReportComposition";
import { requestGeminiDecision, recentSeries } from "@/lib/analysis/geminiDecision";
import type { GeminiConfig } from "@/lib/analysis/geminiClient";
import { buildGeminiReportPrompt, GEMINI_REPORT_SYSTEM_BOUNDARY, mergeGeminiDecisionWithReport } from "@/lib/analysis/geminiReportPrompt";

export const maxDuration = 300;

const yahooFinance = new YahooFinance();
const EAST_MONEY_KLINE_HOSTS = [
  "push2his.eastmoney.com",
  "1.push2his.eastmoney.com",
  "2.push2his.eastmoney.com",
  "3.push2his.eastmoney.com",
  "4.push2his.eastmoney.com",
  "5.push2his.eastmoney.com",
  "6.push2his.eastmoney.com",
  "7.push2his.eastmoney.com",
  "8.push2his.eastmoney.com",
  "9.push2his.eastmoney.com",
  "10.push2his.eastmoney.com",
];
const EAST_MONEY_TIMEOUT_MS = 3000;
const EAST_MONEY_MAX_HOSTS_PER_REQUEST = 3;
const EAST_MONEY_MAX_TIMEOUT_HOSTS = 2; // a timeout is a strong signal: try at most one more host
const EAST_MONEY_OVERALL_BUDGET_MS = 10000;
const EAST_MONEY_DAILY_CANDLE_LIMIT = 800;
const EAST_MONEY_WEEKLY_CANDLE_LIMIT = 520;

const SUPPORTED_LANGUAGES = ["zh-CN", "zh-TW", "en", "ja"];

// Per-instance cache for normalized market data and its derived technical snapshot.
function chartFrame(frame: Parameters<typeof recentSeries>[0]): TechnicalIndicators {
  return {
    ema5: frame.ema5,
    ema10: frame.ema10,
    ema20: frame.ema20,
    ema60: frame.ema60,
    ema120: frame.ema120,
    ema200: frame.ema200,
    bollUpper: frame.boll.upper,
    bollMiddle: frame.boll.middle,
    bollLower: frame.boll.lower,
    macdDif: frame.macd.dif,
    macdDea: frame.macd.dea,
    macdHist: frame.macd.hist,
    kdjK: frame.kdj.k,
    kdjD: frame.kdj.d,
    kdjJ: frame.kdj.j,
    rsi: frame.rsi,
    atr: frame.atr,
    ichimoku: frame.ichimoku,
  };
}

interface TechnicalIndicators {
  ema5: number[];
  ema10: number[];
  ema20: number[];
  ema60: number[];
  ema120: number[];
  ema200: number[];
  bollUpper: number[];
  bollMiddle: number[];
  bollLower: number[];
  macdDif: number[];
  macdDea: number[];
  macdHist: number[];
  kdjK: number[];
  kdjD: number[];
  kdjJ: number[];
  rsi: number[];
  atr: number[];
  ichimoku: IchimokuResult;
}

interface CacheEntry {
  timestamp: number;
  data: {
    dailyCandles: Candle[];
    weeklyCandles: Candle[];
    indicators: TechnicalIndicators;
    weeklyIndicators: TechnicalIndicators;
    series: {daily: ReturnType<typeof recentSeries>; weekly: ReturnType<typeof recentSeries>};
    patterns: PatternResult;
    wave: WaveAnalysisResult;
    chanlun: ChanLunResult;
    sr: SupportResistanceResult;
    score: ScoreDetail;
    price: number;
    changePercent: number;
    companyName: string;
    companyNameEn?: string;
    volumeAnalysis: VolumeAnalysisResult;
    snapshot: EvidenceSnapshot;
    entryAssessment: EntryAssessment;
    legacyComparison: EntryAssessment;
    strategyAdvice: StrategyAdvice;
    isMock?: boolean;
    dataSource?: 'yahoo' | 'yahoo-chart' | 'eastmoney' | 'tonghuashun' | 'kabutan' | 'tencent' | 'twelve-data' | 'fmp' | 'provider' | 'mock';
  };
}

const techCache: Record<string, CacheEntry> = {};
const TECH_CACHE_MAX_ENTRIES = 50;
// Coalesce concurrent requests for the same symbol into a single upstream fetch.
const inflightTechFetches = new Map<string, Promise<CacheEntry["data"]>>();
const MIN_REAL_DAILY_CANDLES = 20;

function pruneTechCache(now: number): void {
  const keys = Object.keys(techCache);
  for (const key of keys) {
    if (now - techCache[key].timestamp > MARKET_DATA_CACHE_MAX_RETENTION_MS) {
      delete techCache[key];
    }
  }

  // Evict oldest entries until we are below the cap.
  while (Object.keys(techCache).length >= TECH_CACHE_MAX_ENTRIES) {
    let oldestKey: string | null = null;
    let oldestTimestamp = Infinity;
    for (const key of Object.keys(techCache)) {
      if (techCache[key].timestamp < oldestTimestamp) {
        oldestTimestamp = techCache[key].timestamp;
        oldestKey = key;
      }
    }
    if (!oldestKey) break;
    delete techCache[oldestKey];
  }
}

interface YahooQuote {
  longName?: string;
  shortName?: string;
  regularMarketPrice?: number;
  regularMarketChangePercent?: number;
}

interface YahooHistoricalCandle {
  date: Date | string;
  open?: number;
  high?: number;
  low?: number;
  close?: number;
  volume?: number;
}

interface EastMoneyNameResponse {
  data?: {
    f58?: string;
  };
}

type AnalysisDataSource = NonNullable<CacheEntry["data"]["dataSource"]>;

interface MarketDataResult {
  dailyCandles: Candle[];
  weeklyCandles: Candle[];
  companyName: string;
  companyNameEn?: string;
  changePercent: number;
  dataSource: Exclude<AnalysisDataSource, "mock" | "provider">;
}

interface YahooChartResponse {
  chart?: {
    result?: Array<{
      meta?: YahooChartMeta;
      timestamp?: number[];
      indicators?: {
        quote?: YahooChartQuoteSeries[];
      };
    }>;
    error?: {
      description?: string;
    } | null;
  };
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isYahooHistoricalCandle(candle: YahooHistoricalCandle): candle is Required<YahooHistoricalCandle> {
  return (
    candle.open !== undefined &&
    candle.high !== undefined &&
    candle.low !== undefined &&
    candle.close !== undefined &&
    candle.volume !== undefined
  );
}

async function fetchYahooSdkMarketData(symbol: string): Promise<MarketDataResult> {
  const fourYearsAgo = new Date();
  fourYearsAgo.setFullYear(fourYearsAgo.getFullYear() - 4);
  const tenYearsAgo = new Date();
  tenYearsAgo.setFullYear(tenYearsAgo.getFullYear() - 10);
  const today = new Date();
  const [quote, dailyRaw, weeklyRaw] = await Promise.all([
    yahooFinance.quote(symbol) as Promise<YahooQuote>,
    yahooFinance.historical(symbol, { period1: fourYearsAgo, period2: today, interval: "1d" }) as Promise<YahooHistoricalCandle[]>,
    yahooFinance.historical(symbol, { period1: tenYearsAgo, period2: today, interval: "1wk" }) as Promise<YahooHistoricalCandle[]>,
  ]);
  const dailyCandles = dailyRaw.filter(isYahooHistoricalCandle).map((candle) => ({
    date: candle.date,
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
    volume: candle.volume,
  }));
  if (dailyCandles.length < MIN_REAL_DAILY_CANDLES) {
    throw new Error(`Yahoo returned fewer than ${MIN_REAL_DAILY_CANDLES} daily candles`);
  }
  const weeklyCandles = weeklyRaw.filter(isYahooHistoricalCandle).map((candle) => ({
    date: candle.date,
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
    volume: candle.volume,
  }));
  const companyName = quote?.longName || quote?.shortName || symbol;
  return {
    dailyCandles,
    weeklyCandles,
    companyName,
    companyNameEn: companyName,
    changePercent: quote?.regularMarketChangePercent || 0,
    dataSource: "yahoo",
  };
}

async function fetchEastMoneyMarketData(symbol: string): Promise<MarketDataResult> {
  let lastError: unknown = null;
  for (const secid of getEastMoneySecidCandidates(symbol)) {
    try {
      const [dailyCandles, weeklyFetched] = await Promise.all([
        fetchReliableEastMoneyKlines(secid, false),
        fetchReliableEastMoneyKlines(secid, true).catch(() => null),
      ]);
      if (dailyCandles.length < MIN_REAL_DAILY_CANDLES) continue;
      const weeklyCandles = weeklyFetched ?? buildWeeklyCandlesFromDaily(dailyCandles);
      const last = dailyCandles.at(-1)!;
      const previous = dailyCandles.at(-2) || last;
      let companyName = symbol;
      try {
        const response = await fetch(`https://push2.eastmoney.com/api/qt/stock/get?secid=${secid}&fields=f58`, {
          signal: AbortSignal.timeout(2500),
          headers: { Referer: "https://quote.eastmoney.com/" },
        });
        if (response.ok) {
          const data = await response.json() as EastMoneyNameResponse;
          companyName = data.data?.f58 || symbol;
        }
      } catch {
        // The K-line response is valid even if the optional display name fails.
      }
      return {
        dailyCandles,
        weeklyCandles,
        companyName,
        changePercent: previous.close ? ((last.close - previous.close) / previous.close) * 100 : 0,
        dataSource: "eastmoney",
      };
    } catch (error: unknown) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`EastMoney returned no usable data for ${symbol}`);
}

async function fetchMarketDataFromProvider(provider: MarketDataProvider, symbol: string): Promise<MarketDataResult | null> {
  if (provider === "yahoo") return fetchYahooSdkMarketData(symbol);
  if (provider === "yahoo-chart") {
    const data = await fetchYahooChartCandles(symbol);
    return { ...data, dataSource: "yahoo-chart" };
  }
  if (provider === "eastmoney") return fetchEastMoneyMarketData(symbol);
  if (provider === "tonghuashun") {
    const data = await fetchTonghuashunMarketData(symbol);
    return data ? { ...data, companyNameEn: "", dataSource: "tonghuashun" } : null;
  }
  if (provider === "tencent") {
    const data = await fetchTencentMarketData(symbol);
    return data ? { ...data, companyNameEn: "", dataSource: "tencent" } : null;
  }
  if (provider === "kabutan") {
    if (!getKabutanCode(symbol)) return null;
    const data = await fetchKabutanMarketData(symbol);
    return { ...data, companyNameEn: "", dataSource: "kabutan" };
  }
  if (!hasConfiguredMarketDataProvider()) return null;
  const data = await fetchProviderMarketData(symbol);
  return data
    ? {
        ...data,
        companyName: data.companyName || symbol,
        companyNameEn: "",
        dataSource: data.source,
      }
    : null;
}

async function fetchMarketDataByPriority(symbol: string): Promise<MarketDataResult | null> {
  const result = await runSequentialProviderChain(
    getMarketDataPriority(symbol),
    (provider) => fetchMarketDataFromProvider(provider, symbol),
    {
      onFailure: (provider, error) => {
        if (error) console.warn(`${provider} market data failed for ${symbol}:`, error);
      },
    },
  );

  if (!result) return null;
  // Some quote feeds only expose ~140 daily bars. Prefer a complete history
  // from the next source when equally current. Never splice adjusted series.
  const first = result.value;
  if (first.dailyCandles.length < 200) {
    const providers = getMarketDataPriority(symbol);
    const next = providers[providers.indexOf(result.provider) + 1];
    if (next) {
      const backup = await runSequentialProviderChain([next], provider => fetchMarketDataFromProvider(provider, symbol));
      const other = backup?.value;
      if (other && other.dailyCandles.length >= 200 &&
          other.weeklyCandles.length >= first.weeklyCandles.length &&
          toIsoDateKey(other.dailyCandles.at(-1)!.date) >= toIsoDateKey(first.dailyCandles.at(-1)!.date)) return other;
    }
  }
  console.log(`Successfully loaded ${symbol} market data from ${result.value.dataSource}`);
  return result.value;
}

const KNOWN_COMPANY_NAMES: Record<string, string> = {
  AAPL: "Apple Inc.",
  APP: "AppLovin",
  "0700.HK": "腾讯控股",
  "700.HK": "腾讯控股",
  "600519.SS": "贵州茅台",
  "600519.SH": "贵州茅台",
  "600519": "贵州茅台",
  "9984.T": "ソフトバンクグループ",
};

function stripMockNameSuffix(name: string): string {
  return name
    .replace(/\s*\([^)]*(?:模拟数据|模拟股票)[^)]*\)\s*$/u, "")
    .trim();
}

function companyNameLooksLikeSymbol(symbol: string, name: string): boolean {
  const stripped = stripMockNameSuffix(name);
  if (!stripped) return true;
  if (/模拟股票/u.test(name)) return true;

  const cleanSymbol = symbol.trim().toUpperCase();
  const baseSymbol = cleanSymbol.replace(/\.(SS|SH|SZ|HK|T)$/u, "").replace(/^0+(?=\d)/u, "");
  const normalizedName = stripped.toUpperCase().replace(/[\s._-]/gu, "");
  const normalizedSymbol = cleanSymbol.replace(/[\s._-]/gu, "");
  const normalizedBase = baseSymbol.replace(/[\s._-]/gu, "");

  return normalizedName === normalizedSymbol || normalizedName === normalizedBase;
}

function knownCompanyName(symbol: string): string | null {
  const clean = symbol.trim().toUpperCase();
  const hkPadded = clean.endsWith(".HK") ? `${clean.split(".")[0].padStart(4, "0")}.HK` : clean;
  const hkUnpadded = clean.endsWith(".HK") ? `${String(Number(clean.split(".")[0]))}.HK` : clean;

  return KNOWN_COMPANY_NAMES[clean]
    || KNOWN_COMPANY_NAMES[hkPadded]
    || KNOWN_COMPANY_NAMES[hkUnpadded]
    || null;
}

function isChineseMarketSymbol(symbol: string): boolean {
  const clean = symbol.trim().toUpperCase();
  return (
    clean.endsWith(".SS") ||
    clean.endsWith(".SH") ||
    clean.endsWith(".SZ") ||
    clean.endsWith(".HK") ||
    /^\d{6}$/.test(clean)
  );
}

function containsCjk(value: string): boolean {
  return /[\u3400-\u9FFF]/u.test(value);
}

async function fetchEastMoneyCompanyName(symbol: string): Promise<string | null> {
  const clean = symbol.trim().toUpperCase();
  const secid = convertSymbolToEastMoneySecid(clean);

  if (secid) {
    try {
      const res = await fetch(`https://push2.eastmoney.com/api/qt/stock/get?secid=${secid}&fields=f58`, {
        signal: AbortSignal.timeout(2500),
        headers: {
          "Referer": "https://quote.eastmoney.com/",
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        },
      });
      if (res.ok) {
        const data = await res.json() as EastMoneyNameResponse;
        const name = data?.data?.f58?.trim();
        if (name && !companyNameLooksLikeSymbol(clean, name)) return name;
      }
    } catch {
      // The search endpoint below is a lightweight backup for display names.
    }
  }

  const base = clean.replace(/\.(SS|SH|SZ|HK|T)$/u, "");
  const queries = Array.from(new Set([clean, base, base.replace(/^0+(?=\d)/u, "")].filter(Boolean)));

  for (const query of queries) {
    try {
      const match = (await fetchEastMoneySymbolSuggestions(query)).find((item) =>
        item.Name && isSupportedEastMoneySuggestion(item) && normalizeEastMoneySymbol(item) === clean
      );
      if (match?.Name) return match.Name.trim();
    } catch {
      // Keep falling through to known-name map.
    }
  }

  return null;
}

async function improveCompanyName(symbol: string, currentName: string, englishName: string, isMock: boolean): Promise<string> {
  const currentBase = stripMockNameSuffix(currentName);
  const englishBase = stripMockNameSuffix(englishName);
  const shouldPreferLocalName = isChineseMarketSymbol(symbol);

  if (shouldPreferLocalName && currentBase && containsCjk(currentBase) && !companyNameLooksLikeSymbol(symbol, currentBase)) {
    return isMock && !/模拟/u.test(currentBase) ? `${currentBase} (模拟数据)` : currentBase;
  }

  // Fetch the EastMoney name at most once and reuse the result below.
  let eastMoneyName: string | null | undefined;
  const getEastMoneyName = async (): Promise<string | null> => {
    if (eastMoneyName === undefined) {
      eastMoneyName = await fetchEastMoneyCompanyName(symbol);
    }
    return eastMoneyName;
  };

  const localMarketName = shouldPreferLocalName ? await getEastMoneyName() : null;
  if (localMarketName) {
    return isMock && !/模拟/u.test(localMarketName) ? `${localMarketName} (模拟数据)` : localMarketName;
  }

  let resolved = companyNameLooksLikeSymbol(symbol, currentName) ? "" : currentBase;

  if (!resolved && englishBase && !companyNameLooksLikeSymbol(symbol, englishBase)) {
    resolved = englishBase;
  }
  if (!resolved) {
    resolved = await getEastMoneyName() || knownCompanyName(symbol) || currentBase || symbol;
  }

  if (isMock && !/模拟/u.test(resolved)) {
    return `${resolved} (模拟数据)`;
  }
  return resolved;
}

class MarketUnavailable extends Error {}

export async function POST(request: Request) {
  const reportDeadline = Date.now() + 270_000;
  try {
    const body = await request.json();
    const { symbol, llmConfig, geminiConfig, language, useFallback, quoteSnapshot, analysisMode: requestedAnalysisMode } = body as {
      symbol: string;
      llmConfig?: LLMConfig;
      geminiConfig?: GeminiConfig;
      language?: string;
      useFallback?: boolean;
      quoteSnapshot?: unknown;
      analysisMode?: unknown;
    };

    if (!symbol) {
      return NextResponse.json({ error: "Missing stock symbol" }, { status: 400 });
    }
    if (typeof symbol !== "string" || symbol.trim().length < 1 || symbol.trim().length > 20) {
      return NextResponse.json({ error: "Invalid stock symbol" }, { status: 400 });
    }
    if (llmConfig !== undefined && llmConfig !== null && (typeof llmConfig !== "object" || Array.isArray(llmConfig))) {
      return NextResponse.json({ error: "Invalid llmConfig: expected an object" }, { status: 400 });
    }
    if (geminiConfig !== undefined && geminiConfig !== null && (typeof geminiConfig !== "object" || Array.isArray(geminiConfig))) {
      return NextResponse.json({ error: "Invalid geminiConfig: expected an object" }, { status: 400 });
    }
    if (requestedAnalysisMode !== undefined && !isAnalysisMode(requestedAnalysisMode)) {
      return NextResponse.json({ error: "Invalid analysisMode" }, { status: 400 });
    }

    const effectiveLang = typeof language === "string" && SUPPORTED_LANGUAGES.includes(language) ? language : "zh-CN";
    const analysisMode = requestedAnalysisMode ?? DEFAULT_ANALYSIS_MODE;
    if (analysisMode === "ai-native" && !llmConfig?.apiKey) {
      const message = effectiveLang === "en"
        ? "LLM Native mode requires an API key. Configure a model in Settings."
        : effectiveLang === "ja"
          ? "LLM判断モードにはAPIキーが必要です。設定でモデルを構成してください。"
          : "纯 LLM 分析需要 API Key，请先在大模型配置中完成设置。";
      return NextResponse.json({ error: message }, { status: 400 });
    }
    if (analysisMode === "gemini-decision" && (!geminiConfig?.apiKey || !llmConfig?.apiKey)) {
      const message = effectiveLang === "en"
        ? "Gemini Decision mode requires both a Gemini API key and an LLM API key. Configure them in Settings."
        : effectiveLang === "ja"
          ? "Gemini 判定モードには Gemini の API キーと LLM の API キーの両方が必要です。設定で構成してください。"
          : "Gemini 决策模式需要同时配置 Gemini API Key 和大模型 API Key，请先在设置中完成配置。";
      return NextResponse.json({ error: message }, { status: 400 });
    }

    const requestedSymbol = symbol.trim().toUpperCase();
    const cleanSymbol = await resolveInputSymbol(requestedSymbol);
    // Technical data is language-independent, so cache purely by symbol.
    const cacheKey = cleanSymbol;
    const currencySymbol = getMarketCurrencySymbol(cleanSymbol);
    if (body.candlesOnly === true) {
      const cached = techCache[cacheKey];
      const market = cached && !body.refreshMarketData && isMarketDataCacheReusable(cleanSymbol, cached.timestamp, Date.now())
        ? cached.data : await fetchMarketDataByPriority(cleanSymbol);
      if (!market?.dailyCandles.length) throw new MarketUnavailable();
      const dailyCandles = market.dailyCandles.map(c => ({ ...c, date: toIsoDateKey(c.date) }))
        .sort((a,b) => a.date.localeCompare(b.date));
      const { latestDailyDate, dailyBarComplete } = buildDataQuality({
        symbol: cleanSymbol, asOf: new Date().toISOString(), dailySamples: dailyCandles.length,
        weeklySamples: market.weeklyCandles.length, latestDailyDate: dailyCandles.at(-1)!.date,
      });
      return NextResponse.json({symbol: cleanSymbol, dailyCandles, dataSource: market.dataSource, isMock: false,
        dataQuality: { latestDailyDate, dailyBarComplete }});
    }
    const now = Date.now();
    const isAShareRequest = convertSymbolToEastMoneyAShareSecid(cleanSymbol) !== null;
    const analysisQuoteSnapshot = isAShareRequest
      ? parseAnalysisQuoteSnapshot(quoteSnapshot, requestedSymbol)
      : null;
    const inflightKey = analysisQuoteSnapshot
      ? `${cacheKey}:${analysisQuoteSnapshot.price}:${analysisQuoteSnapshot.change}`
      : cacheKey;

    let techData: CacheEntry["data"];

    // Trading data expires after ten minutes during a session and at the next session boundary while closed.
    if (techCache[cacheKey] && (body.refreshMarketData === true ||
      !isMarketDataCacheReusable(cleanSymbol, techCache[cacheKey].timestamp, now))) {
      delete techCache[cacheKey];
    }
    if (
      techCache[cacheKey]
      && shouldRefreshForQuoteSnapshot(techCache[cacheKey].data.price, analysisQuoteSnapshot)
    ) {
      delete techCache[cacheKey];
    }

    // Check if technical data is cached. Mock/demo data is intentionally not reused:
    // a temporary provider outage should not poison later real-data analyses.
    if (techCache[cacheKey] && !techCache[cacheKey].data.isMock) {
      techData = techCache[cacheKey].data;
    } else {
      if (techCache[cacheKey]?.data.isMock) {
        delete techCache[cacheKey];
      }

      // Coalesce concurrent requests for the same symbol into a single upstream fetch.
      const existingFetch = inflightTechFetches.get(inflightKey);
      if (existingFetch) {
        techData = await existingFetch;
      } else {
        const techDataPromise = (async (): Promise<CacheEntry["data"]> => {
        // Fetch stock data using the configured market-specific provider order.
        let dailyCandles: Candle[] = [];
        let weeklyCandles: Candle[] = [];
        let companyName = cleanSymbol;
        let companyNameEn = "";
        let changePercent = 0;
        const isMock = false;
        let dataSource: 'yahoo' | 'yahoo-chart' | 'eastmoney' | 'tonghuashun' | 'kabutan' | 'tencent' | 'twelve-data' | 'fmp' | 'provider' | 'mock' = 'yahoo';
        const realtimeQuotePromise = isAShareRequest
          ? fetchAShareRealtimeQuote(cleanSymbol).catch(() => null).then(async quote => {
              if (quote || analysisQuoteSnapshot) return quote;
              // Preserve the quotes endpoint's secondary sources without a browser round trip.
              const backup = await fetchSingleQuote(cleanSymbol).catch(() => null);
              return backup ? applyAnalysisQuoteSnapshot(null, { symbol: cleanSymbol,
                price: backup.price, change: backup.change }, getShanghaiDateKey(now)) : null;
            })
          : Promise.resolve(null);

        const marketData = await fetchMarketDataByPriority(cleanSymbol);
        if (marketData) {
          dailyCandles = marketData.dailyCandles;
          weeklyCandles = marketData.weeklyCandles;
          companyName = marketData.companyName;
          companyNameEn = marketData.companyNameEn || "";
          changePercent = marketData.changePercent;
          dataSource = marketData.dataSource;
        } else {
          throw new MarketUnavailable();
        }

        if (!isMock && isAShareRequest) {
          const realtimeQuote = applyAnalysisQuoteSnapshot(
            await realtimeQuotePromise,
            analysisQuoteSnapshot,
            getShanghaiDateKey(now),
          );
          if (realtimeQuote) {
            changePercent = realtimeQuote.changePercent;
            dailyCandles = mergeRealtimeQuoteIntoDailyCandles(dailyCandles, realtimeQuote);
            if (realtimeQuote.name && companyName === cleanSymbol) {
              companyName = realtimeQuote.name;
            }
            console.log(`Applied A-share realtime quote from ${realtimeQuote.source} for: ${cleanSymbol}`);
          }
        }

        companyName = await improveCompanyName(cleanSymbol, companyName, companyNameEn, isMock);

        // 3. Run the pure analysis engine from the synchronized candle snapshot.
        const engine = runAnalysisEngine({
          symbol: cleanSymbol,
          dailyCandles,
          weeklyCandles,
          asOf: new Date(now).toISOString(),
          language: effectiveLang,
        });

        // Save to tech data structure
        const freshData: CacheEntry["data"] = {
          dailyCandles: engine.dailyCandles,
          weeklyCandles: engine.weeklyCandles,
          price: engine.snapshot.price,
          changePercent,
          companyName,
          companyNameEn,
          indicators: chartFrame(engine.daily),
          weeklyIndicators: chartFrame(engine.weekly),
          series: {daily: recentSeries(engine.daily), weekly: recentSeries(engine.weekly)},
          patterns: engine.patterns,
          wave: engine.wave,
          chanlun: engine.chanlun,
          sr: engine.supportResistance,
          score: engine.legacyScore,
          volumeAnalysis: engine.daily.volume,
          snapshot: engine.snapshot,
          entryAssessment: engine.entryAssessment,
          legacyComparison: engine.legacyComparison,
          strategyAdvice: engine.strategyAdvice,
          isMock,
          dataSource,
        };

          if (!freshData.isMock) {
            pruneTechCache(Date.now());
            techCache[cacheKey] = {
              timestamp: now,
              data: freshData,
            };
          }

          return freshData;
        })();

        inflightTechFetches.set(inflightKey, techDataPromise);
        try {
          techData = await techDataPromise;
        } finally {
          inflightTechFetches.delete(inflightKey);
        }
      }
    }

    const decisionMetadata = {
      legacyComparison: techData.legacyComparison,
      decisionId: randomUUID(),
      decisionTime: new Date().toISOString(),
      snapshotId: createHash("sha256").update(JSON.stringify({
        symbol: cleanSymbol, source: techData.dataSource,
        daily: techData.dailyCandles, weekly: techData.weeklyCandles,
        dailyComplete: techData.snapshot.dataQuality.dailyBarComplete,
        weeklyComplete: techData.snapshot.dataQuality.weeklyBarComplete,
      })).digest("hex"),
    };

    let fallbackReason: string | undefined;
    if (analysisMode === "ai-native") {

      try {
        const prompt = buildAiNativeAnalystPrompt({
          snapshot: techData.snapshot,
          dailyCandles: techData.dailyCandles,
          weeklyCandles: techData.weeklyCandles,
          language: effectiveLang,
          currencySymbol,
        });
        const aiResult = await requestValidatedReport(prompt, llmConfig!, AI_NATIVE_SYSTEM_BOUNDARY,
          value => validateAiAnalysisResult(value, techData.snapshot, effectiveLang as "zh-CN" | "zh-TW" | "en" | "ja"), reportDeadline);
        const report = composeAiNativeReport(aiResult, effectiveLang);

        return NextResponse.json({
          ...decisionMetadata,
          symbol: cleanSymbol,
          companyName: techData.companyName,
          companyNameEn: techData.companyNameEn,
          price: techData.price,
          changePercent: techData.changePercent,
          score: toLegacyAiScoreDetail(aiResult.scoreAssessment),
          entryAssessment: aiResult.scoreAssessment,
          strategyAdvice: aiResult.strategyAdvice,
          // The deterministic rule result costs nothing here and lets every analysis
          // add a sample to the rule track of the validation log.
          ruleBaseline: techData.entryAssessment,
          dataQuality: techData.snapshot.dataQuality,
          dailyCandles: techData.dailyCandles,
          weeklyCandles: techData.weeklyCandles,
          indicators: techData.indicators,
          weeklyIndicators: techData.weeklyIndicators,
          patterns: techData.patterns,
          wave: techData.wave,
          chanlun: techData.chanlun,
          sr: techData.sr,
          volumeAnalysis: techData.volumeAnalysis,
          reportOverview: replaceDollarPriceSymbols(report.overview, currencySymbol),
          reportRecommendation: replaceDollarPriceSymbols(report.recommendation, currencySymbol),
          reportTechnical: replaceDollarPriceSymbols(report.technicalAnalysis, currencySymbol),
          isLLMUsed: true,
          isMock: false,
          dataSource: techData.dataSource,
          currencySymbol,
          analysisMode,
        });
      } catch (err: unknown) {
        console.error("LLM Native analysis failed:", err);
        const prefix = effectiveLang === "en"
          ? "LLM Native analysis failed"
          : effectiveLang === "ja"
            ? "LLM判断に失敗しました"
            : "纯 LLM 分析失败";
        if (useFallback !== true) return NextResponse.json({ error: `${prefix}: ${summarizeLLMError(err)}` }, { status: 502 });
        fallbackReason = prefix;
      }
    }

    if (analysisMode === "gemini-decision") {
      let stage: "gemini" | "report" = "gemini";
      try {
        const decision = await requestGeminiDecision(techData, geminiConfig!, reportDeadline);
        stage = "report";
        const prompt = buildGeminiReportPrompt({
          snapshot: techData.snapshot,
          decision,
          dailyCandles: techData.dailyCandles,
          weeklyCandles: techData.weeklyCandles,
          language: effectiveLang,
          currencySymbol,
        });
        const lang = effectiveLang as "zh-CN" | "zh-TW" | "en" | "ja";
        const aiResult = await requestValidatedReport(prompt, llmConfig!, GEMINI_REPORT_SYSTEM_BOUNDARY,
          value => validateAiAnalysisResult(mergeGeminiDecisionWithReport(decision, value, lang), techData.snapshot, lang), reportDeadline);
        const report = composeAiNativeReport(aiResult, effectiveLang);

        return NextResponse.json({
          ...decisionMetadata,
          symbol: cleanSymbol,
          companyName: techData.companyName,
          companyNameEn: techData.companyNameEn,
          price: techData.price,
          changePercent: techData.changePercent,
          score: toLegacyAiScoreDetail(aiResult.scoreAssessment),
          entryAssessment: aiResult.scoreAssessment,
          strategyAdvice: aiResult.strategyAdvice,
          // The deterministic rule result costs nothing here and lets every analysis
          // add a sample to the rule track of the validation log.
          ruleBaseline: techData.entryAssessment,
          geminiDecision: decision,
          dataQuality: techData.snapshot.dataQuality,
          dailyCandles: techData.dailyCandles,
          weeklyCandles: techData.weeklyCandles,
          indicators: techData.indicators,
          weeklyIndicators: techData.weeklyIndicators,
          patterns: techData.patterns,
          wave: techData.wave,
          chanlun: techData.chanlun,
          sr: techData.sr,
          volumeAnalysis: techData.volumeAnalysis,
          reportOverview: replaceDollarPriceSymbols(report.overview, currencySymbol),
          reportRecommendation: replaceDollarPriceSymbols(report.recommendation, currencySymbol),
          reportTechnical: replaceDollarPriceSymbols(report.technicalAnalysis, currencySymbol),
          isLLMUsed: true,
          isMock: false,
          dataSource: techData.dataSource,
          currencySymbol,
          analysisMode,
        });
      } catch (err: unknown) {
        console.error(`Gemini Decision analysis failed at the ${stage} stage:`, err);
        const prefix = stage === "gemini"
          ? effectiveLang === "en"
            ? "Gemini decision failed"
            : effectiveLang === "ja"
              ? "Gemini の判断に失敗しました"
              : "Gemini 决策失败"
          : effectiveLang === "en"
            ? "Gemini decision succeeded, but the LLM report failed"
            : effectiveLang === "ja"
              ? "Gemini の判断は成功しましたが、LLM レポートの生成に失敗しました"
              : "Gemini 决策已完成，但大模型报告生成失败";
        if (useFallback !== true) return NextResponse.json({ error: `${prefix}: ${summarizeLLMError(err)}` }, { status: 502 });
        fallbackReason = prefix;
      }
    }

    // Localized prose is request-specific even when the technical snapshot came from cache.
    const localizedStrategyAdvice = buildStrategyAdvice(
      techData.snapshot,
      techData.entryAssessment,
      effectiveLang
    );
    const localReport = () => generateLocalReport({
      snapshot: techData.snapshot,
      entryAssessment: techData.entryAssessment,
      strategyAdvice: localizedStrategyAdvice,
    }, effectiveLang);

    const report = localReport();
    const warning = fallbackReason ? "**" + fallbackReason + " · " +
      (effectiveLang === "en" ? "Local rules fallback" : effectiveLang === "ja" ? "ローカルルールで代替" : "已切换为纯规则兜底") + "**\n\n" : "";
    const reportOverview = warning + replaceDollarPriceSymbols(report.overview, currencySymbol);
    const reportRecommendation = replaceDollarPriceSymbols(report.recommendation, currencySymbol);
    const reportTechnical = replaceDollarPriceSymbols(report.technicalAnalysis, currencySymbol);
    const responseScore = toLegacyScoreDetail(techData.entryAssessment);

    return NextResponse.json({
      ...decisionMetadata,
      symbol: cleanSymbol,
      companyName: techData.companyName,
      companyNameEn: techData.companyNameEn,
      price: techData.price,
      changePercent: techData.changePercent,
      score: responseScore,
      entryAssessment: techData.entryAssessment,
      ruleBaseline: techData.entryAssessment,
      strategyAdvice: localizedStrategyAdvice,
      dataQuality: techData.snapshot.dataQuality,
      fallbackReason,
      dailyCandles: techData.dailyCandles,
      weeklyCandles: techData.weeklyCandles,
      indicators: techData.indicators,
      weeklyIndicators: techData.weeklyIndicators,
      patterns: techData.patterns,
      wave: techData.wave,
      chanlun: techData.chanlun,
      sr: techData.sr,
      volumeAnalysis: techData.volumeAnalysis,
      reportOverview,
      reportRecommendation,
      reportTechnical,
      isLLMUsed: false,
      isMock: techData.isMock,
      dataSource: techData.dataSource,
      currencySymbol,
      analysisMode: "rule-only",
    });
  } catch (error: unknown) {
    if (error instanceof MarketUnavailable) return NextResponse.json({ error: "Live market data unavailable" }, {status: 503});
    console.error("API Analyze main thread error:", error);
    return NextResponse.json({ error: getErrorMessage(error) || "Internal Server Error" }, { status: 500 });
  }
}

function summarizeLLMError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const withoutHtml = raw
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (/524|timeout occurred|cloudflare/i.test(withoutHtml)) {
    return "LLM endpoint timeout (524).";
  }

  return withoutHtml.slice(0, 240) || "LLM request failed.";
}

async function fetchYahooChartCandles(symbol: string): Promise<{
  dailyCandles: Candle[];
  weeklyCandles: Candle[];
  companyName: string;
  companyNameEn: string;
  price: number;
  changePercent: number;
}> {
  const [daily, weekly] = await Promise.all([
    fetchYahooChartRange(symbol, "5y", "1d"),
    fetchYahooChartRange(symbol, "10y", "1wk"),
  ]);

  if (daily.candles.length < MIN_REAL_DAILY_CANDLES) {
    throw new Error(`Yahoo Chart returned insufficient daily data for ${symbol}`);
  }

  const lastCandle = daily.candles[daily.candles.length - 1];
  const prevCandle = daily.candles[daily.candles.length - 2] || lastCandle;
  const price = daily.meta.regularMarketPrice || lastCandle.close;
  const changePercent = prevCandle.close ? ((price - prevCandle.close) / prevCandle.close) * 100 : 0;
  const companyName = daily.meta.longName || daily.meta.shortName || symbol;

  return {
    dailyCandles: daily.candles,
    weeklyCandles: weekly.candles,
    companyName,
    companyNameEn: companyName,
    price,
    changePercent,
  };
}

async function fetchYahooChartRange(
  symbol: string,
  range: "5y" | "10y",
  interval: "1d" | "1wk"
): Promise<{ candles: Candle[]; meta: NonNullable<NonNullable<YahooChartResponse["chart"]>["result"]>[number]["meta"] & {} }> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=${interval}`;
  let data: YahooChartResponse;
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(8000),
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Accept": "application/json",
      },
    });

    if (!res.ok) {
      throw new Error(`Yahoo Chart request failed (${res.status})`);
    }
    data = await res.json() as YahooChartResponse;
  } catch (error: unknown) {
    if (process.platform !== "win32") throw error;
    console.warn(`Yahoo Chart Node request failed for ${symbol}; retrying through Windows HTTP stack.`);
    data = await fetchYahooJsonViaWindows<YahooChartResponse>(url, 12000);
  }
  const result = data.chart?.result?.[0];
  const quote = result?.indicators?.quote?.[0];
  const timestamps = result?.timestamp || [];

  if (!result || !quote || timestamps.length === 0) {
    throw new Error(data.chart?.error?.description || `Yahoo Chart returned empty data for ${symbol}`);
  }

  const candles = buildYahooChartCandles(timestamps, quote, result.meta);

  return {
    candles,
    meta: result.meta || {},
  };
}

async function fetchReliableEastMoneyKlines(secid: string, isWeekly: boolean = false): Promise<Candle[]> {
  const klt = isWeekly ? "102" : "101";
  const limit = isWeekly ? EAST_MONEY_WEEKLY_CANDLE_LIMIT : EAST_MONEY_DAILY_CANDLE_LIMIT;
  const startedAt = Date.now();
  let lastError: unknown = null;
  let hostsTried = 0;
  let timeoutCount = 0;

  for (const host of EAST_MONEY_KLINE_HOSTS) {
    // Retry budget: cap the number of hosts, stop early after repeated timeouts,
    // and never exceed the overall time budget for this function.
    if (hostsTried >= EAST_MONEY_MAX_HOSTS_PER_REQUEST) break;
    if (timeoutCount >= EAST_MONEY_MAX_TIMEOUT_HOSTS) break;
    const elapsed = Date.now() - startedAt;
    if (elapsed >= EAST_MONEY_OVERALL_BUDGET_MS) break;

    hostsTried++;
    const remainingBudget = EAST_MONEY_OVERALL_BUDGET_MS - elapsed;
    const perHostTimeout = Math.min(EAST_MONEY_TIMEOUT_MS, remainingBudget);

    try {
      const url = buildEastMoneyKlineUrl({ host, secid, klt, limit });
      const data = await fetchEastMoneyJson<{ data?: { klines?: string[] } }>(url, perHostTimeout);
      const klines = data?.data?.klines;
      if (!klines || klines.length === 0) {
        throw new Error(`EastMoney returned empty K-line data (secid: ${secid})`);
      }

      return parseEastMoneyKlineRows(klines.slice(-limit));
    } catch (error: unknown) {
      lastError = error;
      if (/timeout/i.test(getErrorMessage(error))) {
        timeoutCount++;
      }
      console.warn(`EastMoney K-line host failed (${host}, ${secid}, klt=${klt}):`, error);
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error(`EastMoney K-line request failed for ${secid}`);
}

function parseEastMoneyKlineRows(klines: string[]): Candle[] {
  return klines.map((item: string) => {
    const parts = item.split(",");
    return {
      date: parts[0],
      open: parseFloat(parts[1]),
      close: parseFloat(parts[2]),
      high: parseFloat(parts[3]),
      low: parseFloat(parts[4]),
      volume: parseInt(parts[5], 10) || 0
    };
  });
}

