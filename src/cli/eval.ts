import { extractionStrategies, fieldNames, type ExtractionStrategy } from "@test-evals/shared";

import { runEvaluation } from "../services/runs.service";

const args = parseArgs(process.argv.slice(2));

if (!args.strategy) {
  console.error("Usage: bun run eval -- --strategy=zero_shot [--model=gemini-2.5-flash] [--force]");
  process.exit(1);
}

const startedAt = Date.now();
const run = await runEvaluation({
  strategy: args.strategy,
  model: args.model,
  force: args.force,
});

console.log(`Run ${run.id} (${run.strategy}, ${run.model})`);
console.table(
  fieldNames.map((field) => ({
    field,
    avg_score: run.fieldScores[field]?.toFixed(4) ?? "0.0000",
  })),
);
console.log(`Total score: ${(run.score ?? 0).toFixed(4)}`);
console.log(`Total cost: $${run.totalCostUsd.toFixed(6)}`);
console.log(`Total time: ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
console.log(`Schema failures: ${run.schemaFailureCount}`);
console.log(`Hallucinations: ${run.hallucinationCount}`);

process.exit(0);

function parseArgs(values: string[]): { strategy: ExtractionStrategy | null; model?: string; force: boolean } {
  const parsed: { strategy: ExtractionStrategy | null; model?: string; force: boolean } = {
    strategy: null,
    force: false,
  };

  for (const value of values) {
    if (value.startsWith("--strategy=")) {
      const strategy = value.split("=")[1];
      parsed.strategy =
        strategy && extractionStrategies.includes(strategy as ExtractionStrategy)
          ? (strategy as ExtractionStrategy)
          : null;
      continue;
    }

    if (value.startsWith("--model=")) {
      parsed.model = value.split("=")[1];
      continue;
    }

    if (value === "--force") {
      parsed.force = true;
    }
  }

  return parsed;
}
