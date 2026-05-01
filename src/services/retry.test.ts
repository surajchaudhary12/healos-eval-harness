import { describe, expect, test } from "bun:test";
import { GeminiApiError } from "@test-evals/llm";

import { withApiRetry } from "./retry";

describe("withApiRetry", () => {
  test("backs off and retries Gemini rate limits", async () => {
    let attempts = 0;
    const sleeps: number[] = [];

    const result = await withApiRetry(
      async () => {
        attempts += 1;
        if (attempts < 3) {
          throw new GeminiApiError("rate limited", 429, null);
        }

        return "ok";
      },
      {
        baseDelayMs: 25,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      },
    );

    expect(result).toBe("ok");
    expect(attempts).toBe(3);
    expect(sleeps).toEqual([25, 50]);
  });
});
