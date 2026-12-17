import type { EntryScorePresentation } from "@/lib/analysis/presentation";

import type { GeminiDecision } from "@/lib/analysis/geminiDecision";

export default function ModelOutlook({ score, decision, language }: {
  score: EntryScorePresentation;
  decision?: GeminiDecision;
  language: string;
}) {
  const label = language === "en" ? "AI outlook" : language === "ja" ? "AI予測" : "AI预估";
  const note = language === "en" ? "Model certainty (not win rate)" : language === "ja" ? "モデル確信度（勝率ではない）" : "模型确定度（非胜率）";
  if (decision) {
    const labels = language === "en" ? {bullish:"Bullish", neutral:"Range", bearish:"Bearish", unit:" sessions"}
      : language === "ja" ? {bullish:"上昇", neutral:"横ばい", bearish:"下落", unit:"営業日"}
      : {bullish:"看多", neutral:"震荡", bearish:"看空", unit:"个交易日"};
    return <div className="model-outlook">
      {([5, 10] as const).map(horizon => <p key={horizon}>
        {label} · {horizon}{labels.unit} · <strong>{labels[decision.forecasts[horizon].choice]}</strong>
      </p>)}
    </div>;
  }
  return (
    <div className="model-outlook">
      <p><span>{[label, score.opportunity?.horizon].filter(Boolean).join(" · ")} · </span><strong>{score.outlookText ?? "—"}</strong></p>
      {score.confidenceText ? <p className="decision-secondary">{note} {score.confidenceText}</p> : null}
    </div>
  );
}
