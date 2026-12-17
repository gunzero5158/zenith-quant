import { describe, expect, it } from "vitest";
import { DEFAULT_ANALYSIS_MODE, isAnalysisMode } from "../analysisMode";

describe("analysis mode", () => {
  it("keeps local rules as the default", () => {
    expect(DEFAULT_ANALYSIS_MODE).toBe("rule-only");
  });

  it("accepts only the supported modes", () => {
    expect(isAnalysisMode("rule-only")).toBe(true);
    expect(isAnalysisMode("ai-native")).toBe(true);
    expect(isAnalysisMode("gemini-decision")).toBe(true);
    expect(isAnalysisMode("rule-ai")).toBe(false);
    expect(isAnalysisMode(undefined)).toBe(false);
  });

});
