import { randomUUID } from "node:crypto";
import { and, desc, eq, ne } from "drizzle-orm";
import { db } from "@test-evals/db";
import { evalCaseResults, evalRuns } from "@test-evals/db/schema";
import { env } from "@test-evals/env/server";
import { extractWithTrace, promptHash, SchemaValidationError } from "@test-evals/llm";
import type {
  CaseResultDto,
  ClinicalExtraction,
  ExtractionStrategy,
  FieldName,
  FieldScores,
  RunComparisonDto,
  RunDetailDto,
  RunListItem,
} from "@test-evals/shared";
import { addTokenUsage, emptyTokenUsage, fieldNames } from "@test-evals/shared";

import { loadCases, type TranscriptCase } from "./dataset.service";
import { evaluate } from "./evaluate.service";
import { detectHallucinations } from "./hallucination.service";
import { pendingCaseIds, shouldReuseCachedResult } from "./run-planner";
import { withApiRetry } from "./retry";
import { mapWithConcurrency } from "./semaphore";

export interface RunEvaluationInput {
  strategy: ExtractionStrategy;
  model?: string;
  force?: boolean;
}

type RunRow = typeof evalRuns.$inferSelect;
type CaseRow = typeof evalCaseResults.$inferSelect;

export async function runEvaluation(input: RunEvaluationInput): Promise<RunDetailDto> {
  const model = input.model ?? env.GEMINI_MODEL;
  const hash = promptHash(input.strategy);
  const run = await getOrCreateRun(input.strategy, model, hash, Boolean(input.force));
  const cases = await loadCases();
  const completedIds = input.force ? new Set<string>() : await completedTranscriptIds(run.id);
  const idsToRun = new Set(pendingCaseIds(cases.map((item) => item.id), completedIds));
  const pendingCases = cases.filter((item) => idsToRun.has(item.id));

  await db
    .update(evalRuns)
    .set({ status: "running", error: null, updatedAt: new Date() })
    .where(eq(evalRuns.id, run.id));

  await mapWithConcurrency(pendingCases, 5, async (item) => {
    await processCase({ runId: run.id, item, strategy: input.strategy, model, promptHash: hash, force: Boolean(input.force) });
  });

  await finalizeRun(run.id);
  return getRunDetail(run.id);
}

export async function listRuns(): Promise<RunListItem[]> {
  const rows = await db.select().from(evalRuns).orderBy(desc(evalRuns.createdAt)).limit(50);
  return rows.map(toRunListItem);
}

export async function getRunDetail(runId: string): Promise<RunDetailDto> {
  const [run] = await db.select().from(evalRuns).where(eq(evalRuns.id, runId)).limit(1);
  if (!run) {
    throw new Error(`Run not found: ${runId}`);
  }

  const cases = await db
    .select()
    .from(evalCaseResults)
    .where(eq(evalCaseResults.runId, runId))
    .orderBy(evalCaseResults.transcriptId);

  return {
    ...toRunListItem(run),
    fieldScores: run.fieldScores,
    hallucinationCount: run.hallucinationCount,
    schemaFailureCount: run.schemaFailureCount,
    usage: run.usage,
    cases: cases.map(toCaseDto),
  };
}

export async function compareRuns(leftRunId: string, rightRunId: string): Promise<RunComparisonDto> {
  const [left, right] = await Promise.all([getRunDetail(leftRunId), getRunDetail(rightRunId)]);
  const fieldDiffs = Object.fromEntries(
    fieldNames.map((field) => [field, roundScore((right.fieldScores[field] ?? 0) - (left.fieldScores[field] ?? 0))]),
  ) as Record<FieldName, number>;
  const scoreDiff = (right.score ?? 0) - (left.score ?? 0);

  return {
    left,
    right,
    fieldDiffs,
    winner: Math.abs(scoreDiff) < 0.0001 ? "tie" : scoreDiff > 0 ? "right" : "left",
  };
}

async function getOrCreateRun(
  strategy: ExtractionStrategy,
  model: string,
  hash: string,
  force: boolean,
): Promise<RunRow> {
  if (!force) {
    const [resumeRun] = await db
      .select()
      .from(evalRuns)
      .where(and(eq(evalRuns.strategy, strategy), eq(evalRuns.model, model), eq(evalRuns.promptHash, hash), ne(evalRuns.status, "completed")))
      .orderBy(desc(evalRuns.createdAt))
      .limit(1);

    if (resumeRun) {
      return resumeRun;
    }
  }

  const [run] = await db
    .insert(evalRuns)
    .values({
      id: randomUUID(),
      strategy,
      model,
      promptHash: hash,
      status: "running",
      fieldScores: {},
      usage: emptyTokenUsage(),
      startedAt: new Date(),
    })
    .returning();

  if (!run) {
    throw new Error("Failed to create run");
  }

  return run;
}

async function completedTranscriptIds(runId: string): Promise<Set<string>> {
  const rows = await db
    .select({ transcriptId: evalCaseResults.transcriptId })
    .from(evalCaseResults)
    .where(and(eq(evalCaseResults.runId, runId), eq(evalCaseResults.status, "completed")));

  return new Set(rows.map((row) => row.transcriptId));
}

async function processCase({
  runId,
  item,
  strategy,
  model,
  promptHash: hash,
  force,
}: {
  runId: string;
  item: TranscriptCase;
  strategy: ExtractionStrategy;
  model: string;
  promptHash: string;
  force: boolean;
}) {
  const startedAt = Date.now();
  const cached = await findCachedCase(item.id, strategy, model, hash);

  if (shouldReuseCachedResult(force, cached?.id)) {
    await saveCaseResult({
      id: randomUUID(),
      runId,
      transcriptId: item.id,
      strategy,
      model,
      promptHash: hash,
      status: "completed",
      reusedFromResultId: cached?.id,
      extraction: cached?.extraction ?? null,
      gold: item.gold,
      score: cached?.score ?? null,
      fieldScores: cached?.fieldScores ?? {},
      hallucinations: cached?.hallucinations ?? [],
      hallucinationCount: cached?.hallucinationCount ?? 0,
      schemaFailureCount: cached?.schemaFailureCount ?? 0,
      attempts: cached?.attempts ?? [],
      usage: cached?.usage ?? emptyTokenUsage(),
      costUsd: cached?.costUsd ?? 0,
      durationMs: Date.now() - startedAt,
      error: null,
    });
    return;
  }

  try {
    const trace = await withApiRetry(() => extractWithTrace(item.transcript, strategy, { model }));
    const hallucinations = detectHallucinations(trace.extraction, item.transcript);
    const evaluation = evaluate(trace.extraction, item.gold, item.id, hallucinations);

    await saveCaseResult({
      id: randomUUID(),
      runId,
      transcriptId: item.id,
      strategy,
      model,
      promptHash: hash,
      status: "completed",
      reusedFromResultId: null,
      extraction: trace.extraction,
      gold: item.gold,
      score: evaluation.score,
      fieldScores: evaluation.fieldScores,
      hallucinations,
      hallucinationCount: hallucinations.length,
      schemaFailureCount: trace.schemaFailureCount,
      attempts: trace.attempts,
      usage: trace.usage,
      costUsd: trace.costUsd,
      durationMs: Date.now() - startedAt,
      error: null,
    });
  } catch (error) {
    const attempts = error instanceof SchemaValidationError ? error.attempts : [];
    const usage = addTokenUsage(...attempts.map((attempt) => attempt.usage));
    const message = error instanceof Error ? error.message : String(error);

    await saveCaseResult({
      id: randomUUID(),
      runId,
      transcriptId: item.id,
      strategy,
      model,
      promptHash: hash,
      status: "failed",
      reusedFromResultId: null,
      extraction: null,
      gold: item.gold,
      score: null,
      fieldScores: {},
      hallucinations: [],
      hallucinationCount: 0,
      schemaFailureCount: error instanceof SchemaValidationError ? 1 : 0,
      attempts,
      usage,
      costUsd: 0,
      durationMs: Date.now() - startedAt,
      error: message,
    });
  }
}

async function findCachedCase(
  transcriptId: string,
  strategy: ExtractionStrategy,
  model: string,
  hash: string,
): Promise<CaseRow | undefined> {
  const [cached] = await db
    .select()
    .from(evalCaseResults)
    .where(
      and(
        eq(evalCaseResults.transcriptId, transcriptId),
        eq(evalCaseResults.strategy, strategy),
        eq(evalCaseResults.model, model),
        eq(evalCaseResults.promptHash, hash),
        eq(evalCaseResults.status, "completed"),
      ),
    )
    .orderBy(desc(evalCaseResults.createdAt))
    .limit(1);

  return cached;
}

async function saveCaseResult(values: typeof evalCaseResults.$inferInsert) {
  await db
    .insert(evalCaseResults)
    .values(values)
    .onConflictDoUpdate({
      target: [evalCaseResults.runId, evalCaseResults.transcriptId],
      set: {
        status: values.status,
        reusedFromResultId: values.reusedFromResultId,
        extraction: values.extraction as ClinicalExtraction | null,
        gold: values.gold,
        score: values.score,
        fieldScores: values.fieldScores,
        hallucinations: values.hallucinations,
        hallucinationCount: values.hallucinationCount,
        schemaFailureCount: values.schemaFailureCount,
        attempts: values.attempts,
        usage: values.usage,
        costUsd: values.costUsd,
        durationMs: values.durationMs,
        error: values.error,
        updatedAt: new Date(),
      },
    });
}

async function finalizeRun(runId: string) {
  const [run] = await db.select().from(evalRuns).where(eq(evalRuns.id, runId)).limit(1);
  if (!run) {
    throw new Error(`Run not found: ${runId}`);
  }

  const cases = await db.select().from(evalCaseResults).where(eq(evalCaseResults.runId, runId));
  const completed = cases.filter((item) => item.status === "completed" && item.score !== null);
  const fieldScores = aggregateFieldScores(completed);
  const usage = addTokenUsage(...cases.map((item) => item.usage));
  const totalCostUsd = roundCost(cases.reduce((total, item) => total + item.costUsd, 0));
  const completedAt = new Date();

  await db
    .update(evalRuns)
    .set({
      status: "completed",
      score: completed.length > 0 ? roundScore(completed.reduce((total, item) => total + (item.score ?? 0), 0) / completed.length) : 0,
      fieldScores,
      hallucinationCount: cases.reduce((total, item) => total + item.hallucinationCount, 0),
      schemaFailureCount: cases.reduce((total, item) => total + item.schemaFailureCount, 0),
      usage,
      totalCostUsd,
      durationMs: completedAt.getTime() - run.startedAt.getTime(),
      completedAt,
      error: null,
      updatedAt: completedAt,
    })
    .where(eq(evalRuns.id, runId));
}

function aggregateFieldScores(cases: CaseRow[]): Partial<FieldScores> {
  if (cases.length === 0) {
    return {};
  }

  return Object.fromEntries(
    fieldNames.map((field) => [
      field,
      roundScore(cases.reduce((total, item) => total + (item.fieldScores[field] ?? 0), 0) / cases.length),
    ]),
  ) as FieldScores;
}

function toRunListItem(run: RunRow): RunListItem {
  return {
    id: run.id,
    strategy: run.strategy as ExtractionStrategy,
    model: run.model,
    status: run.status,
    score: run.score,
    totalCostUsd: run.totalCostUsd,
    durationMs: run.durationMs,
    startedAt: run.startedAt.toISOString(),
    completedAt: run.completedAt?.toISOString() ?? null,
  };
}

function toCaseDto(row: CaseRow): CaseResultDto {
  return {
    id: row.id,
    transcriptId: row.transcriptId,
    status: row.status,
    score: row.score,
    fieldScores: row.fieldScores,
    hallucinationCount: row.hallucinationCount,
    schemaFailureCount: row.schemaFailureCount,
    costUsd: row.costUsd,
    durationMs: row.durationMs,
    error: row.error,
  };
}

function roundScore(value: number): number {
  return Math.round(Math.max(0, Math.min(1, value)) * 10_000) / 10_000;
}

function roundCost(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}
