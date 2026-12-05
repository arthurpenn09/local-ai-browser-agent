import OpenAI from "openai";
import ollama from "ollama";

// Grok is the default planner. Ollama remains available via LLM_PROVIDER=ollama.
const XAI_BASE_URL = "https://api.x.ai/v1";
export const DEFAULT_GROK_MODEL = "grok-4.7";
export const DEFAULT_OLLAMA_MODEL = "qwen3.5:latest";
const DEFAULT_TIMEOUT_MS = 180_000;

export function getProvider() {
  const raw = String(process.env.LLM_PROVIDER || "grok").trim().toLowerCase();
  if (raw === "grok" || raw === "ollama") return raw;
  throw new Error(
    `Unknown LLM_PROVIDER "${raw}". Expected "grok" or "ollama".`
  );
}

function envOr(name, fallback) {
  const value = String(process.env[name] || "").trim();
  return value || fallback;
}

export function getDefaultModel(provider = getProvider()) {
  if (provider === "ollama") return envOr("OLLAMA_MODEL", DEFAULT_OLLAMA_MODEL);
  return envOr("GROK_MODEL", DEFAULT_GROK_MODEL);
}

export function providerLabel(provider = getProvider()) {
  return provider === "ollama" ? "Ollama" : "Grok";
}

function apiKey() {
  return String(process.env.XAI_API_KEY || "").trim();
}

export function missingApiKeyError() {
  return new Error(
    "XAI_API_KEY is not set. Add it to .env (see .env.example). Create a key at https://console.x.ai — live runs need a key with credit."
  );
}

export function publicErrorMessage(error) {
  let message = String(error?.message || "Request failed");
  const key = apiKey();
  if (key.length > 4) message = message.split(key).join("[redacted]");
  message = message.replace(/Bearer\s+\S+/gi, "Bearer [redacted]");
  return message.slice(0, 500);
}

function grokTimeoutMs() {
  const parsed = Number(process.env.XAI_TIMEOUT_MS || DEFAULT_TIMEOUT_MS);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_TIMEOUT_MS;
}

function grokReasoningEffort() {
  const raw = String(process.env.GROK_REASONING_EFFORT ?? "low")
    .trim()
    .toLowerCase();
  if (!raw || raw === "default" || raw === "none") return undefined;
  return raw;
}

function getGrokClient() {
  const key = apiKey();
  if (!key) throw missingApiKeyError();
  return new OpenAI({
    apiKey: key,
    baseURL: XAI_BASE_URL,
    timeout: grokTimeoutMs(),
    maxRetries: 1
  });
}

function errorBlob(error) {
  const parts = [error?.message, error?.code, error?.error?.message];
  if (error?.error && typeof error.error === "object") {
    try {
      parts.push(JSON.stringify(error.error));
    } catch {
      // Ignore circular error payloads.
    }
  }
  return parts.filter(Boolean).join(" ");
}

async function createChatCompletion(client, body) {
  try {
    return await client.chat.completions.create(body);
  } catch (error) {
    const detail = errorBlob(error);
    const next = { ...body };
    let changed = false;
    if (next.reasoning_effort && /reasoning_effort/i.test(detail)) {
      delete next.reasoning_effort;
      changed = true;
    }
    if (next.response_format && /response_format/i.test(detail)) {
      delete next.response_format;
      changed = true;
    }
    if (next.max_completion_tokens && /max_completion_tokens/i.test(detail)) {
      delete next.max_completion_tokens;
      changed = true;
    }
    if (!changed) throw error;
    return client.chat.completions.create(next);
  }
}

function textFromContent(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part?.text === "string" ? part.text : ""))
      .join("");
  }
  return "";
}

function messageText(message) {
  const content = textFromContent(message?.content).trim();
  if (content) return content;
  // Some reasoning responses leave the JSON in reasoning_content and an empty content field.
  const reasoning = textFromContent(message?.reasoning_content);
  if (reasoning.includes("{")) return reasoning;
  return content;
}

export async function chat({ messages, model, temperature = 0.2, json = false, maxTokens = 1024 }) {
  const provider = getProvider();
  const selectedModel = String(model || "").trim() || getDefaultModel(provider);

  if (provider === "ollama") {
    const response = await ollama.chat({
      model: selectedModel,
      messages,
      format: json ? "json" : undefined,
      options: { temperature }
    });
    return {
      provider,
      model: selectedModel,
      content: response.message?.content || ""
    };
  }

  const client = getGrokClient();
  const body = {
    model: selectedModel,
    messages,
    temperature,
    max_completion_tokens: maxTokens,
    stream: false
  };
  const effort = grokReasoningEffort();
  if (effort) body.reasoning_effort = effort;
  if (json) body.response_format = { type: "json_object" };

  const completion = await createChatCompletion(client, body);
  return {
    provider,
    model: completion.model || selectedModel,
    content: messageText(completion.choices?.[0]?.message)
  };
}

function normalizeModelName(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/:latest$/, "");
}

function normalizeLoose(name) {
  return normalizeModelName(name).replace(/[^a-z0-9]/g, "");
}

function getInstalledName(entry) {
  if (!entry) return "";
  if (typeof entry === "string") return entry;
  return entry.model || entry.name || entry.id || entry?.details?.family || "";
}

function uniqueNames(entries) {
  const out = [];
  const seen = new Set();
  for (const entry of entries) {
    const name = String(getInstalledName(entry) || "").trim();
    if (!name) continue;
    const key = normalizeModelName(name);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

export function ollamaModelInstalled(models, wanted) {
  const target = normalizeModelName(wanted);
  const targetLoose = normalizeLoose(wanted);
  return models.some((name) => {
    const installed = normalizeModelName(name);
    const installedLoose = normalizeLoose(name);
    return (
      installed === target ||
      installed.startsWith(`${target}:`) ||
      installedLoose === targetLoose
    );
  });
}

function isTextGrokModel(id) {
  if (!/^grok[-.]/i.test(id) && !/^grok$/i.test(id)) return false;
  return !/imagine|voice|video|image|tts|audio|embed/i.test(id);
}

function orderModels(models, defaultModel) {
  const unique = [];
  const seen = new Set();
  for (const name of [defaultModel, ...models]) {
    const trimmed = String(name || "").trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    unique.push(trimmed);
  }
  return unique;
}

async function listGrokModelIds() {
  const client = getGrokClient();
  const page = await client.models.list();
  const rows = Array.isArray(page)
    ? page
    : Array.isArray(page?.data)
      ? page.data
      : [];
  return rows.map((row) => String(row?.id || "")).filter(isTextGrokModel);
}

export async function listModels() {
  const provider = getProvider();
  const defaultModel = getDefaultModel(provider);

  if (provider === "ollama") {
    const listed = await ollama.list();
    return {
      provider,
      models: uniqueNames(listed?.models || []),
      defaultModel
    };
  }

  if (!apiKey()) {
    return {
      provider,
      models: [defaultModel],
      defaultModel,
      warning:
        "XAI_API_KEY is not set, so the picker only shows the configured default. Add a key to .env to load models from the xAI API."
    };
  }

  try {
    const models = await listGrokModelIds();
    return {
      provider,
      models: orderModels(models, defaultModel),
      defaultModel
    };
  } catch (error) {
    return {
      provider,
      models: [defaultModel],
      defaultModel,
      warning: `Could not list xAI models (${publicErrorMessage(error)}). Using ${defaultModel}.`
    };
  }
}

export async function checkLlm(model) {
  const provider = getProvider();
  const selected = String(model || "").trim() || getDefaultModel(provider);
  const label = providerLabel(provider);

  if (provider === "ollama") {
    try {
      const listed = await ollama.list();
      const models = uniqueNames(listed?.models || []);
      const hasModel = ollamaModelInstalled(models, selected);
      return {
        provider,
        model: selected,
        llm: { ok: true, label, message: "Ollama is reachable." },
        modelReady: hasModel
          ? { ok: true, message: `Model '${selected}' is available.` }
          : {
              ok: false,
              message: `Model '${selected}' is not installed. Installed: ${models.join(", ") || "none"}`
            }
      };
    } catch (error) {
      return {
        provider,
        model: selected,
        llm: {
          ok: false,
          label,
          message: `Cannot connect to Ollama. Start Ollama, then retry. ${publicErrorMessage(error)}`
        },
        modelReady: {
          ok: false,
          message: "Model check skipped because Ollama is unreachable."
        }
      };
    }
  }

  if (!apiKey()) {
    return {
      provider,
      model: selected,
      llm: {
        ok: false,
        label,
        message:
          "XAI_API_KEY is not set. Copy .env.example to .env and add a key from https://console.x.ai. Live runs need a key with credit."
      },
      modelReady: {
        ok: false,
        message: `Model '${selected}' is configured, but it was not checked because the API key is missing.`
      }
    };
  }

  try {
    const models = await listGrokModelIds();
    const known = models.length === 0 || models.includes(selected);
    return {
      provider,
      model: selected,
      llm: { ok: true, label, message: "xAI API is reachable and the key was accepted." },
      modelReady: known
        ? { ok: true, message: `Model '${selected}' is selected.` }
        : {
            ok: false,
            message: `Model '${selected}' is not in this account's model list. Examples: ${models.slice(0, 8).join(", ")}`
          }
    };
  } catch (error) {
    return {
      provider,
      model: selected,
      llm: {
        ok: false,
        label,
        message: `xAI API check failed. ${publicErrorMessage(error)}`
      },
      modelReady: {
        ok: false,
        message: "Model check skipped because the xAI API was not reachable."
      }
    };
  }
}
