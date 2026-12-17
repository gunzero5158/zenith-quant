import {afterEach, expect, it, vi} from "vitest";
import {runAnalysisEngine} from "../analysisEngine";
import {buildAiNativeAnalystPrompt} from "../aiNativeAnalysisPrompt";
import {validateAiAnalysisResult} from "../aiAnalysisResult";
import {firstQuestions, recentSeries, requestGeminiDecision} from "../geminiDecision";
import {buildGeminiReportPrompt, mergeGeminiDecisionWithReport} from "../geminiReportPrompt";
import {resolveGeminiEndpoint, validateAnswers, type Questions} from "../geminiClient";

const bars = (length:number, interval = 1) => Array.from({length}, (_,i) => ({
  date:new Date(Date.UTC(2026,10,20 - interval*(length-i-1))),
  open:100+i, close:101+i, high:102+i, low:99+i, volume:150000+i,
}));
function sample(count = 250) {
  const engine = runAnalysisEngine({symbol:"APP", dailyCandles:bars(count),weeklyCandles:bars(count,7),
    asOf:"2026-11-21T00:00:00Z"});
  return {...engine, sr:engine.supportResistance,
    series:{daily:recentSeries(engine.daily),weekly:recentSeries(engine.weekly)},
    language:"en",currencySymbol:"$"};
}

afterEach(()=>vi.unstubAllGlobals());

it.each([119,120,199,200])("respects EMA history boundaries at %s daily bars", count=>{
  const data = sample(count);
  const ema = data.snapshot.items.find(i=>i.family==="ema" && i.timeframe==="daily")!;
  const qs = firstQuestions(data.snapshot);
  for (const period of [120,200] as const) {
    const key = period === 120 ? "ema120" : "ema200";
    expect(ema.values?.[key]).toEqual(count >= period ? data.daily[key].at(-1) : "unavailable");
    if (count === period) expect(ema.values?.[key+"Slope"]).toBe("unknown");
    expect(Boolean(qs["dailyEma"+period])).toBe(count >= period);
  }
  expect(data.localReport.technicalAnalysis).toContain("EMA200");
  expect(ema.values?.ema60).toEqual(expect.any(Number));
  expect(qs.exhaustionDown).toBeDefined();
  expect(qs.exhaustionUp).toBeDefined();
  expect(Object.keys(firstQuestions({...data.snapshot,items:[]}))).toHaveLength(24);
});

function mockDecisions(plan:string, path?:string) {
  const requests: {input:string; questions:Questions}[] = [];
  vi.stubGlobal("fetch",vi.fn(async (url:string, init:RequestInit)=>{
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/decisions");
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe("gemini-decision-2");
    requests.push(body);
    const answers = Object.fromEntries(Object.entries(body.questions as Questions).map(([key,q])=>{
      if(q.type==="noul") return [key,{noul:0.7,confidence:0.7}];
      const keys = Object.keys(q.criteria);
      const choice = path && key==="direction5" ? "bearish" : path && key.startsWith("path") ? path : key==="plan" ? plan : q.type==="score" ? "3" : keys[0];
      const probabilities = Object.fromEntries(keys.map(k=>[k,Number(k===choice)]));
      return [key,{...(q.type==="score"?{score:3}:{choice}), probabilities,confidence:1}];
    }));
    return Response.json({answers});
  }));
  return requests;
}

it.each(["rebound_0_0","breakout_0_0","wait_pullback","none"])("synthesizes a grounded %s decision", async plan=>{
  const data=sample();
  data.snapshot.priceAction = undefined;
  data.snapshot.levels = plan==="none" ? [] : [
    {kind:"support",source:"horizontal",price:340,strength:1},
    {kind:"resistance",source:"horizontal",price:355,strength:1},
  ];
  const requests=mockDecisions(plan);
  const decision=await requestGeminiDecision(data,{apiKey:"test"},Date.now()+10000);
  expect(requests).toHaveLength(2);
  const facts=JSON.parse(requests[0].input);
  expect(facts.daily).toHaveLength(60);
  expect(facts.weekly).toHaveLength(26);
  expect(facts.evidence).toHaveLength(data.snapshot.items.length);
  expect(facts.evidence[0]).not.toHaveProperty("direction");
  for(const name of ["ruleScore","tradePlans","weeklyRegime","scoreCap"]) expect(requests[0].input).not.toContain(name);
  const second=JSON.parse(requests[1].input);
  expect(second.facts).toEqual(facts);
  expect(second.questions).toEqual(requests[0].questions);
  expect(second.answers.exhaustionDown.noul).toBe(0.7);
  expect(second.answers.direction5.choice).toBe("bullish");
  expect(second.answers.direction10.choice).toBe("bullish");
  if(plan==="none") expect(Object.keys(second.options)).not.toContain("rebound_0_0");
  for(const prompt of [buildAiNativeAnalystPrompt(data),buildGeminiReportPrompt({...data,decision})]) {
    expect(prompt).toContain('"ema120":');
    expect(prompt).toContain('"ema200":');
  }
  const reason={text:"Test evidence",evidenceIds:[data.snapshot.items[0].id]};
  const merged=mergeGeminiDecisionWithReport(decision,{
    overview:"Summary",technicalAnalysis:"Analysis",strategyCommentary:"Strategy",reasons:[reason],
    strategyTexts:{holder:reason,leftEntry:reason,rightAdd:reason,exitStop:reason},
  },"en");
  const result=validateAiAnalysisResult(merged,data.snapshot);
  expect(result.scoreAssessment.forecast?.horizon).toBe(plan.startsWith("rebound")?5:10);
  expect(result.scoreAssessment.activeSetup).toBe(plan.startsWith("rebound")?"left":plan.startsWith("breakout")?"right":"none");
  if (plan.startsWith("rebound")) {
    expect(result.scoreAssessment.riskPlan.stop).toBe(345.5);
    expect(result.scoreAssessment.riskPlan.rewardRisk).toBe(1.11);
  }
});

it("accepts rounded score probabilities in the documented Decisions API format",()=>{
  const q = {rating:{type:"score" as const,criteria:["low","middle","high"],instructions:"Rate this"}};
  const rating = {score:1.12,probabilities:{0:0.03,1:0.83,2:0.15},confidence:0.73};
  expect(validateAnswers(q,{rating}).rating.score).toBe(1.12);
});

it.each(["early","later","lower","neither"])("requires a time-limited path against a bearish close: %s",async path=>{
  const data=sample();
  data.snapshot.levels=[{kind:"resistance",source:"horizontal",price:355,strength:1}];
  const requests=mockDecisions(path==="early"?"rebound_0_0":"wait_rebound",path);
  const decision=await requestGeminiDecision(data,{apiKey:"test"},Date.now()+10000);
  const options=JSON.parse(requests[1].input).options;
  expect(Boolean(options.rebound_0_0)).toBe(path==="early");
  expect(decision.exitBySession).toBe(path==="early"?2:undefined);
  expect(decision.outlook).toBe("bearish");
  expect(decision.forecasts[10].event.bandPct).toBeGreaterThan(decision.forecasts[5].event.bandPct);
});

it("rejects missing, fabricated or empty distributions",()=>{
  const q = {test:{type:"choice" as const,criteria:{a:"wait",b:"enter"},instructions:"Select a plan"}};
  expect(()=>validateAnswers(q,{})).toThrow();
  for(const choice of ["a","fake"]) {
    expect(()=>validateAnswers(q,{test:{confidence:1,choice,probabilities:{a:0,b:0}}})).toThrow();
  }
  expect(()=>resolveGeminiEndpoint("https://localhost")).toThrow();
});
