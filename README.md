# Rooftop Quant

[English](./README.md) | [简体中文](./README.zh-CN.md) | [日本語](./README.ja.md)

Rooftop Quant (Chinese name **天台分析**, Japanese name **屋上クオンツ**) is a self-hostable stock technical-analysis workbench for US, Hong Kong, China A-share, and Japanese equities. It turns multi-timeframe market data, dozens of indicators, and pattern detection into one structured evidence snapshot, then reaches a conclusion in one of three switchable ways: local rule scoring, an independent large-language-model judgment, or a decision made by Gemini, a dedicated decision model. Every conclusion is logged and later compared with the actual price, so which approach deserves trust is answered by its track record rather than by guesswork.

This tool provides analytical reference based on public market data, common technical indicators, and AI output. It is not investment advice. Markets carry risk; make your own decisions and bear the results yourself.

## Recent updates (v0.10.0)

- Gemini Decision 2 compares scenarios over 5 and 10 trading sessions. A separate LLM writes the report.
- Track 5- and 10-session Gemini forecasts independently by market, model and questionnaire version. Execution results follow only the chosen plan.
- **AI sees facts, not rule opinions.** The rule engine's bullish / bearish tag on each evidence item is withheld from both AI modes; the model receives state, description, and values and reads them itself.
- All three modes include daily and weekly EMA120 and EMA200 when sufficient history is available. Weekly charts use weekly indicators.
- Classical pattern names and descriptions are now English data; chart markers are shown in the UI language.

## How an analysis works

The first half is the same in every mode and costs nothing in AI fees:

1. Fetch daily and weekly candles and merge a live quote where the market supports it.
2. Compute every indicator locally: EMA (5/10/20/60/120/200), Bollinger Bands, Ichimoku, MACD, KDJ, RSI, ATR, volume, OBV, CMF, VPVR, support / resistance, Fibonacci, 18 classical patterns, 24 candlestick patterns, TD Sequential, Elliott Wave, and Chanlun.
3. Assemble an **evidence snapshot**: each item carries a state, a description, how many bars ago it fired, and whether its bar has closed, plus a set of candidate support and resistance levels.

The mode decides who draws the conclusion. All three share the snapshot and keep separate caches; switching modes never reuses another mode's conclusion.

### Rules only (default)

The local engine calculates scores, opportunities, risk levels and the report without model calls.

This mode is stable, explainable, comparable across stocks, and works without any key (via the built-in local report engine). Its judgment comes from hand-written formulas whose weights have not been back-tested.

### LLM Native

The model receives the evidence snapshot and recent candles only: no rule score, score cap, predetermined regime, or rule direction tags. In one request it independently returns the outlook, a 0-5 score, confidence, setup stage, holder / entry / stop advice, and the full report.

The server checks that stop and target prices are grounded in the evidence and that entry actions match the selected setup. The model decides how to weigh the risk.

### Gemini Decision

Gemini considers 24 core questions, conditional indicators and the order of target and stop touches. It then compares plans using all evidence and answers. A long trade against a bearish close forecast requires an early target and a time exit.

### The three modes side by side

| | Rules only | LLM Native | Gemini Decision |
| --- | --- | --- | --- |
| Who decides | Rules only | The LLM | Gemini |
| Who writes the report | Rules only | LLM | LLM |
| Keys needed | None | LLM | Gemini + LLM |

None of the three has yet been shown to be more accurate than the others. That is what the next section is for.

## Track record

The clipboard icon at the top right opens the track-record panel. It writes down what each analysis concluded and checks the answer later.

**Logging is automatic.** When an analysis completes, the running mode's conclusion is recorded: outlook, probabilities, score, stage, left / right status, stop, target, and the model used. Whatever mode you use, a free rules-only record is added alongside as the baseline, since the engine computes it on every request anyway. One stock, one mode, one trading day yields one record. Simulated data is never logged.

**Checking is free.** Opening the panel fetches the latest candles and compares each record with the price 5, 10, and 20 trading bars on, without calling any model. A record is final after 20 bars.

**What it reports:**

- Outlook hit rate: bullish requires a gain above 1.5x ATR, bearish a loss beyond 1.5x ATR, neutral a move inside that band.
- Average change after bullish and after bearish calls, against the all-record average. The calls are useful only if the change after bullish clearly exceeds the average.
- Average change for scores ≥ 3.5 versus < 2.5, to see whether the score discriminates.
- Entry plans: target hit first versus stop hit first.
- Gemini calibration: of the records where it said "bullish 70%", did about 70% rise?

Records carry a per-track logic version, so results from different logic are never pooled. With fewer than 30 samples the numbers are indicative only. Records live in the browser with JSON export and import; export before switching devices or clearing browser data.

## Features

- Search stocks across four markets and keep analysis history and quote snapshots in the browser.
- Linked price and indicator panes, daily / weekly switch, red-up or green-up coloring, pattern markers in the UI language.
- Left and right scenarios shown as **not formed, watch, intraday provisional, confirmed, too late**.
- Reports include an overview, strategy and technical detail.
- When enabled, failed model calls return a labeled local report. Missing keys still require configuration.
- Offline simulated data is clearly flagged and is never sent to any model.
- UI in Simplified Chinese, Traditional Chinese, English, and Japanese.

## Analysis coverage

| Category | Coverage |
| --- | --- |
| Trend and volatility | EMA (5/10/20/60/120/200), Bollinger Bands, Ichimoku, ATR, daily / weekly structure |
| Momentum | MACD, KDJ, RSI, recent crosses and divergences |
| Volume and flow | Volume averages, OBV, CMF, volume confirmation |
| Price location | Horizontal support / resistance, Fibonacci retracements, VPVR value area and major nodes |
| Structure and patterns | 18 classical patterns, 24 location-aware candlestick patterns, TD Sequential |
| Market structure | Elliott Wave heuristics; Chanlun fractals, strokes, and pivots |
| Decision support | Setup stage, invalidation, targets, reward / risk, data-quality score cap |

Classical patterns include double and triple tops / bottoms, head and shoulders (and inverse), cup and handle, rounding tops / bottoms, bull and bear flags, rectangles, symmetric / ascending / descending triangles, pennants, and rising / falling wedges. Patterns are evidence, not standalone trade signals.

## Markets and data

| Market | Examples |
| --- | --- |
| US | `AAPL`, `MSFT` |
| Hong Kong | `0700.HK`, `9988.HK` |
| China A-shares | `600519.SS`, `000001.SZ` |
| Japan | `7203.T`, `9984.T` |

The app falls back across Yahoo Finance, EastMoney, Tonghuashun, Kabutan, Tencent, and optional Twelve Data / FMP depending on the market. Live quotes are merged into the snapshot so price, indicators, and score share the latest bar. Last-resort or simulated data is never cached as primary data.

## Quick start

### Requirements

- Node.js 20.9 or later
- npm

### Install and run

```bash
git clone https://github.com/gunzero5158/zenith-quant.git
cd zenith-quant
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Production: `npm run build && npm run start`.

## Configuration

### Large language model

Open **Model Settings** at the top right and enter the provider (Google Gemini, OpenAI, Anthropic, or any OpenAI-compatible service), model name, API key, optional base URL, and whether to enable the local report fallback.

### Gemini decision model

Enter a Google AI Studio API key and configure a report LLM. The defaults are `https://generativelanguage.googleapis.com/v1beta/decisions` · `gemini-decision-2` ([Google Decisions API](https://aistudio.google.com/docs/decisions-api)).

All credentials stay in the browser. During an analysis they pass through this app's server route to the chosen upstream and are not persisted server-side. Private and internal hosts are blocked by default; self-hosted setups that need an internal model can opt in:

```env
ZENITH_ALLOW_PRIVATE_LLM_HOSTS=true
```

### Optional data providers

Create `.env.local` to enable extra fallback providers:

```env
TWELVE_DATA_API_KEY=your_key
FMP_API_KEY=your_key
```

## Commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the dev server |
| `npm run build` | Production build |
| `npm run start` | Start the production server |
| `npm run lint` | Run ESLint |
| `npm run test` | Run Vitest in watch mode |
| `npm run test:run` | Run the test suite once |

## Privacy and limits

- Analysis history, cached reports, track records, display preferences, and model settings are stored in browser storage or cookies; this deployment has no database.
- Market data and model output come from external services and may be delayed, missing, unavailable, or wrong.
- A demo-mode notice means the current result uses simulated data.
- Forecasts are model estimates. Their accuracy on stock data requires out-of-sample evaluation.
- Indicators, patterns, scores, and generated reports are probabilistic decision aids, not price predictions or trade instructions.

## Stack

- Next.js 16 and React 19
- TypeScript
- Lightweight Charts 5
- Tailwind CSS 4
- Vitest

## License

[MIT License](./LICENSE).
