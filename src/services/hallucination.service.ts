import type { ClinicalExtraction, Hallucination } from "@test-evals/shared";

import { normalizeText, similarity } from "./evaluate.service";

interface CandidateValue {
  field: string;
  value: string;
}

export function detectHallucinations(prediction: ClinicalExtraction, transcript: string): Hallucination[] {
  const normalizedTranscript = normalizeText(transcript);
  const candidates = flattenPrediction(prediction);

  return candidates
    .filter((candidate) => !isGrounded(candidate.value, normalizedTranscript))
    .map((candidate) => ({
      field: candidate.field,
      value: candidate.value,
      reason: "Value was not found as a substring or close fuzzy match in the transcript.",
    }));
}

export function isGrounded(value: string, normalizedTranscript: string): boolean {
  const normalized = normalizeText(value);
  if (!normalized || normalized.length <= 1) {
    return true;
  }

  if (normalizedTranscript.includes(normalized)) {
    return true;
  }

  const tokens = normalized.split(" ").filter((token) => token.length > 2);
  if (tokens.length > 0 && tokens.every((token) => normalizedTranscript.includes(token))) {
    return true;
  }

  const windows = transcriptWindows(normalizedTranscript, Math.max(1, tokens.length));
  return windows.some((window) => similarity(window, normalized) >= 0.82);
}

function flattenPrediction(prediction: ClinicalExtraction): CandidateValue[] {
  const values: CandidateValue[] = [
    { field: "chief_complaint", value: prediction.chief_complaint },
    { field: "vitals.bp", value: prediction.vitals.bp ?? "" },
    { field: "vitals.hr", value: prediction.vitals.hr?.toString() ?? "" },
    { field: "vitals.temp_f", value: prediction.vitals.temp_f?.toString() ?? "" },
    { field: "vitals.spo2", value: prediction.vitals.spo2?.toString() ?? "" },
    { field: "follow_up.interval_days", value: prediction.follow_up.interval_days?.toString() ?? "" },
    { field: "follow_up.reason", value: prediction.follow_up.reason ?? "" },
  ];

  prediction.medications.forEach((medication, index) => {
    values.push(
      { field: `medications.${index}.name`, value: medication.name },
      { field: `medications.${index}.dose`, value: medication.dose ?? "" },
      { field: `medications.${index}.frequency`, value: medication.frequency ?? "" },
      { field: `medications.${index}.route`, value: medication.route ?? "" },
    );
  });

  prediction.diagnoses.forEach((diagnosis, index) => {
    values.push({ field: `diagnoses.${index}.description`, value: diagnosis.description });
  });

  prediction.plan.forEach((item, index) => {
    values.push({ field: `plan.${index}`, value: item });
  });

  return values.filter((item) => item.value.trim().length > 0);
}

function transcriptWindows(normalizedTranscript: string, tokenCount: number): string[] {
  const tokens = normalizedTranscript.split(" ");
  const width = Math.min(tokens.length, Math.max(tokenCount + 2, 4));
  const windows: string[] = [];

  for (let index = 0; index <= tokens.length - width; index += 1) {
    windows.push(tokens.slice(index, index + width).join(" "));
  }

  return windows;
}
