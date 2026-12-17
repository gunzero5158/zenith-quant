import type { EvidenceSnapshot, TradeLevel } from "./evidence";
import { dailyAtr, roundPrice } from "./opportunities";

// Shared arithmetic only. No rule verdict, score or preset trade plan is exposed.
export function modelLevels(snapshot: EvidenceSnapshot): TradeLevel[] {
  const { price, priceAction } = snapshot;
  const atr = dailyAtr(snapshot);
  const levels = snapshot.levels.slice();
  const addStop = (raw: number, source: TradeLevel["source"]) => {
    const stop = roundPrice(raw);
    if (stop > 0 && stop < price) levels.push({ price: stop, source, kind: "stop", strength: 0 });
  };
  if (priceAction) {
    const buffer = atr ? 0.25 * atr : price * 0.0025;
    addStop(priceAction.reversalLow - buffer, "price_action");
    addStop(Math.min(priceAction.recentLow, priceAction.latestLow) - buffer, "price_action");
  }
  if (atr) addStop(price - 1.5 * atr, "atr");
  return levels;
}

export function modelDistance(snapshot: EvidenceSnapshot) {
  return (dailyAtr(snapshot) ?? snapshot.price * 0.01) * 0.5;
}

export function candidateLevels(snapshot: EvidenceSnapshot, below: boolean) {
  const floor = modelDistance(snapshot);
  const distance = (level: TradeLevel) => Math.abs(level.price - snapshot.price);
  const ema = snapshot.items.find(i => i.family === "ema" && i.timeframe === "daily")?.values;
  const group = (level: TradeLevel) => level.source === "ema" &&
    [ema?.ema120, ema?.ema200].some(p => typeof p === "number" && Math.abs(level.price-p) <= 0.0051)
    ? "longEMA" : level.source;
  const ranks = (l: TradeLevel) => l.source === "atr" || l.source === "price_action" ? 3
    : l.strength >= 0.65 || group(l) === "longEMA" ? 2 : 1;
  const pool = modelLevels(snapshot).filter(l => Number.isFinite(l.price) && l.price > 0 &&
    (below ? l.price < snapshot.price && ["support","stop"].includes(l.kind)
      : l.price > snapshot.price && ["resistance","target"].includes(l.kind)) &&
    (distance(l) >= floor || (!below && l.strength >= 0.65)))
    .sort((a,b) => ranks(b)-ranks(a) || distance(a)-distance(b));
  const selected: TradeLevel[] = [];
  // Preserve the nearest significant barrier, diversify by source, merge near duplicates.
  if (!below && pool.length) selected.push([...pool].sort((a,b)=>distance(a)-distance(b))[0]);
  for (const diversify of [true,false]) {
    for (const level of pool) {
      if (selected.length >= 4) break;
      if (selected.some(x=>Math.abs(x.price-level.price) < floor/2 ||
        (diversify && group(level)===group(x)))) continue;
      selected.push(level);
    }
  }
  return selected.sort((a,b)=>distance(a)-distance(b)).map(l => ({
    ...l, category:group(l), distancePct: Number((100 * distance(l) / snapshot.price).toFixed(3)),
  }));
}
