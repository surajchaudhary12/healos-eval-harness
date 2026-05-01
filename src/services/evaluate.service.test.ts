import { describe, expect, test } from "bun:test";

import { evaluate, setF1, similarity } from "./evaluate.service";

describe("evaluate service", () => {
  test("fuzzy matching scores similar clinical strings highly", () => {
    expect(similarity("sore throat and nasal congestion", "nasal congestion with sore throat")).toBeGreaterThan(0.7);
  });

  test("set F1 returns the expected score on a tiny synthetic case", () => {
    const score = setF1(["ibuprofen", "amoxicillin"], ["ibuprofen", "metformin"], (left, right) => (left === right ? 1 : 0), 1);
    expect(score).toBe(0.5);
  });

  test("temperature vitals allow a 0.2F tolerance", () => {
    const base = {
      chief_complaint: "cough",
      vitals: { bp: "120/80", hr: 70, temp_f: 100.1, spo2: 98 },
      medications: [],
      diagnoses: [],
      plan: [],
      follow_up: { interval_days: null, reason: null },
    };

    const result = evaluate(
      { ...base, vitals: { ...base.vitals, temp_f: 100.3 } },
      base,
    );

    expect(result.fieldScores.vitals).toBe(1);
  });
});
