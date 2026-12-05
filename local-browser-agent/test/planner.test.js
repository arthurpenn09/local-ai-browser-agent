import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  DEFAULT_GROK_MODEL,
  chat,
  getDefaultModel,
  getProvider,
  publicErrorMessage
} from "../src/llm.js";
import { parsePlan } from "../src/planner.js";

const envExample = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".env.example"),
  "utf8"
);

function withEnv(overrides, fn) {
  const previous = {};
  for (const key of Object.keys(overrides)) {
    previous[key] = process.env[key];
    if (overrides[key] === undefined) delete process.env[key];
    else process.env[key] = overrides[key];
  }
  const finish = () => {
    for (const key of Object.keys(overrides)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  };
  try {
    const result = fn();
    if (result && typeof result.then === "function") {
      return result.finally(finish);
    }
    finish();
    return result;
  } catch (error) {
    finish();
    throw error;
  }
}

describe("grok planner", { concurrency: 1 }, () => {
  test("defaults to Grok and grok-4.7", () => {
    withEnv({ LLM_PROVIDER: undefined, GROK_MODEL: undefined }, () => {
      assert.equal(getProvider(), "grok");
      assert.equal(getDefaultModel(), DEFAULT_GROK_MODEL);
      assert.equal(DEFAULT_GROK_MODEL, "grok-4.7");
    });
  });

  test("honors the provider flag and model overrides", () => {
    withEnv(
      {
        LLM_PROVIDER: "ollama",
        OLLAMA_MODEL: "llama3.2:latest",
        GROK_MODEL: "grok-4.5"
      },
      () => {
        assert.equal(getProvider(), "ollama");
        assert.equal(getDefaultModel(), "llama3.2:latest");
      }
    );

    withEnv({ LLM_PROVIDER: "grok", GROK_MODEL: "grok-4.5" }, () => {
      assert.equal(getDefaultModel(), "grok-4.5");
    });

    withEnv({ LLM_PROVIDER: "nope" }, () => {
      assert.throws(() => getProvider(), /LLM_PROVIDER/);
    });
  });

  test("grok chat refuses to run without an API key", async () => {
    await withEnv({ LLM_PROVIDER: "grok", XAI_API_KEY: undefined }, async () => {
      await assert.rejects(
        () => chat({ messages: [{ role: "user", content: "hi" }] }),
        /XAI_API_KEY/
      );
    });
  });

  test("error text does not keep the API key", () => {
    withEnv({ XAI_API_KEY: "xai-test-secret-value" }, () => {
      const text = publicErrorMessage(
        new Error("rejected token xai-test-secret-value and Bearer xai-test-secret-value")
      );
      assert.equal(text.includes("xai-test-secret-value"), false);
      assert.match(text, /\[redacted\]/);
    });
  });

  test("parsePlan reads fenced JSON and drops unknown actions", () => {
    const plan = parsePlan(
      "```json\n" +
        JSON.stringify({
          goalSummary: "Open the site",
          actions: [
            { type: "goto", url: "https://example.com", why: "start" },
            { type: "explode", why: "no" }
          ]
        }) +
        "\n```",
      "open example"
    );
    assert.equal(plan.goalSummary, "Open the site");
    assert.equal(plan.actions.length, 1);
    assert.deepEqual(plan.actions[0].type, "goto");
    assert.equal(plan.actions[0].url, "https://example.com");
  });

  test("parsePlan ignores think tags and falls back on garbage", () => {
    const thought = parsePlan(
      '<think>click the logo</think>{"goalSummary":"done","actions":[{"type":"done","why":"finished"}]}',
      "finish"
    );
    assert.equal(thought.actions[0].type, "done");
    assert.equal(thought.actions[0].why, "finished");

    const fallback = parsePlan("I cannot do that", "goal");
    assert.equal(fallback.actions[0].type, "done");
    assert.match(fallback.actions[0].why, /valid JSON/);
  });

  test(".env.example documents Grok and does not contain a key", () => {
    assert.match(envExample, /^LLM_PROVIDER=grok$/m);
    assert.match(envExample, /^XAI_API_KEY=$/m);
    assert.match(envExample, /^GROK_MODEL=grok-4\.7$/m);
    assert.match(envExample, /^OLLAMA_MODEL=/m);
    assert.doesNotMatch(envExample, /xai-[A-Za-z0-9]{8,}/);
  });
});
