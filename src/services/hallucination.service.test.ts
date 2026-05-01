import { describe, expect, test } from "bun:test";
import type { ClinicalExtraction } from "@test-evals/shared";

import { detectHallucinations } from "./hallucination.service";

describe("hallucination detection", () => {
  test("flags predicted values without transcript support", () => {
    const prediction: ClinicalExtraction = {
      chief_complaint: "sore throat",
      vitals: { bp: "122/78", hr: 88, temp_f: 100.4, spo2: 98 },
      medications: [{ name: "warfarin", dose: null, frequency: null, route: null }],
      diagnoses: [{ description: "viral upper respiratory infection" }],
      plan: ["supportive care"],
      follow_up: { interval_days: null, reason: null },
    };

    const transcript =
      "Vitals BP 122/78 HR 88 Temp 100.4 SpO2 98. Patient has sore throat and viral upper respiratory infection. Plan supportive care.";

    expect(detectHallucinations(prediction, transcript).some((item) => item.value === "warfarin")).toBe(true);
  });

  test("does not flag close grounded values", () => {
    const prediction: ClinicalExtraction = {
      chief_complaint: "sore throat",
      vitals: { bp: null, hr: null, temp_f: null, spo2: null },
      medications: [],
      diagnoses: [],
      plan: ["saline nasal spray"],
      follow_up: { interval_days: null, reason: null },
    };

    const transcript = "The patient reports a sore throat. The plan is saline nasal spray.";
    expect(detectHallucinations(prediction, transcript)).toHaveLength(0);
  });
});
