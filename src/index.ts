import { auth } from "@test-evals/auth";
import { env } from "@test-evals/env/server";
import { extractionStrategies, type ExtractionStrategy } from "@test-evals/shared";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";

import { compareRuns, getRunDetail, listRuns, runEvaluation } from "./services/runs.service";

const app = new Hono();

app.use(logger());
app.use(
  "/*",
  cors({
    origin: env.CORS_ORIGIN,
    allowMethods: ["GET", "POST", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization"],
    credentials: true,
  }),
);

app.onError((error, c) => {
  console.error(error);
  return c.json({ error: publicErrorMessage(error) }, 500);
});

app.on(["POST", "GET"], "/api/auth/*", (c) => auth.handler(c.req.raw));

app.get("/api/v1/runs", async (c) => {
  return c.json(await listRuns());
});

app.post("/api/v1/runs", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const strategy = parseStrategy(body.strategy);

  if (!strategy) {
    return c.json({ error: "strategy must be one of zero_shot, few_shot, cot" }, 400);
  }

  const run = await runEvaluation({
    strategy,
    model: typeof body.model === "string" ? body.model : undefined,
    force: body.force === true,
  });

  return c.json(run, 201);
});

app.get("/api/v1/runs/compare", async (c) => {
  const left = c.req.query("left");
  const right = c.req.query("right");

  if (!left || !right) {
    return c.json({ error: "left and right run ids are required" }, 400);
  }

  return c.json(await compareRuns(left, right));
});

app.get("/api/v1/runs/:id", async (c) => {
  return c.json(await getRunDetail(c.req.param("id")));
});

app.get("/", (c) => {
  return c.text("OK");
});

export default {
  port: env.PORT,
  fetch: app.fetch,
};

function parseStrategy(value: unknown): ExtractionStrategy | null {
  return typeof value === "string" && extractionStrategies.includes(value as ExtractionStrategy)
    ? (value as ExtractionStrategy)
    : null;
}

function publicErrorMessage(error: Error): string {
  if (
    error.message.includes("Failed query") ||
    error.message.toLowerCase().includes("password authentication failed")
  ) {
    return "Database request failed. Check DATABASE_URL and run bun run db:push.";
  }

  return error.message;
}
