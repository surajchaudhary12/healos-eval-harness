import type {
  CaseEvaluation,
  ClinicalExtraction,
  Diagnosis,
  FieldScores,
  Hallucination,
  Medication,
} from "@test-evals/shared";

export function evaluate(
  pred: ClinicalExtraction,
  gold: ClinicalExtraction,
  transcriptId = "unknown",
  hallucinations: Hallucination[] = [],
): CaseEvaluation {
  const fieldScores: FieldScores = {
    chief_complaint: similarity(pred.chief_complaint, gold.chief_complaint),
    vitals: scoreVitals(pred, gold),
    medications: scoreMedications(pred.medications, gold.medications),
    diagnoses: scoreDiagnoses(pred.diagnoses, gold.diagnoses),
    plan: scorePlan(pred.plan, gold.plan),
    follow_up: scoreFollowUp(pred, gold),
  };

  const score =
    Object.values(fieldScores).reduce((total, value) => total + value, 0) /
    Object.values(fieldScores).length;

  return {
    transcriptId,
    score: roundScore(score),
    fieldScores: mapScores(fieldScores),
    hallucinations,
    hallucinationCount: hallucinations.length,
  };
}

export function similarity(left: string | null | undefined, right: string | null | undefined): number {
  const a = normalizeText(left);
  const b = normalizeText(right);

  if (!a && !b) {
    return 1;
  }

  if (!a || !b) {
    return 0;
  }

  if (a === b || a.includes(b) || b.includes(a)) {
    return 1;
  }

  const editSimilarity = 1 - levenshtein(a, b) / Math.max(a.length, b.length);
  const tokenSimilarity = jaccard(new Set(meaningfulTokens(a)), new Set(meaningfulTokens(b)));
  return clamp(Math.max(editSimilarity, tokenSimilarity * 0.98, editSimilarity * 0.3 + tokenSimilarity * 0.7));
}

export function setF1<T>(
  predicted: T[],
  gold: T[],
  scorePair: (predicted: T, gold: T) => number,
  threshold: number,
): number {
  if (predicted.length === 0 && gold.length === 0) {
    return 1;
  }

  if (predicted.length === 0 || gold.length === 0) {
    return 0;
  }

  const matchedGold = new Set<number>();
  let truePositives = 0;

  for (const item of predicted) {
    let bestIndex = -1;
    let bestScore = 0;

    for (let index = 0; index < gold.length; index += 1) {
      if (matchedGold.has(index)) {
        continue;
      }

      const candidateScore = scorePair(item, gold[index] as T);
      if (candidateScore > bestScore) {
        bestScore = candidateScore;
        bestIndex = index;
      }
    }

    if (bestIndex >= 0 && bestScore >= threshold) {
      truePositives += 1;
      matchedGold.add(bestIndex);
    }
  }

  return roundScore((2 * truePositives) / (predicted.length + gold.length));
}

export function normalizeText(value: string | null | undefined): string {
  return (value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9./%]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeMedicationValue(value: string | null | undefined): string {
  return normalizeText(value)
    .replace(/\bby mouth\b/g, "po")
    .replace(/\borally\b/g, "po")
    .replace(/\bevery\b/g, "q")
    .replace(/\bhours?\b/g, "h")
    .replace(/\btwice daily\b/g, "bid")
    .replace(/\btwo times daily\b/g, "bid")
    .replace(/\bonce daily\b/g, "daily")
    .replace(/\bas needed\b/g, "prn")
    .replace(/\s+/g, "");
}

function scoreVitals(pred: ClinicalExtraction, gold: ClinicalExtraction): number {
  const scores = [
    normalizeText(pred.vitals.bp) === normalizeText(gold.vitals.bp) ? 1 : 0,
    nullableExact(pred.vitals.hr, gold.vitals.hr),
    nullableNumberTolerance(pred.vitals.temp_f, gold.vitals.temp_f, 0.2),
    nullableExact(pred.vitals.spo2, gold.vitals.spo2),
  ];

  return roundScore(scores.reduce((total, value) => total + value, 0) / scores.length);
}

function scoreMedications(pred: Medication[], gold: Medication[]): number {
  return setF1(pred, gold, medicationPairScore, 0.72);
}

function scoreDiagnoses(pred: Diagnosis[], gold: Diagnosis[]): number {
  return setF1(pred, gold, diagnosisPairScore, 0.72);
}

function scorePlan(pred: string[], gold: string[]): number {
  return setF1(pred, gold, (left, right) => similarity(left, right), 0.62);
}

function scoreFollowUp(pred: ClinicalExtraction, gold: ClinicalExtraction): number {
  const intervalScore = nullableExact(pred.follow_up.interval_days, gold.follow_up.interval_days);
  const reasonScore = similarity(pred.follow_up.reason, gold.follow_up.reason);
  return roundScore((intervalScore + reasonScore) / 2);
}

function medicationPairScore(pred: Medication, gold: Medication): number {
  const nameScore = similarity(pred.name, gold.name);
  const doseScore = exactNormalizedScore(pred.dose, gold.dose);
  const frequencyScore = exactNormalizedScore(pred.frequency, gold.frequency);
  const routeScore = exactNormalizedScore(pred.route, gold.route);
  return nameScore * 0.6 + doseScore * 0.2 + frequencyScore * 0.15 + routeScore * 0.05;
}

function diagnosisPairScore(pred: Diagnosis, gold: Diagnosis): number {
  const descriptionScore = similarity(pred.description, gold.description);
  const icdScore = pred.icd10 && gold.icd10 && pred.icd10.toUpperCase() === gold.icd10.toUpperCase() ? 1 : 0;
  return Math.min(1, descriptionScore * 0.85 + icdScore * 0.15);
}

function exactNormalizedScore(left: string | null | undefined, right: string | null | undefined): number {
  const a = normalizeMedicationValue(left);
  const b = normalizeMedicationValue(right);

  if (!a && !b) {
    return 1;
  }

  if (!a || !b) {
    return 0;
  }

  return a === b ? 1 : similarity(a, b);
}

function nullableExact<T>(left: T | null, right: T | null): number {
  if (left === null && right === null) {
    return 1;
  }

  return left === right ? 1 : 0;
}

function nullableNumberTolerance(left: number | null, right: number | null, tolerance: number): number {
  if (left === null && right === null) {
    return 1;
  }

  if (left === null || right === null) {
    return 0;
  }

  return Math.abs(left - right) <= tolerance + 1e-9 ? 1 : 0;
}

function levenshtein(left: string, right: string): number {
  const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  const current = Array.from({ length: right.length + 1 }, () => 0);

  for (let i = 1; i <= left.length; i += 1) {
    current[0] = i;

    for (let j = 1; j <= right.length; j += 1) {
      const substitution = (previous[j - 1] ?? 0) + (left[i - 1] === right[j - 1] ? 0 : 1);
      current[j] = Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, substitution);
    }

    previous.splice(0, previous.length, ...current);
  }

  return previous[right.length] ?? 0;
}

function jaccard(left: Set<string>, right: Set<string>): number {
  const union = new Set([...left, ...right]);
  if (union.size === 0) {
    return 1;
  }

  const intersection = [...left].filter((value) => right.has(value)).length;
  return intersection / union.size;
}

function meaningfulTokens(value: string): string[] {
  const stopWords = new Set(["and", "or", "with", "for", "the", "a", "an", "of", "to"]);
  return value.split(" ").filter((token) => token.length > 0 && !stopWords.has(token));
}

function clamp(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function roundScore(value: number): number {
  return Math.round(clamp(value) * 10_000) / 10_000;
}

function mapScores(scores: FieldScores): FieldScores {
  return {
    chief_complaint: roundScore(scores.chief_complaint),
    vitals: roundScore(scores.vitals),
    medications: roundScore(scores.medications),
    diagnoses: roundScore(scores.diagnoses),
    plan: roundScore(scores.plan),
    follow_up: roundScore(scores.follow_up),
  };
}
