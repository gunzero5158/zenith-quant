"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, RefreshCw, Trash2, Upload, X } from "lucide-react";
import type { EffectiveLanguage } from "@/lib/i18n/translations";
import { validationLabels } from "@/lib/validation/labels";
import { evaluateOutcome, forecastSamples, GroupStat, geminiCalibration, OutcomeCandle, summarizeGroups, validationMarket } from "@/lib/validation/outcomes";
import { DEFAULT_COSTS, withDailyTradability } from "@/lib/validation/executionPolicy";
import { executionLabels } from "@/lib/validation/executionLabels";
import {
  isValidationRecord,
  loadValidationRecords,
  mergeValidationRecords,
  saveValidationRecords,
  VALIDATION_HORIZONS,
  ValidationRecord,
} from "@/lib/validation/records";

interface ValidationPanelProps {
  language: EffectiveLanguage;
  upColor: string;
  downColor: string;
  onClose: () => void;
}

const RECENT_LIMIT = 100;
// Outcomes only change when a new daily bar closes, so a recent evaluation is reused.
const REEVALUATE_AFTER_MS = 6 * 60 * 60 * 1000;

function needsEvaluation(record: ValidationRecord, now: number): boolean {
  if (record.outcome?.complete) return false;
  return !record.outcome || now - record.outcome.evaluatedAt > REEVALUATE_AFTER_MS;
}

export default function ValidationPanel({ language, upColor, downColor, onClose }: ValidationPanelProps) {
  const t = validationLabels(language);
  const e = executionLabels(language);
  const [costs, setCosts] = useState(DEFAULT_COSTS);
  const [records, setRecords] = useState<ValidationRecord[]>(() => loadValidationRecords());
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [notice, setNotice] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const autoRefreshedRef = useRef(false);

  const persist = useCallback((next: ValidationRecord[]) => {
    setRecords(next);
    if (!saveValidationRecords(next)) setNotice(validationLabels(language).storageFailed);
  }, [language]);

  const refreshOutcomes = useCallback(async (force: boolean) => {
    const now = Date.now();
    const current = loadValidationRecords();
    const symbols = [...new Set(current.filter((record) => force || needsEvaluation(record, now)).map((record) => record.symbol))];
    if (symbols.length === 0) return;

    setNotice("");
    setProgress({ done: 0, total: symbols.length });
    const candlesBySymbol = new Map<string, OutcomeCandle[]>();
    let failed = 0;
    let next = 0, done = 0;
    const worker = async () => {
      while (next < symbols.length) {
        const symbol = symbols[next++];
        try {
          // Fetch candles without calculating technical indicators or generating reports.
          const res = await fetch("/api/analyze", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ symbol, language, candlesOnly: true, refreshMarketData: force }),
          });
          const data = await res.json() as { dailyCandles?: Array<OutcomeCandle & { volume?: number }>; isMock?: boolean;
            dataQuality?: { latestDailyDate?: string; dailyBarComplete?: boolean } };
          if (res.ok && !data.isMock && Array.isArray(data.dailyCandles)) {
            const lastDate = data.dataQuality?.latestDailyDate?.slice(0, 10);
            candlesBySymbol.set(symbol, data.dailyCandles.map(candle => ({ ...withDailyTradability(candle),
              complete: Boolean(lastDate && (String(candle.date).slice(0, 10) < lastDate
                || (String(candle.date).slice(0, 10) === lastDate && data.dataQuality?.dailyBarComplete === true))),
            })));
          }
          else failed += 1;
        } catch {
          failed += 1;
        }
        setProgress({ done: ++done, total: symbols.length });
      }
    };
    await Promise.all(Array.from({length:Math.min(3, symbols.length)}, worker));

    // Reload before writing so an analysis logged during the refresh is not overwritten.
    persist(loadValidationRecords().map((record) => {
      const candles = candlesBySymbol.get(record.symbol);
      if (!candles || (!force && record.outcome?.complete)) return record;
      return { ...record, outcome: evaluateOutcome(record, candles, Date.now(), costs) ?? record.outcome };
    }));
    setProgress(null);
    if (failed > 0) setNotice(validationLabels(language).refreshFailed(failed));
  }, [language, persist, costs]);

  useEffect(() => {
    if (autoRefreshedRef.current) return;
    autoRefreshedRef.current = true;
    void refreshOutcomes(false);
  }, [refreshOutcomes]);

  const stats = useMemo(() => summarizeGroups(records), [records]);
  const forecasts = useMemo(() => forecastSamples(records), [records]);
  const calibration = useMemo(() => summarizeGroups(forecasts).map(stat => ({
    stat,
    label: `${stat.version} ${stat.questionVersion ?? ""} · ${stat.model ?? "Gemini"} · ${stat.market} · ${stat.horizon}d`,
    buckets: geminiCalibration(forecasts.filter(record => record.questionVersion === stat.questionVersion && record.trackVersion === stat.version && record.model === stat.model
      && record.forecast?.horizon === stat.horizon && validationMarket(record.symbol) === stat.market), stat.version),
  })), [forecasts]);

  const exportRecords = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(records, null, 1)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `zenith-validation-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const importRecords = async (file: File | undefined) => {
    if (!file) return;
    try {
      const parsed: unknown = JSON.parse(await file.text());
      if (!Array.isArray(parsed) || !parsed.every(isValidationRecord)) throw new Error("invalid");
      // Existing records win so an import never discards a newer local outcome.
      persist(mergeValidationRecords(loadValidationRecords(), parsed));
      setNotice("");
    } catch {
      setNotice(t.importFailed);
    }
  };

  const clearRecords = () => {
    if (window.confirm(t.clearConfirm)) persist([]);
  };

  const signed = (value: number | undefined) => {
    if (typeof value !== "number") return <span style={styles.muted}>—</span>;
    return <span style={{ color: value > 0 ? upColor : value < 0 ? downColor : "#d1d4dc" }}>{value > 0 ? "+" : ""}{value.toFixed(1)}%</span>;
  };
  const group = (stat: GroupStat) => (
    <>{signed(stat.averageReturnPct)} <span style={styles.muted}>({stat.count})</span></>
  );
  const rate = (value: number | undefined) => (typeof value === "number" ? `${Math.round(value * 100)}%` : "—");

  return (
    <div style={styles.overlay} role="dialog" aria-modal="true" aria-label={t.title}>
      <div style={styles.panel}>
        <div style={styles.header}>
          <h3 style={styles.title}>{t.title}</h3>
          <button type="button" aria-label={t.close} onClick={onClose} style={styles.iconBtn}><X size={18} /></button>
        </div>
        <p style={styles.intro}>{t.intro}</p>
        <details style={{ marginBottom: 12, color: "#d1d4dc" }}>
          <summary style={{ cursor: "pointer" }}>{e.title} · {e.detail}</summary>
          <p style={styles.note}>{e.note}</p>
          <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
            <label>{e.costs} <input type="number" min={0} max={1000} step={1} value={costs.roundTripCostBps}
              onChange={event => setCosts(previous => ({ ...previous, roundTripCostBps: Math.max(0, Math.min(1000, Number(event.target.value) || 0)) }))}
              style={{ width: 80, padding: 8 }} /></label>
            <label>{e.slippage} <input type="number" min={0} max={1000} step={1} value={costs.slippageBpsPerSide}
              onChange={event => setCosts(previous => ({ ...previous, slippageBpsPerSide: Math.max(0, Math.min(1000, Number(event.target.value) || 0)) }))}
              style={{ width: 80, padding: 8 }} /></label>
          </div>
          <p style={styles.note}>{e.updated}</p>
        </details>

        <div style={styles.toolbar}>
          <button type="button" onClick={() => void refreshOutcomes(true)} disabled={progress !== null || records.length === 0} style={styles.primaryBtn}>
            <RefreshCw size={14} /> {progress ? t.refreshing(progress.done, progress.total) : t.refresh}
          </button>
          <button type="button" onClick={exportRecords} disabled={records.length === 0} style={styles.btn}><Download size={14} /> {t.exportData}</button>
          <button type="button" onClick={() => fileInputRef.current?.click()} style={styles.btn}><Upload size={14} /> {t.importData}</button>
          <button type="button" onClick={clearRecords} disabled={records.length === 0} style={styles.btn}><Trash2 size={14} /> {t.clear}</button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            style={{ display: "none" }}
            onChange={(event) => {
              void importRecords(event.target.files?.[0]);
              event.target.value = "";
            }}
          />
        </div>
        {notice && <p style={styles.notice}>{notice}</p>}

        {records.length === 0 ? (
          <p style={styles.empty}>{t.empty}</p>
        ) : (
          <>
            <h4 style={styles.sectionTitle}>{t.summaryTitle}</h4>
            <div style={styles.tableWrap}>
              <table style={styles.table}>
                <thead>
                  <tr>
                    {[t.track, t.records, t.evaluated, t.hitRate, t.allAverage, t.afterBullish, t.afterBearish, t.highScore, t.lowScore, t.plans].map((heading) => (
                      <th key={heading} style={styles.th}>{heading}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {stats.map((stat) => (
                    <tr key={`${stat.track}|${stat.version}|${stat.questionVersion}|${stat.model}|${stat.horizon}|${stat.market}`}>
                      <td style={styles.tdName}>{t.tracks[stat.track] ?? stat.track}<br /><small>{stat.version} {stat.questionVersion} · {stat.model ?? "rule"} · {stat.market} · {stat.horizon}d</small></td>
                      <td style={styles.td}>{stat.total}</td>
                      <td style={styles.td}>{stat.evaluated}</td>
                      <td style={styles.td}>{rate(stat.outlookHitRate)} <span style={styles.muted}>({stat.outlookJudged})</span></td>
                      <td style={styles.td}>{group(stat.all)}</td>
                      <td style={styles.td}>{group(stat.byOutlook.bullish)}</td>
                      <td style={styles.td}>{group(stat.byOutlook.bearish)}</td>
                      <td style={styles.td}>{group(stat.byScore.high)}</td>
                      <td style={styles.td}>{group(stat.byScore.low)}</td>
                      <td style={styles.td}>{stat.plan.target + stat.plan.stop > 0 ? t.planValue(stat.plan.target, stat.plan.stop) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p style={styles.note}>{t.summaryNote} {t.smallSample}</p>

            <h4 style={styles.sectionTitle}>{e.title}</h4>
            <div style={styles.tableWrap}>
              <table style={styles.table}>
                <thead><tr>{[t.track, e.triggerRate, e.count, e.netR, e.netReturn, e.sensitivity,
                  e.status.not_triggered, e.status.open, e.status.timeout, e.status.skipped, e.status.ambiguous, e.status.unverifiable]
                  .map(label => <th key={label} style={styles.th}>{label}</th>)}</tr></thead>
                <tbody>{stats.map(stat => <tr key={`${stat.track}|${stat.version}|${stat.questionVersion}|${stat.model}|${stat.horizon}|${stat.market}`}>
                  <td style={styles.tdName}>{t.tracks[stat.track] ?? stat.track}<br /><small>{stat.version} {stat.questionVersion} · {stat.model ?? "rule"} · {stat.market} · {stat.horizon}d</small></td>
                  <td style={styles.td}>{rate(stat.execution.triggerRate)}</td>
                  <td style={styles.td}>{stat.execution.resolved}</td>
                  <td style={styles.td}>{stat.execution.averageNetR?.toFixed(2) ?? "—"}</td>
                  <td style={styles.td}>{signed(stat.execution.averageNetReturnPct)}</td>
                  <td style={styles.td}>{stat.execution.zeroCostR?.toFixed(2) ?? "—"} / {stat.execution.doubledCostR?.toFixed(2) ?? "—"}</td>
                  <td style={styles.td}>{stat.execution.not_triggered}</td>
                  <td style={styles.td}>{stat.plan.open}</td>
                  <td style={styles.td}>{stat.plan.timeout}</td>
                  <td style={styles.td}>{stat.execution.skipped}</td>
                  <td style={styles.td}>{stat.execution.ambiguous}</td>
                  <td style={styles.td}>{stat.execution.unverifiable}</td>
                </tr>)}</tbody>
              </table>
            </div>
            <p style={styles.note}>{e.note}</p>

            <h4 style={styles.sectionTitle}>Gemini · {language === "en" ? "All direction forecasts" : language === "ja" ? "全予測の方向的中率" : "全部方向预测（含观望）"}</h4>
            {calibration.map(({label,stat}) => <p key={label} style={styles.note}>
              {label} · {t.hitRate} {rate(stat.outlookHitRate)} · {t.samples} {stat.outlookJudged}
            </p>)}
            <h4 style={styles.sectionTitle}>{t.calibrationTitle}</h4>
            <div style={styles.tableWrap}>
              <table style={styles.table}>
                <thead>
                  <tr>{[t.statedBucket, t.samples, t.statedAverage, t.actualUp].map((heading) => <th key={heading} style={styles.th}>{heading}</th>)}</tr>
                </thead>
                <tbody>
                  {calibration.flatMap(group => group.buckets.map((bucket) => (
                    <tr key={`${group.label}|${bucket.label}`}>
                      <td style={styles.tdName}>{group.label}<br />{bucket.label}</td>
                      <td style={styles.td}>{bucket.count}</td>
                      <td style={styles.td}>{rate(bucket.statedProbability)}</td>
                      <td style={styles.td}>{rate(bucket.actualUpRate)}</td>
                    </tr>
                  )))}
                </tbody>
              </table>
            </div>
            <p style={styles.note}>{t.calibrationNote}</p>

            <h4 style={styles.sectionTitle}>{t.recentTitle}</h4>
            <div style={styles.tableWrap}>
              <table style={styles.table}>
                <thead>
                  <tr>
                    {[t.date, t.stock, t.track, t.outlook, t.score, ...VALIDATION_HORIZONS.map((horizon) => t.days(horizon)), t.plan].map((heading) => (
                      <th key={heading} style={styles.th}>{heading}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {records.slice(0, RECENT_LIMIT).map((record) => (
                    <tr key={record.id}>
                      <td style={styles.td}>{record.barDate}</td>
                      <td style={styles.tdName}>{record.symbol}</td>
                      <td style={styles.td}>{t.tracks[record.track] ?? record.track}</td>
                      <td style={styles.td}>
                        {record.outlook ? t.outlooks[record.outlook] : "—"}
                        {record.outlook && record.outlookProbabilities ? ` ${Math.round(record.outlookProbabilities[record.outlook] * 100)}%` : ""}
                      </td>
                      <td style={styles.td}>{record.score.toFixed(1)}</td>
                      {VALIDATION_HORIZONS.map((horizon) => (
                        <td key={horizon} style={styles.td}>
                          {typeof record.outcome?.returns[horizon] === "number" ? signed(record.outcome.returns[horizon]) : <span style={styles.muted}>{t.pending}</span>}
                        </td>
                      ))}
                      <td style={styles.td} title={record.outcome?.execution?.reason}>
                        {record.outcome?.execution ? e.status[record.outcome.execution.status]
                          : record.outcome?.plan ? t.planResults[record.outcome.plan] : "—"}
                        {record.outcome?.execution?.netR !== undefined && <small> {record.outcome.execution.netR.toFixed(2)}R</small>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  overlay: {
    position: "fixed", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.75)",
    display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000,
  },
  panel: {
    backgroundColor: "#1c2030", border: "1px solid #2a2e39", borderRadius: "8px",
    width: "1040px", maxWidth: "calc(100vw - 24px)", maxHeight: "calc(100vh - 24px)", overflowY: "auto",
    padding: "20px 24px 24px", boxShadow: "0 10px 25px rgba(0,0,0,0.5)",
  },
  header: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px" },
  title: { fontSize: "20px", fontWeight: "bold", color: "#ffffff", margin: 0 },
  iconBtn: { background: "none", border: "none", color: "#9aa7b8", cursor: "pointer", padding: "4px", display: "flex" },
  intro: { fontSize: "13px", color: "#9aa7b8", lineHeight: 1.6, margin: "10px 0 14px" },
  toolbar: { display: "flex", flexWrap: "wrap", gap: "8px", marginBottom: "10px" },
  btn: {
    display: "flex", alignItems: "center", gap: "6px", backgroundColor: "#2a2e39", border: "1px solid #363c4e",
    color: "#d1d4dc", padding: "6px 12px", borderRadius: "4px", cursor: "pointer", fontSize: "13px",
  },
  primaryBtn: {
    display: "flex", alignItems: "center", gap: "6px", backgroundColor: "#2962ff", border: "1px solid #2962ff",
    color: "#ffffff", padding: "6px 12px", borderRadius: "4px", cursor: "pointer", fontSize: "13px", fontWeight: "bold",
  },
  notice: { fontSize: "12.5px", color: "#fbbf24", margin: "0 0 10px" },
  empty: { fontSize: "14px", color: "#9aa7b8", padding: "28px 0", textAlign: "center" },
  sectionTitle: { fontSize: "14px", fontWeight: "bold", color: "#ffffff", margin: "18px 0 8px" },
  tableWrap: { overflowX: "auto", border: "1px solid #2a2e39", borderRadius: "6px" },
  table: { width: "100%", borderCollapse: "collapse", fontSize: "12.5px", whiteSpace: "nowrap" },
  th: { textAlign: "left", padding: "8px 10px", color: "#9aa7b8", fontWeight: 600, backgroundColor: "#171b28", borderBottom: "1px solid #2a2e39" },
  td: { padding: "7px 10px", color: "#d1d4dc", borderBottom: "1px solid #232838", fontVariantNumeric: "tabular-nums" },
  tdName: { padding: "7px 10px", color: "#ffffff", fontWeight: 600, borderBottom: "1px solid #232838" },
  muted: { color: "#787b86" },
  note: { fontSize: "12px", color: "#787b86", lineHeight: 1.6, margin: "8px 0 0" },
};
