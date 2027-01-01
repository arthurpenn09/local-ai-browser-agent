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
import { extractJson, parsePlan, planActions, sanitizeActions } from "../src/planner.js";
import { isAllowedNavigationUrl } from "../src/browserController.js";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const appRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const envExample = readFileSync(path.join(appRoot, ".env.example"), "utf8");
const rootEnvExample = readFileSync(path.join(repoRoot, ".env.example"), "utf8");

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

const blankPage = {
  url: "about:blank",
  title: "",
  buttons: [],
  links: [],
  inputs: [],
  textSnippet: ""
};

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

  test("extractJson strips think tags and fenced blocks", () => {
    assert.equal(
      extractJson('<think>plan</think>```json\n{"actions":[]}\n```'),
      '{"actions":[]}'
    );
    assert.equal(
      extractJson('[{"type":"done","why":"finished"}]'),
      '[{"type":"done","why":"finished"}]'
    );
    assert.equal(extractJson("no json here"), "no json here");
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

  test("parsePlan accepts a bare action array and caps the list", () => {
    const many = Array.from({ length: 10 }, (_, index) => ({
      type: "wait",
      ms: index,
      why: `step ${index}`
    }));
    const plan = parsePlan(JSON.stringify(many), "wait around");
    assert.equal(plan.actions.length, 8);
    assert.equal(plan.actions[0].ms, 0);
    assert.equal(plan.goalSummary, "wait around");
  });

  test("sanitizeActions keeps empty type text and drops incomplete clicks", () => {
    const actions = sanitizeActions([
      { type: "type", selector: "input[name=q]", text: "", why: "clear" },
      { type: "click", why: "missing selector" },
      { type: "goto", why: "missing url" },
      { type: "press", selector: "#q", key: "Enter" }
    ]);
    assert.equal(actions.length, 2);
    assert.equal(actions[0].text, "");
    assert.equal(actions[1].type, "press");
  });

  test("planActions uses a mocked chat client and never needs a key", async () => {
    await withEnv({ LLM_PROVIDER: "grok", XAI_API_KEY: undefined }, async () => {
      let captured;
      const plan = await planActions({
        userPrompt: "open example",
        pageContext: blankPage,
        chatFn: async (request) => {
          captured = request;
          return {
            provider: "grok",
            model: "grok-4.7",
            content: JSON.stringify({
              goalSummary: "Open example",
              actions: [
                {
                  type: "goto",
                  url: "https://example.com",
                  why: "start"
                }
              ]
            })
          };
        }
      });

      assert.equal(plan.provider, "grok");
      assert.equal(plan.model, "grok-4.7");
      assert.equal(plan.actions[0].type, "goto");
      assert.equal(plan.actions[0].url, "https://example.com");
      assert.equal(captured.json, true);
      assert.match(captured.messages[0].content, /Grok/);
      assert.match(captured.messages[1].content, /open example/);
    });
  });

  test("planActions still uses the real Grok client when no mock is provided", async () => {
    await withEnv({ LLM_PROVIDER: "grok", XAI_API_KEY: undefined }, async () => {
      await assert.rejects(
        () =>
          planActions({
            userPrompt: "open example",
            pageContext: blankPage
          }),
        /XAI_API_KEY/
      );
    });
  });

  test("navigation allows only http and https URLs", () => {
    assert.equal(isAllowedNavigationUrl("https://example.com/path"), true);
    assert.equal(isAllowedNavigationUrl("http://localhost:3333"), true);
    assert.equal(isAllowedNavigationUrl("file:///etc/passwd"), false);
    assert.equal(isAllowedNavigationUrl("javascript:alert(1)"), false);
    assert.equal(isAllowedNavigationUrl("not a url"), false);
  });

  test(".env.example documents Grok and does not contain a key", () => {
    for (const example of [envExample, rootEnvExample]) {
      assert.match(example, /^LLM_PROVIDER=grok$/m);
      assert.match(example, /^XAI_API_KEY=$/m);
      assert.match(example, /^GROK_MODEL=grok-4\.7$/m);
      assert.match(example, /^OLLAMA_MODEL=/m);
      assert.doesNotMatch(example, /xai-[A-Za-z0-9]{8,}/);
    }
  });
});
