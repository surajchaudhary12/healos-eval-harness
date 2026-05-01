import { describe, expect, test } from "bun:test";

import { pendingCaseIds, shouldReuseCachedResult } from "./run-planner";

describe("run planner", () => {
  test("supports resumability by skipping completed case ids", () => {
    expect(pendingCaseIds(["case_001", "case_002", "case_003"], new Set(["case_001"]))).toEqual([
      "case_002",
      "case_003",
    ]);
  });

  test("reuses cached results unless force is requested", () => {
    expect(shouldReuseCachedResult(false, "result-1")).toBe(true);
    expect(shouldReuseCachedResult(true, "result-1")).toBe(false);
  });
});
