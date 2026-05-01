import { readdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ClinicalExtraction } from "@test-evals/shared";

export interface TranscriptCase {
  id: string;
  transcript: string;
  gold: ClinicalExtraction;
}

const dataDir = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../data");

export async function loadCases(): Promise<TranscriptCase[]> {
  const transcriptDir = resolve(dataDir, "transcripts");
  const goldDir = resolve(dataDir, "gold");
  const files = (await readdir(transcriptDir)).filter((file) => file.endsWith(".txt")).sort();

  return Promise.all(
    files.map(async (file) => {
      const id = file.replace(/\.txt$/, "");
      const [transcript, goldRaw] = await Promise.all([
        readFile(resolve(transcriptDir, file), "utf8"),
        readFile(resolve(goldDir, `${id}.json`), "utf8"),
      ]);

      return {
        id,
        transcript,
        gold: JSON.parse(goldRaw) as ClinicalExtraction,
      };
    }),
  );
}
