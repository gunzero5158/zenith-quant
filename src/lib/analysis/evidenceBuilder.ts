import { CandlestickPatternSignal } from "./candlestickPatterns";
import { ChanLunResult } from "./chanlun";
import {
  DataQuality,
  EvidenceDirection,
  EvidenceItem,
  EvidenceSnapshot,
  SIGNAL_FAMILIES,
  SignalFamily,
  Timeframe,
  TradeLevel,
} from "./evidence";
import { FibonacciAnalysis, PatternSignal } from "./patterns";
import type { VolumeProfileRange } from "./supportResistance";
import {
  AtrSignal,
  BollSignal,
  EmaSignal,
  IchimokuSignal,
  KdjSignal,
  MacdSignal,
  RsiSignal,
} from "./technicalSignals";
import { VolumeAnalysisResult } from "./volumeForce";
import { PriceActionFacts, priceActionEvidence } from "./opportunities";
import { toIsoDateKey } from "./weeklyCandles";

export interface TechnicalFrameEvidence {
  ema?: EmaSignal;
  boll?: BollSignal;
  ichimoku?: IchimokuSignal;
  macd?: MacdSignal;
  kdj?: KdjSignal;
  rsi?: RsiSignal;
  atr?: AtrSignal;
  volume?: VolumeAnalysisResult;
}

export interface PatternEvidenceInput {
  activePatterns?: PatternSignal[];
  fibonacci?: FibonacciAnalysis;
  macdDivergence?: "top" | "bottom" | "none";
  rsiDivergence?: "top" | "bottom" | "none";
  kdjDivergence?: "top" | "bottom" | "none";
  tdSequential?: number[];
  tdSignal?: string;
  latestCount?: number;
  latestSetup?: "buy" | "sell" | "none";
  barsSinceSetup9?: number;
}

export interface ElliottEvidenceInput {
  state: string;
  direction?: EvidenceDirection;
  description: string;
  points?: { price: number; date: Date | string }[];
}

export interface EvidenceBuilderInput {
  priceAction?: PriceActionFacts;
  symbol: string;
  price: number;
  dataQuality: DataQuality;
  daily?: TechnicalFrameEvidence;
  weekly?: TechnicalFrameEvidence;
  patterns?: PatternEvidenceInput;
  candlesticks?: CandlestickPatternSignal[];
  chanlun?: Partial<ChanLunResult>;
  elliottWave?: ElliottEvidenceInput;
  volumeProfile?: VolumeProfileRange;
  levels?: TradeLevel[];
}

function reliability(provisional: boolean, available = true): number {
  if (!available) return 0;
  return provisional ? 0.65 : 0.9;
}

function item(
  family: SignalFamily,
  timeframe: Timeframe,
  id: string,
  direction: EvidenceDirection,
  state: string,
  description: string,
  provisional: boolean,
  options: Pick<EvidenceItem, "barsSince" | "values" | "invalidation"> = {}
): EvidenceItem {
  return {
    id,
    family,
    timeframe,
    direction,
    state,
    label: id,
    description,
    provisional,
    reliability: reliability(provisional),
    ...options,
  };
}

function directionFromRelation(relation: "bullish" | "bearish" | "neutral"): EvidenceDirection {
  return relation;
}

function addTechnicalFrame(items: EvidenceItem[], frame: TechnicalFrameEvidence | undefined, timeframe: Timeframe, provisional: boolean): void {
  if (!frame) return;

  if (frame.ema?.available) {
    items.push(item("ema", timeframe, `${timeframe}.ema.${frame.ema.order}`, frame.ema.order === "mixed" || frame.ema.order === "unknown" ? "neutral" : frame.ema.order, frame.ema.order, `EMA 5/10/20/60 order is ${frame.ema.order}; price is ${frame.ema.pricePosition} for this group. EMA120: ${frame.ema.values.ema120 ?? "unavailable"}, EMA200: ${frame.ema.values.ema200 ?? "unavailable"}.`, provisional, {
      values: {
        order: frame.ema.order,
        pricePosition: frame.ema.pricePosition,
        ema5: frame.ema.values.ema5 ?? 0,
        ema10: frame.ema.values.ema10 ?? 0,
        ema20: frame.ema.values.ema20 ?? 0,
        ema60: frame.ema.values.ema60 ?? 0,
        ema5Slope: frame.ema.slopes.ema5 ?? "unknown",
        ema10Slope: frame.ema.slopes.ema10 ?? "unknown",
        ema20Slope: frame.ema.slopes.ema20 ?? "unknown",
        ema60Slope: frame.ema.slopes.ema60 ?? "unknown",
        ema120: frame.ema.values.ema120 ?? "unavailable",
        ema200: frame.ema.values.ema200 ?? "unavailable",
        ema120Slope: frame.ema.slopes.ema120 ?? "unknown",
        ema200Slope: frame.ema.slopes.ema200 ?? "unknown",
      },
    }));
  }
  if (frame.boll?.available) {
    const direction: EvidenceDirection = frame.boll.position === "above_upper" ? "bullish" : frame.boll.position === "below_lower" ? "bearish" : "neutral";
    items.push(item("boll", timeframe, `${timeframe}.boll.${frame.boll.position}`, direction, frame.boll.position, `BOLL position ${frame.boll.position}, bandwidth ${frame.boll.bandwidthTrend}.`, provisional, {
      values: {
        middle: frame.boll.middle ?? 0,
        upper: frame.boll.upper ?? 0,
        lower: frame.boll.lower ?? 0,
        percentB: frame.boll.percentB ?? 0,
        bandwidth: frame.boll.bandwidth ?? 0,
        bandwidthTrend: frame.boll.bandwidthTrend,
      },
    }));
  }
  if (frame.ichimoku?.available) {
    const direction: EvidenceDirection = frame.ichimoku.priceVsCloud === "above" && frame.ichimoku.lineRelation === "bullish"
      ? "bullish"
      : frame.ichimoku.priceVsCloud === "below" && frame.ichimoku.lineRelation === "bearish"
        ? "bearish"
        : "neutral";
    const state = frame.ichimoku.cross !== "none" ? `${frame.ichimoku.cross}_cross` : frame.ichimoku.priceVsCloud;
    items.push(item("ichimoku", timeframe, `${timeframe}.ichimoku.${state}`, direction, state, `Price is ${frame.ichimoku.priceVsCloud} the cloud; lines are ${frame.ichimoku.lineRelation}.`, provisional, {
      barsSince: frame.ichimoku.barsSinceCross,
      values: {
        cloudBias: frame.ichimoku.cloudBias,
        lineRelation: frame.ichimoku.lineRelation,
        tenkan: frame.ichimoku.tenkan ?? 0,
        kijun: frame.ichimoku.kijun ?? 0,
        spanA: frame.ichimoku.spanA ?? 0,
        spanB: frame.ichimoku.spanB ?? 0,
        cloudTop: frame.ichimoku.cloudTop ?? 0,
        cloudBottom: frame.ichimoku.cloudBottom ?? 0,
      },
    }));
  }
  if (frame.macd?.available) {
    const state = frame.macd.cross !== "none" ? `${frame.macd.cross}_cross` : frame.macd.relation;
    items.push(item("macd", timeframe, `${timeframe}.macd.${state}`, directionFromRelation(frame.macd.relation), state, `MACD is ${frame.macd.relation} in ${frame.macd.zone}; histogram is ${frame.macd.histogramTrend}.`, provisional, {
      barsSince: frame.macd.barsSinceCross,
      values: {
        zone: frame.macd.zone,
        histogramTrend: frame.macd.histogramTrend,
        dif: frame.macd.dif ?? 0,
        dea: frame.macd.dea ?? 0,
        histogram: frame.macd.histogram ?? 0,
      },
    }));
  }
  if (frame.kdj?.available) {
    const state = frame.kdj.cross !== "none" ? `${frame.kdj.cross}_cross` : frame.kdj.relation;
    items.push(item("kdj", timeframe, `${timeframe}.kdj.${state}`, directionFromRelation(frame.kdj.relation), state, `KDJ is ${frame.kdj.relation} in the ${frame.kdj.zone} zone.`, provisional, {
      barsSince: frame.kdj.barsSinceCross,
      values: {
        zone: frame.kdj.zone,
        jState: frame.kdj.jState,
        k: frame.kdj.k ?? 0,
        d: frame.kdj.d ?? 0,
        j: frame.kdj.j ?? 0,
      },
    }));
  }
  if (frame.rsi?.available) {
    const direction: EvidenceDirection = frame.rsi.thresholdCross.startsWith("up_") || frame.rsi.zone === "neutral_strong"
      ? "bullish"
      : frame.rsi.thresholdCross.startsWith("down_") || frame.rsi.zone === "oversold"
        ? "bearish"
        : "neutral";
    const state = frame.rsi.thresholdCross !== "none" ? frame.rsi.thresholdCross : frame.rsi.zone;
    items.push(item("rsi", timeframe, `${timeframe}.rsi.${state}`, direction, state, `RSI14 is ${frame.rsi.value} in ${frame.rsi.zone}; slope ${frame.rsi.slope}.`, provisional, {
      barsSince: frame.rsi.barsSinceCross,
      values: { value: frame.rsi.value ?? 0, slope: frame.rsi.slope },
    }));
  }
  if (frame.atr?.available) {
    items.push(item("atr", timeframe, `${timeframe}.atr.${frame.atr.direction}`, "neutral", frame.atr.direction, `ATR is ${frame.atr.percentOfPrice}% of price and ${frame.atr.direction}.`, provisional, {
      values: { value: frame.atr.value ?? 0, percentOfPrice: frame.atr.percentOfPrice ?? 0 },
    }));
  }

  const volume = frame.volume;
  if (volume) {
    const volumeDirection = volume.volumeDirection ?? "neutral";
    items.push(item("volume", timeframe, `${timeframe}.volume.${volumeDirection}`, volumeDirection, volumeDirection, `Relative volume is ${volume.relativeVolume ?? 0}; low-volume pullback=${Boolean(volume.isLowVolumePullback)}.`, provisional, {
      values: {
        relativeVolume: volume.relativeVolume ?? 0,
        isLowVolumePullback: Boolean(volume.isLowVolumePullback),
        hasVolumeBreakout: volume.hasVolumeBreakout,
        hasPriceVolumeDivergence: volume.hasPriceVolumeDivergence,
        isVolumeExpanding: volume.isVolumeExpanding,
      },
    }));
    const cmfValue = [...volume.cmf].reverse().find(Number.isFinite);
    const cmfDirection: EvidenceDirection = (cmfValue ?? 0) > 0.1 ? "bullish" : (cmfValue ?? 0) < -0.1 ? "bearish" : "neutral";
    items.push(item("cmf", timeframe, `${timeframe}.cmf.${volume.cmfTrend ?? "flat"}`, cmfDirection, volume.cmfTrend ?? "flat", `CMF is ${cmfValue ?? "unavailable"}; trend ${volume.cmfTrend ?? "flat"}.`, provisional, {
      values: { value: cmfValue ?? 0, trend: volume.cmfTrend ?? "flat" },
    }));
    const obvDirection: EvidenceDirection = volume.obvTrend === "rising" ? "bullish" : volume.obvTrend === "falling" ? "bearish" : "neutral";
    const obvValue = [...volume.obv].reverse().find(Number.isFinite);
    items.push(item("obv", timeframe, `${timeframe}.obv.${volume.obvTrend ?? "flat"}`, obvDirection, volume.obvTrend ?? "flat", `OBV is ${obvValue ?? "unavailable"}; trend ${volume.obvTrend ?? "flat"}.`, provisional, {
      values: { value: obvValue ?? 0, trend: volume.obvTrend ?? "flat" },
    }));
  }
}

function addPatternEvidence(items: EvidenceItem[], input: EvidenceBuilderInput): void {
  const provisional = !input.dataQuality.dailyBarComplete;
  const patterns = input.patterns;
  if (!patterns) return;

  const divergenceSources = [
    patterns.macdDivergence === "bottom" ? "macd" : undefined,
    patterns.rsiDivergence === "bottom" ? "rsi" : undefined,
    patterns.kdjDivergence === "bottom" ? "kdj" : undefined,
  ].filter(Boolean) as string[];
  if (divergenceSources.length > 0) {
    items.push(item("macd", "daily", "daily.momentum.bottom_divergence", "bullish", "bottom_divergence", "Momentum indicators show a bullish divergence cluster.", provisional, {
      values: { sources: divergenceSources.join(",") },
    }));
  }
  const topSources = [
    patterns.macdDivergence === "top" ? "macd" : undefined,
    patterns.rsiDivergence === "top" ? "rsi" : undefined,
    patterns.kdjDivergence === "top" ? "kdj" : undefined,
  ].filter(Boolean) as string[];
  if (topSources.length > 0) {
    items.push(item("macd", "daily", "daily.momentum.top_divergence", "bearish", "top_divergence", "Momentum indicators show a bearish divergence cluster.", provisional, {
      values: { sources: topSources.join(",") },
    }));
  }

  for (const pattern of patterns.activePatterns ?? []) {
    items.push(item("classicalPattern", "daily", `daily.pattern.${pattern.key}.${pattern.status ?? "forming"}`, pattern.bias, pattern.status ?? "forming", pattern.description, provisional, {
      barsSince: pattern.barsSinceStatus,
      values: {
        confidence: pattern.confidence,
        volumeConfirmation: pattern.volumeConfirmation ?? "unconfirmed",
        triggerPrice: pattern.triggerPrice ?? 0,
        targetPrice: pattern.targetPrice ?? 0,
        invalidationPrice: pattern.invalidationPrice ?? 0,
      },
    }));
  }
  const rawCount = patterns.latestCount ?? 0;
  const currentStage = Math.min(Math.abs(rawCount), 9);
  const currentSetup = rawCount < 0 ? "buy" : rawCount > 0 ? "sell" : "none";
  if (currentSetup !== "none" && currentStage >= 6) {
    const direction: EvidenceDirection = currentSetup === "buy" ? "bullish" : "bearish";
    const completed = currentStage >= 9;
    items.push(item("tdSequential", "daily", `daily.td.${currentSetup}_setup_${completed ? "completed" : "building"}`, direction, completed ? "completed" : "building", `TD ${currentSetup} Setup is at stage ${currentStage}${completed ? " and is complete" : " of 9"}.`, provisional, {
      barsSince: 0,
      values: { setup: currentSetup, stage: currentStage, rawCount, completed },
    }));
  }
  const duplicatesCurrentCompletion = currentStage >= 9 &&
    currentSetup === patterns.latestSetup &&
    patterns.barsSinceSetup9 === 0;
  if (!duplicatesCurrentCompletion && patterns.latestSetup && patterns.latestSetup !== "none" && patterns.barsSinceSetup9 !== undefined) {
    const direction: EvidenceDirection = patterns.latestSetup === "buy" ? "bullish" : "bearish";
    const completedEventProvisional = patterns.barsSinceSetup9 === 0 ? provisional : false;
    items.push(item("tdSequential", "daily", `daily.td.${patterns.latestSetup}_setup_completed`, direction, "completed", `TD ${patterns.latestSetup} Setup 9 occurred ${patterns.barsSinceSetup9} bars ago.`, completedEventProvisional, {
      barsSince: patterns.barsSinceSetup9,
      values: { setup: patterns.latestSetup, stage: 9, rawCount, completed: true },
    }));
  }
}

function addVpvrEvidence(items: EvidenceItem[], input: EvidenceBuilderInput): void {
  const profile = input.volumeProfile;
  if (!profile) return;
  if (!profile.available) {
    items.push({
      id: "daily.vpvr.insufficient",
      family: "vpvr",
      timeframe: "daily",
      direction: "neutral",
      state: "insufficient",
      label: "Insufficient volume data",
      description: "Volume data is unavailable, so VPVR was not calculated.",
      provisional: !input.dataQuality.dailyBarComplete,
      reliability: 0,
    });
    return;
  }
  const confirmedBreakout = profile.breakoutVolumeConfirmed === true &&
    typeof profile.barsSinceValueAreaBreakout === "number" &&
    profile.barsSinceValueAreaBreakout <= 2;
  const confirmedBreakdown = profile.breakdownVolumeConfirmed === true &&
    typeof profile.barsSinceValueAreaBreakdown === "number" &&
    profile.barsSinceValueAreaBreakdown <= 2;
  const direction: EvidenceDirection = confirmedBreakout ||
    (profile.pricePosition === "above_value_area" && profile.overheadSupply === "light")
    ? "bullish"
    : confirmedBreakdown ||
        (profile.pricePosition === "below_value_area" && profile.overheadSupply === "heavy")
      ? "bearish"
      : "neutral";
  const state = confirmedBreakout
    ? "value_area_breakout_confirmed"
    : confirmedBreakdown
      ? "value_area_breakdown_confirmed"
      : profile.pricePosition === "above_value_area" && profile.overheadSupply === "light"
        ? "above_value_area_light_overhead"
        : profile.pricePosition === "below_value_area" && profile.overheadSupply === "heavy"
          ? "below_value_area_heavy_overhead"
          : profile.pricePosition;
  const barsSince = confirmedBreakout
    ? profile.barsSinceValueAreaBreakout
    : confirmedBreakdown
      ? profile.barsSinceValueAreaBreakdown
      : undefined;
  const topNodes = profile.nodes.slice(0, 5).map((node) => `${node.price}:${node.volumeShare}`).join(",");
  const provisional = !input.dataQuality.dailyBarComplete;
  items.push(item(
    "vpvr",
    "daily",
    `daily.vpvr.${state}`,
    direction,
    state,
    `VPVR POC is ${profile.poc}; value area ${profile.valueAreaLow}-${profile.valueAreaHigh}; price is ${profile.pricePosition}; historical volume above price is ${(profile.volumeAbovePriceShare * 100).toFixed(1)}% (${profile.overheadSupply} overhead supply).`,
    provisional,
    {
      barsSince,
      values: {
        poc: profile.poc,
        valueAreaHigh: profile.valueAreaHigh,
        valueAreaLow: profile.valueAreaLow,
        pricePosition: profile.pricePosition,
        overheadSupply: profile.overheadSupply,
        volumeAbovePriceShare: profile.volumeAbovePriceShare,
        volumeBelowPriceShare: profile.volumeBelowPriceShare,
        volumeAtPriceShare: profile.volumeAtPriceShare,
        topNodes,
        breakoutVolumeConfirmed: profile.breakoutVolumeConfirmed === true,
        breakoutRelativeVolume: profile.breakoutRelativeVolume ?? 0,
        barsSinceValueAreaBreakout: profile.barsSinceValueAreaBreakout ?? -1,
        breakdownVolumeConfirmed: profile.breakdownVolumeConfirmed === true,
        breakdownRelativeVolume: profile.breakdownRelativeVolume ?? 0,
        barsSinceValueAreaBreakdown: profile.barsSinceValueAreaBreakdown ?? -1,
      },
    }
  ));
}

function addOtherEvidence(items: EvidenceItem[], input: EvidenceBuilderInput): void {
  const provisional = !input.dataQuality.dailyBarComplete;
  for (const signal of input.candlesticks ?? []) {
    items.push(item("candlestick", "daily", `daily.candlestick.${signal.id}`, signal.bias, signal.state, signal.description, provisional, {
      barsSince: signal.barsSince,
      values: { location: signal.location, confidence: signal.confidence },
    }));
  }
  if (input.chanlun) {
    const direction: EvidenceDirection = input.chanlun.formingFractal === "bottom"
      ? "bullish"
      : input.chanlun.formingFractal === "top"
        ? "bearish"
        : "neutral";
    const state = input.chanlun.formingFractal && input.chanlun.formingFractal !== "none"
      ? `forming_${input.chanlun.formingFractal}`
      : `${input.chanlun.currentStrokeDirection ?? "unknown"}_stroke`;
    items.push(item("chanlun", "daily", `daily.chanlun.${state}`, direction, state, input.chanlun.chanlunDescription ?? "Chanlun structure is unavailable.", provisional, {
      values: {
        ...(input.chanlun.centralZone ? {
          zoneLow: input.chanlun.centralZone.low,
          zoneHigh: input.chanlun.centralZone.high,
          pricePosition: input.chanlun.centralZone.pricePosition,
        } : {}),
        ...(input.chanlun.strokes?.at(-1) ? {
          strokeStart: input.chanlun.strokes.at(-1)!.startPrice,
          strokeEnd: input.chanlun.strokes.at(-1)!.endPrice,
          strokeStartDate: toIsoDateKey(input.chanlun.strokes.at(-1)!.startDate),
          strokeEndDate: toIsoDateKey(input.chanlun.strokes.at(-1)!.endDate),
        } : {}),
      },
    }));
  }
  if (input.elliottWave) {
    items.push(item("elliottWave", "daily", `daily.elliott.${input.elliottWave.state}`, input.elliottWave.direction ?? "neutral", input.elliottWave.state, input.elliottWave.description, provisional, {
      values: Object.fromEntries((input.elliottWave.points ?? []).flatMap((point, index) => [
        [`point${index + 1}`, point.price],
        [`date${index + 1}`, point.date instanceof Date ? point.date.toISOString().slice(0, 10) : point.date.slice(0, 10)],
      ])),
    }));
  }
}

function collectLevels(input: EvidenceBuilderInput): TradeLevel[] {
  const levels: TradeLevel[] = [...(input.levels ?? [])];
  for (const level of input.patterns?.fibonacci?.levels ?? []) {
    if (!Number.isFinite(level.price)) continue;
    levels.push({
      price: level.price,
      kind: level.price < input.price ? "support" : "resistance",
      source: "fibonacci",
      strength: level.label === "50.0%" || level.label === "61.8%" ? 0.7 : 0.55,
    });
  }
  for (const pattern of input.patterns?.activePatterns ?? []) {
    const status = pattern.status ?? "forming";
    if (status === "failed") continue;
    if (Number.isFinite(pattern.triggerPrice)) {
      levels.push({ price: pattern.triggerPrice!, kind: pattern.bias === "bullish" ? "resistance" : "support", source: "pattern", strength: pattern.confidence });
    }
    if (["near_trigger", "confirmed"].includes(status) && Number.isFinite(pattern.targetPrice)) {
      levels.push({ price: pattern.targetPrice!, kind: "target", source: "pattern", strength: pattern.confidence });
    }
    if (["near_trigger", "confirmed"].includes(status) && Number.isFinite(pattern.invalidationPrice)) {
      levels.push({ price: pattern.invalidationPrice!, kind: "stop", source: "pattern", strength: pattern.confidence });
    }
  }
  const seen = new Set<string>();
  return levels.filter((level) => {
    if (!Number.isFinite(level.price)) return false;
    const key = `${level.source}:${level.kind}:${level.price.toFixed(2)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function weeklyRegime(items: EvidenceItem[]): EvidenceSnapshot["weeklyRegime"] {
  const weekly = items.filter((candidate) => candidate.timeframe === "weekly" && ["ema", "macd", "rsi", "ichimoku", "volume"].includes(candidate.family));
  const score = weekly.reduce((sum, candidate) => sum + (candidate.direction === "bullish" ? 1 : candidate.direction === "bearish" ? -1 : 0), 0);
  return score >= 2 ? "bullish" : score <= -2 ? "bearish" : "neutral";
}

function dailyPhase(input: EvidenceBuilderInput, items: EvidenceItem[], levels: TradeLevel[], legacy = false): EvidenceSnapshot["dailyPhase"] {
  const ema = input.daily?.ema;
  const boll = input.daily?.boll;
  const atr = input.daily?.atr?.value;
  const confirmedBullishPattern = items.some((candidate) => (
    candidate.timeframe === "daily" &&
    candidate.family === "classicalPattern" &&
    candidate.direction === "bullish" &&
    candidate.state === "confirmed"
  ));
  const nearBrokenHorizontal = typeof atr === "number" && atr > 0 && levels.some((level) => (
    level.source === "horizontal" &&
    level.strength >= 0.65 &&
    level.price < input.price &&
    input.price - level.price <= atr * 1.5
  ));
  const bullishVolumeBreakout = input.daily?.volume?.hasVolumeBreakout === true &&
    input.daily.volume.volumeDirection === "bullish";
  const confirmedVpvrBreakout = items.some((candidate) => (
    candidate.family === "vpvr" &&
    candidate.direction === "bullish" &&
    candidate.values?.breakoutVolumeConfirmed === true &&
    typeof candidate.values?.barsSinceValueAreaBreakout === "number" &&
    candidate.values.barsSinceValueAreaBreakout >= 0 &&
    candidate.values.barsSinceValueAreaBreakout <= 2
  ));
  const bullishBreakout = confirmedBullishPattern || (bullishVolumeBreakout && nearBrokenHorizontal) || confirmedVpvrBreakout;
  // Weak moving averages are a trend measurement, not evidence that a support broke.
  const bearishBreakdown = legacy ? ema?.pricePosition === "below_all"
    && (ema.order === "bearish" || input.daily?.macd?.relation === "bearish") : Boolean(input.priceAction?.supportBroken);
  const rsiOverbought = (input.daily?.rsi?.value ?? 0) >= 70;
  const sellTdStage = items
    .filter((candidate) => candidate.family === "tdSequential" && candidate.values?.setup === "sell")
    .reduce((stage, candidate) => Math.max(stage, typeof candidate.values?.stage === "number" ? candidate.values.stage : 0), 0);
  const compositeExtension = boll?.position === "above_upper" &&
    rsiOverbought &&
    (input.daily?.volume?.volumeDirection === "bullish" || sellTdStage >= 7);
  const explicitExtension = (input.candlesticks ?? []).some((signal) => signal.state === "extended");
  const supportedReversal = items.some((candidate) => (
    candidate.id === "daily.momentum.bottom_divergence" ||
    (candidate.family === "candlestick" &&
      candidate.direction === "bullish" &&
      candidate.state === "triggered" &&
      candidate.values?.location === "support")
  ));
  if (bearishBreakdown) return "breakdown";
  if (compositeExtension || explicitExtension) return "extended";
  if (bullishBreakout) return "breakout";
  if (ema?.order === "bullish" && input.daily?.volume?.isLowVolumePullback) return "pullback";
  if (supportedReversal) return "base";
  return "range";
}

function ensureFamilyCoverage(items: EvidenceItem[], input: EvidenceBuilderInput): void {
  const present = new Set(items.map((candidate) => candidate.family));
  for (const family of SIGNAL_FAMILIES) {
    if (present.has(family)) continue;
    const insufficient = input.dataQuality.missingFamilies.includes(family);
    const provisional = !input.dataQuality.dailyBarComplete;
    items.push({
      id: `daily.${family}.${insufficient ? "insufficient" : "neutral"}`,
      family,
      timeframe: "daily",
      direction: "neutral",
      state: insufficient ? "insufficient" : "neutral",
      label: insufficient ? "Insufficient data" : "No active signal",
      description: insufficient ? `Insufficient samples for ${family}.` : `No active ${family} signal.`,
      provisional,
      reliability: reliability(provisional, !insufficient),
    });
  }
}

export function buildEvidenceSnapshot(input: EvidenceBuilderInput): EvidenceSnapshot {
  const items: EvidenceItem[] = [];
  addTechnicalFrame(items, input.daily, "daily", !input.dataQuality.dailyBarComplete);
  addTechnicalFrame(items, input.weekly, "weekly", !input.dataQuality.weeklyBarComplete);
  addVpvrEvidence(items, input);
  addPatternEvidence(items, input);
  addOtherEvidence(items, input);
  if (input.priceAction) items.push(...priceActionEvidence(input.priceAction));
  ensureFamilyCoverage(items, input);
  const levels = collectLevels(input);
  return {
    version: "2.0",
    symbol: input.symbol,
    price: input.price,
    dataQuality: input.dataQuality,
    items,
    levels,
    weeklyRegime: weeklyRegime(items),
    dailyPhase: dailyPhase(input, items, levels),
    priceAction: input.priceAction,
  };
}

/** Same historical inputs, but the exact pre-opportunity phase classification.
 * Comparison only: never feed new price events or candidate plans into the old score.
 */
export function buildLegacyComparisonSnapshot(input: EvidenceBuilderInput): EvidenceSnapshot {
  const snapshot = buildEvidenceSnapshot({ ...input, priceAction: undefined });
  return { ...snapshot, dailyPhase: dailyPhase(input, snapshot.items, snapshot.levels, true) };
}
