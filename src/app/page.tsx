"use client";

import React, { useState, useEffect, useRef, useSyncExternalStore, useCallback } from "react";
import dynamic from "next/dynamic";
import { BrainCircuit, Info, ListChecks, Search, Settings, Star, TrendingUp, TrendingDown, RefreshCw, Trash2, Zap, ClipboardCheck } from "lucide-react";
import LoadingOverlay from "@/components/LoadingOverlay";
import SettingsModal from "@/components/SettingsModal";
import MarkdownBlock from "@/components/MarkdownBlock";
import WelcomeScreen from "@/components/WelcomeScreen";
import PromoFooter from "@/components/PromoFooter";
import AdSlot from "@/components/AdSlot";
import ModelOutlook from "@/components/ModelOutlook";
import { LLMConfig } from "@/lib/analysis/llmProxy";
import { formatMarketPrice, getMarketCurrencySymbol, normalizeManualSymbolInput } from "@/lib/analysis/market";
import { Candle, IchimokuResult } from "@/lib/analysis/indicators";
import { EntryAssessment, ScoreDetail } from "@/lib/analysis/scoring";
import { AiEntryAssessment } from "@/lib/analysis/aiAnalysisResult";
import { ANALYSIS_MODES, AnalysisMode, DEFAULT_ANALYSIS_MODE, isAnalysisMode } from "@/lib/analysis/analysisMode";
import type { GeminiConfig } from "@/lib/analysis/geminiClient";
import { PatternResult } from "@/lib/analysis/patterns";
import { WaveAnalysisResult } from "@/lib/analysis/waveTheory";
import { ChanLunResult } from "@/lib/analysis/chanlun";
import { SupportResistanceResult } from "@/lib/analysis/supportResistance";
import { VolumeAnalysisResult } from "@/lib/analysis/volumeForce";
import {
  ANALYSIS_CACHE_VERSION,
  isAnalysisCacheCompatible,
  isAnalysisCacheReusableByTime,
} from "@/lib/analysis/analysisCache";
import { DataQuality, ScenarioStatus } from "@/lib/analysis/evidence";
import { buildEntryScorePresentation } from "@/lib/analysis/presentation";
import type { GeminiDecision } from "@/lib/analysis/geminiDecision";
import { validationLabels } from "@/lib/validation/labels";
import { loadValidationRecords, mergeValidationRecords, recordsFromAnalysis, saveValidationRecords } from "@/lib/validation/records";
import { mergeAnalysisQuoteIntoWatchlist, WatchQuote } from "@/lib/analysis/watchlistQuote";
import {
  AppLanguage,
  EffectiveLanguage,
  TRANSLATIONS,
  isAppLanguage,
} from "@/lib/i18n/translations";
import { styles } from "./pageStyles";
import { createReportCacheStore } from "@/lib/analysis/reportCacheStore";

// Keep lightweight-charts out of the initial bundle
const StockChart = dynamic(() => import("@/components/StockChart"), { ssr: false });
const ValidationPanel = dynamic(() => import("@/components/ValidationPanel"), { ssr: false });

interface SearchSuggestion {
  symbol: string;
  name: string;
  exchDisp: string;
  typeDisp: string;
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

interface StockAnalysisData {
  decisionId?: string;
  decisionTime?: string;
  snapshotId?: string;
  symbol: string;
  companyName: string;
  companyNameEn?: string;
  price: number;
  changePercent: number;
  score: ScoreDetail;
  entryAssessment?: EntryAssessment | AiEntryAssessment;
  analysisMode?: AnalysisMode;
  geminiDecision?: GeminiDecision;
  ruleBaseline?: EntryAssessment;
  legacyComparison?: EntryAssessment;
  dataQuality?: DataQuality;
  dailyCandles: Candle[];
  weeklyCandles: Candle[];
  indicators: TechnicalIndicators;
  weeklyIndicators: TechnicalIndicators;
  patterns: PatternResult;
  wave: WaveAnalysisResult;
  chanlun: ChanLunResult;
  sr: SupportResistanceResult;
  volumeAnalysis: VolumeAnalysisResult;
  reportOverview: string;
  reportRecommendation: string;
  reportTechnical: string;
  isLLMUsed: boolean;
  isMock?: boolean;
  dataSource?: "yahoo" | "yahoo-chart" | "eastmoney" | "tonghuashun" | "kabutan" | "tencent" | "twelve-data" | "fmp" | "provider" | "mock";
  currencySymbol?: string;
}

interface AnalysisCacheEntry {
  modelKey: string;
  version: number;
  timestamp: number;
  language: EffectiveLanguage;
  data: StockAnalysisData;
}

interface QuotesResponse {
  quotes?: Record<string, WatchQuote>;
}

interface SearchResponse {
  quotes?: SearchSuggestion[];
}

interface ApiErrorResponse {
  error?: string;
}

async function fetchQuoteMap(symbols: string, signal?: AbortSignal): Promise<Record<string, WatchQuote>> {
  const res = await fetch(`/api/quotes?symbols=${encodeURIComponent(symbols)}`, {
    cache: "no-store",
    signal,
  });
  if (!res.ok) {
    throw new Error(`Quote request failed (${res.status})`);
  }

  const data = await res.json() as QuotesResponse;
  const quotes = data.quotes || {};
  return Object.fromEntries(
    Object.entries(quotes).filter(([, quote]) => (
      Number.isFinite(quote?.price) && Number.isFinite(quote?.change)
    ))
  );
}
const getErrorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error);
const persistWatchlistQuotes = (quotes: Record<string, WatchQuote>) => {
  try { localStorage.setItem("watchlistQuotes", JSON.stringify(quotes)); }
  catch { console.warn("Quote storage unavailable; keeping displayed quotes in memory."); }
};

const subscribeMounted = () => () => undefined;
const getClientMountedSnapshot = () => true;
const getServerMountedSnapshot = () => false;


const getCookie = (name: string): string => {
  if (typeof document === "undefined") return "";
  const value = `; ${document.cookie}`;
  const parts = value.split(`; ${name}=`);
  if (parts.length === 2) return decodeURIComponent(parts.pop()?.split(";").shift() || "");
  return "";
};

const setCookie = (name: string, value: string, days = 365) => {
  if (typeof document === "undefined") return;
  const date = new Date();
  date.setTime(date.getTime() + days * 24 * 60 * 60 * 1000);
  const expires = `; expires=${date.toUTCString()}`;
  document.cookie = `${name}=${encodeURIComponent(value)}${expires}; path=/`;
};

const ANALYSIS_TIMESTAMPS_KEY = "zenith_analysis_timestamps";
const reportCache = createReportCacheStore<AnalysisCacheEntry>(() => localStorage);
const readAnalysisCache = reportCache.read;
const touchAnalysisCache = reportCache.touch;
const removeAnalysisCache = reportCache.remove;
const writeAnalysisCache = (symbol: string, mode: AnalysisMode, entry: AnalysisCacheEntry) => {
  if (!reportCache.write(symbol, mode, entry)) {
    console.warn("Analysis retained in memory; browser storage is unavailable or full.");
  }
};

const readAnalysisTimestamps = (): Record<string, number> => {
  try {
    const raw = localStorage.getItem(ANALYSIS_TIMESTAMPS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, number] => (
        typeof entry[1] === "number" && Number.isFinite(entry[1])
      ))
    );
  } catch (e) {
    console.error("Read analysis timestamps failed:", e);
    return {};
  }
};

const writeAnalysisTimestamps = (timestamps: Record<string, number>) => {
  try {
    localStorage.setItem(ANALYSIS_TIMESTAMPS_KEY, JSON.stringify(timestamps));
  } catch (e) {
    console.error("Write analysis timestamps failed:", e);
  }
};

const resolveEffectiveLanguage = (language: AppLanguage): EffectiveLanguage => {
  if (language !== "auto") return language;
  const navLang = typeof navigator !== "undefined" ? navigator.language.toLowerCase() : "zh-cn";
  if (navLang.includes("zh-tw") || navLang.includes("zh-hk") || navLang.includes("zh-mo")) return "zh-TW";
  if (navLang.includes("zh")) return "zh-CN";
  if (navLang.includes("ja")) return "ja";
  return "en";
};

const ANALYSIS_TIMESTAMP_LOCALES: Record<EffectiveLanguage, string> = {
  "zh-CN": "zh-CN",
  "zh-TW": "zh-TW",
  en: "en-US",
  ja: "ja-JP",
};

const formatAnalysisTimestamp = (timestamp: number, language: EffectiveLanguage): string => (
  new Intl.DateTimeFormat(ANALYSIS_TIMESTAMP_LOCALES[language], {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(timestamp))
);


const LANG_OPTION_STYLE: React.CSSProperties = { backgroundColor: "#1c2030", color: "#ffffff" };

export default function Home() {
  const mounted = useSyncExternalStore(subscribeMounted, getClientMountedSnapshot, getServerMountedSnapshot);
  const [activeSymbol, setActiveSymbol] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [suggestions, setSuggestions] = useState<SearchSuggestion[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [searchingSuggestions, setSearchingSuggestions] = useState(false);
  
  const [loading, setLoading] = useState(false);
  const [stockData, setStockData] = useState<StockAnalysisData | null>(null);
  const [chartPeriod, setChartPeriod] = useState<"daily" | "weekly">("daily");
  const [showMockWarning, setShowMockWarning] = useState(true);

  const lastRequestedSymbolRef = useRef("");
  const analyzeAbortRef = useRef<AbortController | null>(null);
  const analyzeRequestKeyRef = useRef("");
  const currentRequestSymbolRef = useRef("");
  const watchlistHydratedRef = useRef(false);
  const suggestionQueryRef = useRef("");
  const searchRequestRef = useRef<{
    query: string;
    promise: Promise<SearchSuggestion[]>;
  } | null>(null);
  const searchSubmittingRef = useRef(false);

  const [watchlist, setWatchlist] = useState<string[]>([]);
  const [watchlistQuotes, setWatchlistQuotes] = useState<Record<string, WatchQuote>>({});
  const [analysisTimestamps, setAnalysisTimestamps] = useState<Record<string, number>>({});
  const [analysisMode, setAnalysisMode] = useState<AnalysisMode>(DEFAULT_ANALYSIS_MODE);

  const recordAnalysisTimestamp = useCallback((symbol: string, timestamp: number) => {
    const key = `${analysisMode}:${symbol}`;
    setAnalysisTimestamps((previous) => ({ ...previous, [key]: timestamp }));
    writeAnalysisTimestamps({ ...readAnalysisTimestamps(), [key]: timestamp });
  }, [analysisMode]);

  const syncAnalysisQuoteToWatchlist = useCallback((data: StockAnalysisData, symbol: string) => {
    setWatchlistQuotes((previous) => {
      const updated = mergeAnalysisQuoteIntoWatchlist(previous, {
        symbol,
        price: data.price,
        changePercent: data.changePercent,
        isMock: data.isMock,
      });
      persistWatchlistQuotes(updated);
      return updated;
    });
  }, []);

  const [isRedUp, setIsRedUp] = useState(true);

  const toggleColorMode = () => {
    const newVal = !isRedUp;
    localStorage.setItem("zenith_chart_color_mode", newVal ? "red-up" : "green-up");
    setIsRedUp(newVal);
  };
  
  const [llmConfig, setLlmConfig] = useState<LLMConfig>({
    provider: "gemini",
    apiKey: "",
    baseUrl: "",
    modelName: "gemini-1.5-flash",
  });
  const [geminiConfig, setGeminiConfig] = useState<GeminiConfig>({ apiKey: "", baseUrl: "", modelName: "" });
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isValidationOpen, setIsValidationOpen] = useState(false);
  const [appLanguage, setAppLanguage] = useState<AppLanguage>("auto");
  const [useFallback, setUseFallback] = useState(true);

  const getEffectiveLang = (): EffectiveLanguage => {
    if (!mounted) return "zh-CN"; // SSR and first hydration render must be identical to avoid mismatch
    return resolveEffectiveLanguage(appLanguage);
  };

  const effectiveLang = getEffectiveLang();
  const t = TRANSLATIONS[effectiveLang];
  const upColor = isRedUp ? "#f23645" : "#089981";
  const downColor = isRedUp ? "#089981" : "#f23645";

  const renderStockName = () => {
    if (!stockData) return "";
    const name = stockData.companyName || "";
    const nameEn = stockData.companyNameEn || "";

    if (!nameEn) return name;
    if (!name) return nameEn;

    const clean = (s: string) => s.toLowerCase().replace(/[\s\.,\-\(\)]/g, "");

    if (clean(name) === clean(nameEn)) {
      return name;
    }

    return `${name} (${nameEn})`;
  };

  const searchRef = useRef<HTMLDivElement>(null);

  // Initialize client settings from localStorage & cookies
  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;

      // 0. Load color mode (isRedUp)
      const savedColorMode = localStorage.getItem("zenith_chart_color_mode");
      if (savedColorMode === "green-up") {
        setIsRedUp(false);
      } else {
        setIsRedUp(true);
      }

      // 1. Load Analysis History from cookie
      const savedHistory = getCookie("analysis_history");
      if (savedHistory) {
        try {
          const parsed = JSON.parse(savedHistory) as unknown;
          if (Array.isArray(parsed)) {
            setWatchlist(parsed);
          }
        } catch (e) {
          console.error("Parse analysis history cookie failed:", e);
        }
      } else {
        // Migrate from old localStorage watchlist if exists
        const oldWatchlist = localStorage.getItem("watchlist");
        if (oldWatchlist) {
          try {
            const parsed = JSON.parse(oldWatchlist) as unknown;
            if (Array.isArray(parsed)) {
              setWatchlist(parsed);
              setCookie("analysis_history", JSON.stringify(parsed));
            }
          } catch {
            // Fallback to default
          }
        } else {
          const defaultHistory = ["AAPL", "0700.HK", "600519.SS", "9984.T"];
          setWatchlist(defaultHistory);
          setCookie("analysis_history", JSON.stringify(defaultHistory));
        }
      }
      watchlistHydratedRef.current = true;

      // 1.5 Load Watchlist Quotes Cache
      const savedQuotes = localStorage.getItem("watchlistQuotes");
      if (savedQuotes) {
        try {
          const parsedQuotes = JSON.parse(savedQuotes) as Record<string, WatchQuote>;
          setWatchlistQuotes(parsedQuotes);
        } catch (e) {
          console.error("Parse cached watchlist quotes failed:", e);
        }
      }

      // 2. Load LLM Config
      const savedConfig = localStorage.getItem("llmConfig");
      if (savedConfig) {
        setLlmConfig(JSON.parse(savedConfig) as LLMConfig);
      }
      const savedGeminiConfig = localStorage.getItem("geminiConfig");
      if (savedGeminiConfig) {
        setGeminiConfig(JSON.parse(savedGeminiConfig) as GeminiConfig);
      }

      // 3. Load Language
      const savedLanguage = localStorage.getItem("appLanguage");
      if (savedLanguage && isAppLanguage(savedLanguage)) {
        setAppLanguage(savedLanguage);
      }

      // 4. Load Fallback toggle
      const savedFallback = localStorage.getItem("zenith_use_fallback");
      if (savedFallback === "false") {
        setUseFallback(false);
      }

      const savedAnalysisMode = localStorage.getItem("zenith_analysis_mode");
      if (isAnalysisMode(savedAnalysisMode)) {
        setAnalysisMode(savedAnalysisMode);
      }
    });

    // Load APIMax banner - default always visible

    // Close suggestions on click outside
    const handleClickOutside = (event: MouseEvent) => {
      if (searchRef.current && !searchRef.current.contains(event.target as Node)) {
        setShowSuggestions(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      cancelled = true;
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, []);

  // Persist analysis history to cookie whenever it changes (after hydration)
  useEffect(() => {
    if (!watchlistHydratedRef.current) return;
    setCookie("analysis_history", JSON.stringify(watchlist));
  }, [watchlist]);

  // Fetch Watchlist simple quotes on load and when watchlist MEMBERSHIP changes.
  // The membership key ignores reordering (recency reshuffles after each analysis).
  const watchlistKey = [...watchlist].sort().join(",");

  useEffect(() => {
    if (!watchlistKey) return;

    let cancelled = false;
    const symbols = watchlistKey.split(",");
    queueMicrotask(() => {
      if (cancelled) return;
      const timestamps = readAnalysisTimestamps();
      let changed = false;
      for (const symbol of symbols) {
        const key = `${analysisMode}:${symbol}`;
        if (timestamps[key]) continue;
        const cached = readAnalysisCache(symbol, analysisMode);
        if (cached?.timestamp && Number.isFinite(cached.timestamp)) {
          timestamps[key] = cached.timestamp;
          changed = true;
        }
      }
      setAnalysisTimestamps(timestamps);
      if (changed) writeAnalysisTimestamps(timestamps);
    });

    return () => {
      cancelled = true;
    };
  }, [analysisMode, watchlistKey]);

  useEffect(() => {
    if (!watchlistKey) return;

    const fetchWatchlistQuotes = async () => {
      try {
        const newQuotes = await fetchQuoteMap(watchlistKey);
        setWatchlistQuotes(newQuotes);
        persistWatchlistQuotes(newQuotes);
      } catch (e) {
        console.error("Fetch watchlist quotes failed:", e);
      }
    };

    fetchWatchlistQuotes();
  }, [watchlistKey]);

  const fetchActiveStockData = useCallback(async (
    forceFetch: boolean | React.MouseEvent = false,
    overrideConfig?: LLMConfig,
    overrideGeminiConfig?: GeminiConfig
  ) => {
    const isForce = forceFetch === true || (forceFetch && typeof forceFetch === "object" && "nativeEvent" in forceFetch);
    const requestedSymbol = activeSymbol;
    const config = overrideConfig ?? llmConfig;
    const gemini = overrideGeminiConfig ?? geminiConfig;
    const requestLang = resolveEffectiveLanguage(appLanguage);
    const modelKey = analysisMode === "rule-only" ? "local" : JSON.stringify([config.provider, config.modelName, config.baseUrl, !!config.apiKey,
      ...(analysisMode === "gemini-decision" ? [gemini.modelName, gemini.baseUrl, !!gemini.apiKey] : [])]);
    const requestKey = `${analysisMode}:${requestedSymbol}:${requestLang}:${modelKey}`;
    if (!isForce && analyzeRequestKeyRef.current === requestKey && analyzeAbortRef.current
      && !analyzeAbortRef.current.signal.aborted) return;
    currentRequestSymbolRef.current = requestedSymbol;

    if (!isForce) {
      let cachedObj = readAnalysisCache(requestedSymbol, analysisMode);
      if (cachedObj && !isAnalysisCacheCompatible(cachedObj.version, cachedObj.language, requestLang)) {
        removeAnalysisCache(requestedSymbol, analysisMode);
        cachedObj = null;
      }
      if (cachedObj) {
        try {
          const cachedData = cachedObj.data;
          const nowTimestamp = Date.now();

          if (cachedData.isMock || cachedObj.modelKey !== modelKey ||
              (!cachedData.isLLMUsed && analysisMode !== "rule-only")) {
            removeAnalysisCache(requestedSymbol, analysisMode);
          } else {
            const canReuseCache = isAnalysisCacheReusableByTime(
              requestedSymbol,
              Date.parse(cachedData.dataQuality?.asOf ?? "") || cachedObj.timestamp,
              nowTimestamp
            );


            if (!canReuseCache) {
              removeAnalysisCache(requestedSymbol, analysisMode);
            } else {
              console.log("[CACHE] Using cached analysis for", requestedSymbol);
              touchAnalysisCache(requestedSymbol, analysisMode);
              const resolvedSymbol = cachedData.symbol || requestedSymbol;
              // A cache hit supersedes any in-flight analysis request
              analyzeAbortRef.current?.abort();
              analyzeAbortRef.current = null;
              currentRequestSymbolRef.current = resolvedSymbol;
              setLoading(false);
              setStockData(cachedData);
              recordAnalysisTimestamp(resolvedSymbol, cachedObj.timestamp);
              if (resolvedSymbol !== requestedSymbol) {
                lastRequestedSymbolRef.current = resolvedSymbol;
                setActiveSymbol(resolvedSymbol);
              }
              setWatchlist((prev) => {
                const filtered = prev.filter((item) => item !== requestedSymbol && item !== resolvedSymbol);
                return [resolvedSymbol, ...filtered].slice(0, 15);
              });
              return;
            }
          }
        } catch (e) {
          console.error("Cache parse error", e);
        }
      }
    }

    // Abort any previous in-flight analysis so slow responses cannot win
    analyzeAbortRef.current?.abort();
    const controller = new AbortController();
    analyzeAbortRef.current = controller;
    analyzeRequestKeyRef.current = requestKey;
    currentRequestSymbolRef.current = requestedSymbol;

    setStockData(null);
    setLoading(true);

    const requestT = TRANSLATIONS[requestLang];

    try {

      const res = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          symbol: requestedSymbol,
          llmConfig: analysisMode !== "rule-only" && config.apiKey ? config : undefined,
          geminiConfig: analysisMode === "gemini-decision" && gemini.apiKey ? gemini : undefined,
          language: requestLang,
          useFallback,
          refreshMarketData: isForce,
          analysisMode,
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const err = await res.json() as ApiErrorResponse;
        if (analyzeAbortRef.current !== controller) return;
        alert(`${requestT.queryFailed}: ${err.error || "Unknown Error"}`);
        return;
      }

      const data = await res.json() as StockAnalysisData;
      // Ignore stale responses: a newer request (or cache hit) has taken over
      if (analyzeAbortRef.current !== controller || currentRequestSymbolRef.current !== requestedSymbol) {
        return;
      }
      const resolvedSymbol = data.symbol || requestedSymbol;
      setStockData(data);
      syncAnalysisQuoteToWatchlist(data, resolvedSymbol);
      if (resolvedSymbol !== requestedSymbol) {
        lastRequestedSymbolRef.current = resolvedSymbol;
        setActiveSymbol(resolvedSymbol);
      }
      setShowMockWarning(true);

      const analyzedAt = Date.now();
      recordAnalysisTimestamp(resolvedSymbol, analyzedAt);

      // Log the conclusion so it can later be checked against the actual price.
      const validationRecords = recordsFromAnalysis(data, analyzedAt, `${config.provider}/${config.modelName}`);
      if (validationRecords.length > 0) {
        saveValidationRecords(mergeValidationRecords(loadValidationRecords(), validationRecords));
      }

      if (data.isMock || (!data.isLLMUsed && analysisMode !== "rule-only")) {
        removeAnalysisCache(resolvedSymbol, analysisMode);
      } else {
        writeAnalysisCache(resolvedSymbol, analysisMode, {
          modelKey,
          version: ANALYSIS_CACHE_VERSION,
          timestamp: analyzedAt,
          language: requestLang,
          data
        });
      }

      // Update analysis history (persisted to cookie by effect)
      setWatchlist((prev) => {
        const filtered = prev.filter((item) => item !== requestedSymbol && item !== resolvedSymbol);
        return [resolvedSymbol, ...filtered].slice(0, 15);
      });
    } catch (caught: unknown) {
      if (controller.signal.aborted) return;
      const e = { message: getErrorMessage(caught) };
      console.error(e);
      alert(`${requestT.queryError}: ${e.message || e}`);
    } finally {
      if (analyzeAbortRef.current === controller) {
        analyzeAbortRef.current = null;
        analyzeRequestKeyRef.current = "";
        setLoading(false);
      }
    }
  }, [activeSymbol, analysisMode, appLanguage, llmConfig, geminiConfig, recordAnalysisTimestamp, syncAnalysisQuoteToWatchlist, useFallback]);

  const fetchActiveStockDataRef = useRef(fetchActiveStockData);
  useEffect(() => {
    fetchActiveStockDataRef.current = fetchActiveStockData;
  }, [fetchActiveStockData]);

  const previousLanguageSelectionRef = useRef<AppLanguage>(appLanguage);
  useEffect(() => {
    if (previousLanguageSelectionRef.current === appLanguage) return;
    previousLanguageSelectionRef.current = appLanguage;
    if (!activeSymbol) return;
    removeAnalysisCache(activeSymbol, analysisMode);
    queueMicrotask(() => fetchActiveStockDataRef.current(true));
  }, [activeSymbol, analysisMode, appLanguage]);

  const previousAnalysisModeRef = useRef<AnalysisMode>(analysisMode);
  useEffect(() => {
    if (previousAnalysisModeRef.current === analysisMode) return;
    previousAnalysisModeRef.current = analysisMode;
    localStorage.setItem("zenith_analysis_mode", analysisMode);
    analyzeAbortRef.current?.abort();
    analyzeAbortRef.current = null;
    setStockData(null);
    if (activeSymbol) queueMicrotask(() => fetchActiveStockDataRef.current());
  }, [activeSymbol, analysisMode]);

  // Main fetch call for active stock data
  useEffect(() => {
    if (!activeSymbol) return;
    if (lastRequestedSymbolRef.current === activeSymbol) {
      lastRequestedSymbolRef.current = "";
      return;
    }
    queueMicrotask(() => {
      fetchActiveStockDataRef.current();
    });
  }, [activeSymbol]);

  const requestSearchSuggestions = useCallback((query: string): Promise<SearchSuggestion[]> => {
    const normalizedQuery = query.trim();
    if (searchRequestRef.current?.query === normalizedQuery) {
      return searchRequestRef.current.promise;
    }

    const promise = fetch(`/api/search?q=${encodeURIComponent(normalizedQuery)}`)
      .then(async (response) => {
        if (!response.ok) return [];
        const data = await response.json() as SearchResponse;
        return data.quotes || [];
      })
      .catch((error: unknown) => {
        console.error("Fetch autocomplete suggestions failed:", error);
        return [];
      });
    searchRequestRef.current = { query: normalizedQuery, promise };
    return promise;
  }, []);

  // Autocomplete suggestion fetcher
  useEffect(() => {
    const query = searchQuery.trim();
    if (query.length === 0) {
      return;
    }

    let cancelled = false;
    const delayDebounceFn = setTimeout(async () => {
      const results = await requestSearchSuggestions(query);
      if (cancelled) return;
      suggestionQueryRef.current = query;
      setSuggestions(results);
      setShowSuggestions(true);
      setSearchingSuggestions(false);
    }, 180);

    return () => {
      cancelled = true;
      clearTimeout(delayDebounceFn);
    };
  }, [requestSearchSuggestions, searchQuery]);

  const handleSelectSymbol = (sym: string) => {
    setActiveSymbol(normalizeManualSymbolInput(sym));
    setSearchQuery("");
    setShowSuggestions(false);
  };

  const handleSearchSubmit = async () => {
    const query = searchQuery.trim();
    if (!query || searchSubmittingRef.current) return;
    searchSubmittingRef.current = true;
    if (suggestionQueryRef.current === query && suggestions[0]?.symbol) {
      handleSelectSymbol(suggestions[0].symbol);
      searchSubmittingRef.current = false;
      return;
    }

    const isExplicitTicker = (
      /^[A-Z]{1,5}$/i.test(query) ||
      /^\d{6}(?:\.(?:SS|SH|SZ))?$/i.test(query) ||
      /^\d{1,5}\.HK$/i.test(query) ||
      /^\d{3}[0-9A-Z]\.T$/i.test(query)
    );
    if (isExplicitTicker) {
      handleSelectSymbol(query.toUpperCase());
      searchSubmittingRef.current = false;
      return;
    }

    const results = await requestSearchSuggestions(query);
    handleSelectSymbol(results[0]?.symbol || query.toUpperCase());
    searchSubmittingRef.current = false;
  };

  const handleHistorySelect = (symbol: string) => {
    if (symbol === activeSymbol) {
      void fetchActiveStockDataRef.current();
      return;
    }
    setActiveSymbol(symbol);
  };

  const handleRemoveWatchlist = (sym: string, e: React.MouseEvent) => {
    e.stopPropagation(); // Avoid selecting the item
    setWatchlist((prev) => prev.filter((item) => item !== sym));
    const timestamps = readAnalysisTimestamps();
    delete timestamps[sym];
    for (const mode of ANALYSIS_MODES) delete timestamps[`${mode}:${sym}`];
    writeAnalysisTimestamps(timestamps);
    setAnalysisTimestamps(timestamps);
  };

  const handleSaveSettings = (newConfig: LLMConfig, newGeminiConfig: GeminiConfig) => {
    const modelChanged = llmConfig.apiKey !== newConfig.apiKey || llmConfig.provider !== newConfig.provider
      || llmConfig.modelName !== newConfig.modelName || llmConfig.baseUrl !== newConfig.baseUrl;
    // The state default is `true` and the loader only flips it off for the
    // literal "false", so a missing key must also be treated as `true`.
    const prevFallback = localStorage.getItem("zenith_use_fallback") !== "false";

    localStorage.setItem("llmConfig", JSON.stringify(newConfig));
    localStorage.setItem("geminiConfig", JSON.stringify(newGeminiConfig));
    localStorage.setItem("appLanguage", appLanguage);
    localStorage.setItem("zenith_use_fallback", useFallback ? "true" : "false");
    setLlmConfig(newConfig);
    setGeminiConfig(newGeminiConfig);
    setIsSettingsOpen(false);

    const geminiChanged = analysisMode === "gemini-decision" && (geminiConfig.apiKey !== newGeminiConfig.apiKey
      || geminiConfig.modelName !== newGeminiConfig.modelName || geminiConfig.baseUrl !== newGeminiConfig.baseUrl);
    if (activeSymbol && analysisMode !== "rule-only" && (modelChanged || prevFallback !== useFallback || geminiChanged)) {
      fetchActiveStockData(true, newConfig, newGeminiConfig);
    }
  };

  const renderStarRating = (val: number) => {
    const fullStars = Math.floor(val);
    const halfStar = val % 1 >= 0.5 ? 1 : 0;
    const emptyStars = 5 - fullStars - halfStar;
    return (
      <div style={{ display: "flex", gap: "2px", color: "#fbbf24" }}>
        {Array(fullStars).fill(0).map((_, i) => <Star key={`f-${i}`} size={16} fill="#fbbf24" />)}
        {halfStar === 1 && <Star key="h-1" size={16} fill="url(#halfStarGrad)" />}
        {Array(emptyStars).fill(0).map((_, i) => <Star key={`e-${i}`} size={16} />)}
        
        <svg width="0" height="0">
          <defs>
            <linearGradient id="halfStarGrad" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="50%" stopColor="#fbbf24" />
              <stop offset="50%" stopColor="transparent" stopOpacity="0" />
            </linearGradient>
          </defs>
        </svg>
      </div>
    );
  };

  const sr = stockData?.sr;
  const reference = sr?.horizontalSupports[0] ?? sr?.pendingLow ?? sr?.historicalSupport;
  const supportLabel = sr?.horizontalSupports[0] ? t.supportLabel
    : sr?.pendingLow ? (effectiveLang === "en" ? "Recent low · unconfirmed" : effectiveLang === "ja" ? "直近安値・未確認" : "近期低点 · 待确认")
    : sr?.historicalSupport ? (effectiveLang === "en" ? "Historical support" : effectiveLang === "ja" ? "過去の支持線" : "历史支撑")
    : t.supportLabel;
  const scorePresentation = stockData?.entryAssessment
    ? buildEntryScorePresentation(stockData.entryAssessment, effectiveLang, stockData.dataQuality)
    : undefined;

  const scenarioTone = (status: ScenarioStatus): React.CSSProperties => ({
    color: status === "triggered" ? "#089981" : status === "provisional" ? "#2962ff" : status === "too_late" ? "#f23645" : status === "watch" ? "#fbbf24" : "#787b86",
    borderColor: status === "triggered" ? "rgba(8,153,129,0.45)" : status === "provisional" ? "rgba(41,98,255,0.45)" : status === "too_late" ? "rgba(242,54,69,0.45)" : status === "watch" ? "rgba(251,191,36,0.45)" : "#363c4e",
  });

  return (
    <div className="app-shell" style={styles.container}>
      <style>{`
        @keyframes indicator-pulse {
          0%, 100% { transform: scale(1); opacity: 0.75; }
          50% { transform: scale(1.3); opacity: 1; }
        }
        .pulse-indicator {
          animation: indicator-pulse 1.8s infinite ease-in-out;
        }
        .color-mode-btn {
          transition: all 0.3s cubic-bezier(0.25, 0.8, 0.25, 1) !important;
        }
        .color-mode-btn:hover {
          transform: translateY(-1px);
          border-color: ${isRedUp ? "rgba(242, 54, 69, 0.3)" : "rgba(8, 153, 129, 0.3)"} !important;
          box-shadow: ${isRedUp ? "0 4px 12px rgba(242, 54, 69, 0.2), inset 0 0 6px rgba(242, 54, 69, 0.2)" : "0 4px 12px rgba(8, 153, 129, 0.2), inset 0 0 6px rgba(8, 153, 129, 0.2)"} !important;
        }
        .color-mode-btn:active {
          transform: translateY(0);
        }
      `}</style>
      {/* 1. Header Area */}
      <header className="app-header" style={styles.header}>
        <div className="app-brand" style={styles.brand}>
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="#2dd4bf"
            strokeWidth="3"
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{
              filter: "drop-shadow(0 0 5px rgba(45, 212, 191, 0.38))",
              marginRight: "4px"
            }}
          >
            <path d="M3 3v18h18" />
            <path d="M18.7 8l-5.1 5.2-2.8-2.7L7 14.3" />
          </svg>
          <span className="app-logo-text" style={styles.logoText}>{t.logo}</span>
        </div>

        {/* Search & Autocomplete */}
        <div ref={searchRef} className="app-search" style={styles.searchContainer}>
          <Search size={16} style={styles.searchIcon} />
          <input
            type="text"
            className="search-input-glow"
            placeholder={t.searchPlaceholder}
            value={searchQuery}
            onChange={(e) => {
              const value = e.target.value;
              setSearchQuery(value);
              setSuggestions([]);
              suggestionQueryRef.current = "";
              if (value.trim().length === 0) {
                setShowSuggestions(false);
                setSearchingSuggestions(false);
              } else {
                setShowSuggestions(true);
                setSearchingSuggestions(true);
              }
            }}
            onFocus={() => {
              if (suggestions.length > 0) setShowSuggestions(true);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && searchQuery.trim()) {
                e.preventDefault();
                void handleSearchSubmit();
              }
            }}
            style={styles.searchInput}
          />

          {showSuggestions && suggestions.length > 0 && (
            <div style={styles.suggestionsDropdown}>
              {suggestions.map((s) => (
                <div
                  key={s.symbol}
                  onClick={() => handleSelectSymbol(s.symbol)}
                  style={styles.suggestionItem}
                >
                  <span style={styles.sSymbol}>{s.symbol}</span>
                  <span style={styles.sName}>{s.name}</span>
                  <span style={styles.sExchange}>{s.exchDisp}</span>
                </div>
              ))}
            </div>
          )}
          {showSuggestions && searchingSuggestions && suggestions.length === 0 && (
            <div style={styles.suggestionsDropdown}>
              <div style={styles.suggestionItem}>{t.loadingText}</div>
            </div>
          )}
          {showSuggestions && !searchingSuggestions && searchQuery.trim() && suggestions.length === 0 && (
            <div style={styles.suggestionsDropdown}>
              <div style={styles.suggestionItem}>{t.noSearchResults}</div>
            </div>
          )}
        </div>

        <div className="analysis-mode-switch" role="group" aria-label={t.analysisModeLabel} style={styles.analysisModeSwitch}>
          {ANALYSIS_MODES.map((mode) => (
            <button
              key={mode}
              type="button"
              aria-pressed={analysisMode === mode}
              onClick={() => setAnalysisMode(mode)}
              style={{
                ...styles.analysisModeButton,
                ...(analysisMode === mode
                  ? mode === "rule-only"
                    ? styles.ruleModeButtonActive
                    : mode === "ai-native"
                      ? styles.aiModeButtonActive
                      : styles.geminiModeButtonActive
                  : {}),
              }}
            >
              {mode === "rule-only" ? <ListChecks size={15} /> : mode === "ai-native" ? <BrainCircuit size={15} /> : <Zap size={15} />}
              {mode === "rule-only" ? t.ruleAiMode : mode === "ai-native" ? t.aiNativeMode : t.geminiAiMode}
            </button>
          ))}
        </div>

        {/* Toolbar Settings */}
        <div className="app-header-actions" style={styles.headerRight}>
          <div className="app-language" style={styles.langSelectContainer}>
            <span style={{ fontSize: "14px" }}>🌐</span>
            <select
              value={appLanguage}
              onChange={(e) => {
                const newLang = e.target.value;
                if (!isAppLanguage(newLang)) return;
                setAppLanguage(newLang);
                localStorage.setItem("appLanguage", newLang);
              }}
              style={styles.langSelect}
            >
              <option value="auto" style={LANG_OPTION_STYLE}>{t.langAuto}</option>
              <option value="zh-CN" style={LANG_OPTION_STYLE}>{t.langZhCN}</option>
              <option value="zh-TW" style={LANG_OPTION_STYLE}>{t.langZhTW}</option>
              <option value="en" style={LANG_OPTION_STYLE}>{t.langEn}</option>
              <option value="ja" style={LANG_OPTION_STYLE}>{t.langJa}</option>
            </select>
          </div>

          <button className="app-settings" aria-label={t.llmSettings} onClick={() => setIsSettingsOpen(true)} style={styles.settingsBtn}>
            <Settings size={18} style={{ marginRight: "6px" }} />
            <span className="app-settings-label">{t.llmSettings}</span>
          </button>
          <button
            className="app-refresh"
            aria-label={validationLabels(effectiveLang).open}
            title={validationLabels(effectiveLang).open}
            onClick={() => setIsValidationOpen(true)}
            style={styles.refreshBtn}
          >
            <ClipboardCheck size={18} />
          </button>
          <button className="app-refresh" aria-label="Refresh" onClick={() => fetchActiveStockData(true)} style={styles.refreshBtn}>
            <RefreshCw size={18} />
          </button>
        </div>
      </header>

      {/* 2. Mock Data Warning Banner */}
      {stockData?.isMock && showMockWarning && (
        <div className="mock-warning" style={styles.mockWarningBanner}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <span style={{ fontSize: "16px" }}>⚠️</span>
            <span>
              {effectiveLang === "zh-CN" && "当前真实行情源不可用或暂不支持该代码，系统已自动降级为本地模拟演示模式（数据为算法实时模拟生成）。请检查代码、网络连接或代理设置。"}
              {effectiveLang === "zh-TW" && "當前真實行情源不可用或暫不支援該代碼，系統已自動降級為本地模擬演示模式（數據為算法即時模擬生成）。請檢查代碼、網絡連接或代理設定。"}
              {effectiveLang === "en" && "Live market data sources are unavailable or do not support this ticker. The system has fallen back to offline demo mode with algorithmic simulation."}
              {effectiveLang === "ja" && "リアルタイムの市場データソースが利用できない、またはこのコードに対応していないため、オフラインデモモード（シミュレーションデータ）にフォールバックしました。"}
            </span>
          </div>
          <button 
            onClick={() => setShowMockWarning(false)} 
            style={styles.closeWarningBtn}
          >
            ✕
          </button>
        </div>
      )}

      {/* 3. Main Dashboard Layout */}
      <div className="app-body" style={styles.body}>
        {/* Left Watchlist Sidebar */}
        <aside className="app-sidebar" style={styles.sidebar}>
          <div className="app-sidebar-header" style={styles.sidebarHeader}>{t.watchlist}</div>
          <div className="app-watchlist" style={styles.watchlistContainer}>
            {watchlist.map((sym) => {
              const quote = watchlistQuotes[sym];
              const isUp = quote ? quote.change >= 0 : true;
              const analysisTimestamp = analysisTimestamps[`${analysisMode}:${sym}`];
              const formattedAnalysisTime = analysisTimestamp
                ? formatAnalysisTimestamp(analysisTimestamp, effectiveLang)
                : "";
              return (
                <div
                  key={sym}
                  onClick={() => handleHistorySelect(sym)}
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return;
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      handleHistorySelect(sym);
                    }
                  }}
                  role="button"
                  tabIndex={0}
                  className="app-watch-item"
                  style={{
                    ...styles.watchItem,
                    backgroundColor: activeSymbol === sym ? "#2a2e39" : "transparent",
                  }}
                >
                  <div style={styles.watchItemLeft}>
                    <span style={styles.watchSymbol}>{sym}</span>
                    {analysisTimestamp && (
                      <span
                        style={styles.watchTimestamp}
                        title={new Date(analysisTimestamp).toLocaleString(ANALYSIS_TIMESTAMP_LOCALES[effectiveLang])}
                      >
                        {t.lastAnalyzed.replace("{time}", formattedAnalysisTime)}
                      </span>
                    )}
                  </div>
                  {quote ? (
                    <div style={styles.watchItemRight}>
                      {quote.isMock ? (
                        <>
                          {/* Real quote unavailable: show a placeholder instead of mock values */}
                          <span style={styles.watchPrice}>--</span>
                          <span style={{ ...styles.watchChange, color: "#787b86" }}>--</span>
                        </>
                      ) : (
                        <>
                          <span style={styles.watchPrice}>{formatMarketPrice(sym, quote.price)}</span>
                          <span
                            style={{
                              ...styles.watchChange,
                              color: isUp ? upColor : downColor,
                            }}
                          >
                            {isUp ? "+" : ""}{quote.change.toFixed(2)}%
                          </span>
                        </>
                      )}
                      <button
                        onClick={(e) => handleRemoveWatchlist(sym, e)}
                        style={styles.removeWatchBtn}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  ) : (
                    <div style={styles.watchLoading}>{t.loadingText}</div>
                  )}
                </div>
              );
            })}
          </div>
        </aside>

        {/* Center/Right Main Content Area */}
        <main className="app-main" style={styles.main}>
          <AdSlot position="top" effectiveLang={effectiveLang} />
          <div style={styles.mainContent}>
            {loading ? (
              <LoadingOverlay key={activeSymbol} symbol={activeSymbol} effectiveLang={effectiveLang} />
            ) : stockData ? (
              <div className="dashboard-grid" style={styles.dashboardGrid}>
              <div className="dashboard-top" style={styles.topRow}>
                <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                  <div style={{ display: "flex", alignItems: "baseline", gap: "10px", flexWrap: "wrap" }}>
                    <h1 style={styles.tickerName}>{renderStockName()}</h1>
                    <span style={styles.tickerSymbol}>{stockData.symbol}</span>
                    {stockData.dataSource === "eastmoney" && (
                      <span style={styles.eastMoneyBadge}>⚡ {t.sourceEastMoney}</span>
                    )}
                    {stockData.dataSource === "tonghuashun" && (
                      <span style={styles.tonghuashunBadge}>⚡ {t.sourceTonghuashun}</span>
                    )}
                    {(stockData.dataSource === "yahoo" || stockData.dataSource === "yahoo-chart") && (
                      <span style={styles.yahooBadge}>🌐 {t.sourceYahoo}</span>
                    )}
                    {stockData.dataSource === "tencent" && (
                      <span style={styles.providerBadge}>⚡ {t.sourceTencent}</span>
                    )}
                    {stockData.dataSource === "kabutan" && (
                      <span style={styles.providerBadge}>🌐 {t.sourceKabutan}</span>
                    )}
                    {stockData.dataSource === "twelve-data" && (
                      <span style={styles.providerBadge}>🌐 Twelve Data</span>
                    )}
                    {stockData.dataSource === "fmp" && (
                      <span style={styles.providerBadge}>🌐 FMP</span>
                    )}
                    {stockData.dataSource === "provider" && (
                      <span style={styles.providerBadge}>🌐 {t.sourceMarketApi}</span>
                    )}
                    {scorePresentation?.dataStatus && (
                      <span style={styles.dataStatus}>{scorePresentation.dataStatus}</span>
                    )}
                    {stockData.dataSource === "mock" && (
                      <span style={styles.mockBadge}>⚠️ {t.sourceMock}</span>
                    )}
                  </div>
                  <div style={styles.priceContainer}>
                    <span style={styles.currentPrice}>{formatMarketPrice(stockData.symbol || activeSymbol, stockData.price)}</span>
                    <span
                      style={{
                        ...styles.priceChange,
                        color: stockData.changePercent >= 0 ? upColor : downColor,
                      }}
                    >
                      {stockData.changePercent >= 0 ? <TrendingUp size={14} /> : <TrendingDown size={14} />}
                      {stockData.changePercent >= 0 ? "+" : ""}{stockData.changePercent.toFixed(2)}%
                    </span>
                  </div>
                </div>

                <div className="decision-grid">
                  <div className="decision-card decision-score">
                    <span style={styles.statLabel} title={scorePresentation?.opportunity?.note}>{scorePresentation?.opportunity?.label || scorePresentation?.finalLabel || t.scoreLabel}</span>
                    <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                      <div style={styles.statValue}>
                        <span style={{ fontSize: "20px", color: "#2962ff" }}>{scorePresentation?.finalText || stockData.score.totalScore.toFixed(1)}</span>
                        <span style={{ fontSize: "11px", color: "#787b86" }}>/ 5.0</span>
                      </div>
                      <div>{renderStarRating(stockData.entryAssessment?.finalScore ?? stockData.score.totalScore)}</div>
                    </div>
                    {scorePresentation && stockData.entryAssessment && (
                      <>
                        <div style={styles.scenarioRow}>
                          <span style={{ ...styles.scenarioBadge, ...scenarioTone(stockData.entryAssessment.leftStatus) }}>
                            {scorePresentation.leftLabel} {scorePresentation.leftText}
                          </span>
                          <span style={{ ...styles.scenarioBadge, ...scenarioTone(stockData.entryAssessment.rightStatus) }}>
                            {scorePresentation.rightLabel} {scorePresentation.rightText}
                          </span>
                        </div>
                      </>
                    )}
                  </div>

                  {scorePresentation?.opportunity && (
                    <div className="decision-card decision-opportunity">
                      <span className="decision-label">{effectiveLang === "en" ? "Opportunity & trend" : effectiveLang === "ja" ? "機会とトレンド" : "机会与趋势"}</span>
                      <div className="decision-opportunity-title">
                        <strong>{scorePresentation.opportunity.kind}</strong>
                        {scorePresentation.opportunity.status && <span className="decision-status">{scorePresentation.opportunity.status}</span>}
                      </div>
                      {stockData.isLLMUsed ? <ModelOutlook score={scorePresentation} decision={stockData.geminiDecision} language={effectiveLang} /> : <p>{[scorePresentation.opportunity.trend, scorePresentation.opportunity.horizon].filter(Boolean).join(" · ")}</p>}
                    </div>
                  )}

                  <div className="decision-card">
                      <span style={styles.statLabel}>{supportLabel}</span>
                    <span style={{ ...styles.statValue, color: "#089981" }}>
                      {reference ? `${stockData.currencySymbol || getMarketCurrencySymbol(stockData.symbol || activeSymbol)}${reference.toFixed(reference < 10 ? 3 : 2)}` : (effectiveLang === "en" ? "Unconfirmed" : effectiveLang === "ja" ? "未確認" : "尚未确认")}
                    </span>
                  <span className="decision-secondary">{!sr?.horizontalSupports.length
                    ? (effectiveLang === "en" ? "No confirmed recent support" : effectiveLang === "ja" ? "直近の水平支持線は未確認" : "近期水平支撑尚未确认")
                    : (effectiveLang === "en" ? "Horizontal levels only" : effectiveLang === "ja" ? "水平支持線のみ" : "仅指水平支撑，不含均线与筹码区")}</span>
                  </div>

                  <div className="decision-card">
                    <span style={styles.statLabel}>{t.resistanceLabel}</span>
                    <span style={{ ...styles.statValue, color: "#f23645" }}>
                      {stockData.sr.horizontalResistances[0] ? `${stockData.currencySymbol || getMarketCurrencySymbol(stockData.symbol || activeSymbol)}${stockData.sr.horizontalResistances[0].toFixed(2)}` : t.noResistance}
                    </span>
                  </div>

                  <div className="decision-card">
                    <span style={styles.statLabel}>{t.pocLabel}</span>
                    <span style={{ ...styles.statValue, color: "#fbbf24" }}>
                      {stockData.currencySymbol || getMarketCurrencySymbol(stockData.symbol || activeSymbol)}{stockData.sr.volumePOC.toFixed(2)}
                    </span>
                    <span className="decision-secondary">{effectiveLang === "en" ? "Historical volume peak, not a target" : effectiveLang === "ja" ? "過去の出来高集中点・目標ではありません" : "历史成交密集价，不等同于目标价"}</span>
                  </div>
                </div>
              </div>

              <div className="workspace-grid" style={styles.workspaceGrid}>
                <div className="workspace-primary" style={styles.leftColumn}>
                  <div className="summary-card" style={styles.summaryCard}>
                    <div style={styles.cardHeader}>{t.overviewHeader}</div>
                    <div style={styles.cardBodyAutoScroll}>
                      <MarkdownBlock text={stockData.reportOverview} effectiveLang={effectiveLang} />
                    </div>
                  </div>
                  
                  <div className="chart-area" style={styles.chartArea}>
                    <div className="chart-selector" style={styles.chartSelector}>
                      <button
                        onClick={() => setChartPeriod("daily")}
                        style={{
                          ...styles.periodBtn,
                          backgroundColor: chartPeriod === "daily" ? "#2962ff" : "#2a2e39",
                        }}
                      >
                        {t.chartDaily}
                      </button>
                      <button
                        onClick={() => setChartPeriod("weekly")}
                        style={{
                          ...styles.periodBtn,
                          backgroundColor: chartPeriod === "weekly" ? "#2962ff" : "#2a2e39",
                        }}
                      >
                        {t.chartWeekly}
                      </button>
                      <span style={{ fontSize: "11px", color: "#787b86" }}>
                        {t.chartNotice}
                      </span>
                      <button
                        onClick={toggleColorMode}
                        className="color-mode-btn"
                        style={{
                          ...styles.periodBtn,
                          marginLeft: "auto",
                          display: "flex",
                          alignItems: "center",
                          gap: "6px",
                          border: "1px solid rgba(255, 255, 255, 0.08)",
                          borderRadius: "20px",
                          padding: "5px 12px",
                          cursor: "pointer",
                          backgroundColor: isRedUp ? "rgba(242, 54, 69, 0.15)" : "rgba(8, 153, 129, 0.15)",
                          color: "#ffffff",
                          boxShadow: isRedUp ? "inset 0 0 4px rgba(242, 54, 69, 0.2)" : "inset 0 0 4px rgba(8, 153, 129, 0.2)",
                        }}
                      >
                        <span style={{
                          width: "7px",
                          height: "7px",
                          borderRadius: "50%",
                          backgroundColor: isRedUp ? "#f23645" : "#089981",
                          boxShadow: isRedUp ? "0 0 6px 1px #f23645" : "0 0 6px 1px #089981",
                          display: "inline-block",
                        }} className="pulse-indicator" />
                        <span style={{ fontSize: "11.5px", fontWeight: "bold", letterSpacing: "0.5px" }}>
                          {effectiveLang === "zh-CN" && (isRedUp ? "红涨绿跌" : "绿涨红跌")}
                          {effectiveLang === "zh-TW" && (isRedUp ? "紅漲綠跌" : "綠漲紅跌")}
                          {effectiveLang === "en" && (isRedUp ? "Red-Up" : "Green-Up")}
                          {effectiveLang === "ja" && (isRedUp ? "赤高緑安" : "緑高赤安")}
                        </span>
                      </button>
                    </div>
                    
                    <div style={{ flex: 1, display: "flex", flexDirection: "column" }}>
                      <StockChart
                        candles={chartPeriod === "daily" ? stockData.dailyCandles : stockData.weeklyCandles}
                        indicators={chartPeriod === "daily" ? stockData.indicators : stockData.weeklyIndicators}
                        weekly={chartPeriod === "weekly"}
                        patterns={stockData.patterns}
                        sr={stockData.sr}
                        wave={stockData.wave}
                        isRedUp={isRedUp}
                        language={effectiveLang}
                      />
                    </div>
                  </div>
                </div>

                <div className="workspace-secondary" style={styles.rightColumn}>
                  <div className="recommendation-card" style={styles.recommendationCard}>
                    <div style={styles.cardHeader}>{t.strategyHeader}</div>
                    <div style={styles.cardBodyAutoScroll}>
                      {!stockData.isLLMUsed && scorePresentation?.opportunity && (
                        <div className="strategy-risk-context">
                          {scorePresentation.opportunity.warning && !stockData.reportRecommendation.includes(scorePresentation.opportunity.warning) && (
                            <p className="strategy-risk-warning">{scorePresentation.opportunity.warning}</p>
                          )}
                          {scorePresentation.opportunity.plan && !stockData.reportRecommendation.includes(scorePresentation.opportunity.plan) && (
                            <p><strong>{scorePresentation.opportunity.planLabel}：</strong>{scorePresentation.opportunity.plan}</p>
                          )}
                        </div>
                      )}
                      <MarkdownBlock text={stockData.reportRecommendation} effectiveLang={effectiveLang} />
                    </div>
                  </div>

                  <div className="report-area" style={styles.reportArea}>
                    <div style={styles.reportHeader}>
                      <span>{t.technicalHeader}</span>
                      {stockData.isLLMUsed ? (
                        <span style={styles.llmBadge}>{t.llmBadge} ({stockData.analysisMode === "gemini-decision" ? `Gemini + ${llmConfig.provider}` : llmConfig.provider})</span>
                      ) : (
                        <span style={styles.ruleBadge}>{t.ruleBadge}</span>
                      )}
                    </div>
                    <div style={styles.reportScroll}>
                      <MarkdownBlock text={stockData.reportTechnical} effectiveLang={effectiveLang} />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <WelcomeScreen
              analysisMode={analysisMode}
              t={t}
              onAnalysisModeChange={setAnalysisMode}
              onSelectSymbol={handleSelectSymbol}
            />
            )}
          </div>
          <AdSlot position="bottom" effectiveLang={effectiveLang} />
        </main>

      </div>

      <aside className="app-disclaimer" style={styles.disclaimer} role="note">
        <Info size={13} aria-hidden="true" style={{ flexShrink: 0 }} />
        <span>{t.disclaimer}</span>
      </aside>

      <PromoFooter effectiveLang={effectiveLang} />


      {isValidationOpen && (
        <ValidationPanel
          language={effectiveLang}
          upColor={upColor}
          downColor={downColor}
          onClose={() => setIsValidationOpen(false)}
        />
      )}

      {/* 3. Settings Dialog */}
      {isSettingsOpen && (
        <SettingsModal
          isOpen={isSettingsOpen}
          initialConfig={llmConfig}
          initialGeminiConfig={geminiConfig}
          appLanguage={appLanguage}
          onLanguageChange={setAppLanguage}
          analysisMode={analysisMode}
          useFallback={useFallback}
          onToggleFallback={() => setUseFallback(!useFallback)}
          effectiveLang={effectiveLang}
          t={t}
          onSave={handleSaveSettings}
          onClose={() => setIsSettingsOpen(false)}
        />
      )}
    </div>
  );
}
