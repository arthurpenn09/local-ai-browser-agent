import { chat, getDefaultModel, getProvider } from "./llm.js";

const schemaHint = `{
  "goalSummary": "string",
  "actions": [
    {
      "type": "goto|click|type|press|wait|done|ask_user",
      "why": "short reason",
      "url": "required only for goto",
      "selector": "required for click/type/press",
      "text": "required for type",
      "key": "required for press, example Enter",
      "ms": "required for wait",
      "question": "required for ask_user"
    }
  ]
}`;

const ACTION_TYPES = new Set([
  "goto",
  "click",
  "type",
  "press",
  "wait",
  "done",
  "ask_user"
]);

function optionalTrimmed(value) {
  if (value == null) return undefined;
  const text = String(value).trim();
  return text ? text : undefined;
}

function optionalText(value) {
  if (value == null) return undefined;
  return String(value);
}

function optionalMs(value) {
  if (value == null || value === "") return undefined;
  const ms = Number(value);
  return Number.isFinite(ms) ? ms : undefined;
}

function isCompleteAction(action) {
  if (action.type === "goto") return Boolean(action.url);
  if (action.type === "click") return Boolean(action.selector);
  if (action.type === "type") {
    return Boolean(action.selector) && action.text !== undefined;
  }
  if (action.type === "press") return Boolean(action.selector) && Boolean(action.key);
  if (action.type === "wait") {
    return action.ms === undefined || action.ms >= 0;
  }
  return true;
}

export function sanitizeActions(actions) {
  if (!Array.isArray(actions)) return [];
  return actions
    .map((action) => ({
      type: String(action?.type || "").trim(),
      why: String(action?.why || "").slice(0, 200),
      url: optionalTrimmed(action?.url),
      selector: optionalTrimmed(action?.selector),
      text: optionalText(action?.text),
      key: optionalTrimmed(action?.key),
      ms: optionalMs(action?.ms),
      question: action?.question
        ? String(action.question).slice(0, 500)
        : undefined
    }))
    .filter((action) => ACTION_TYPES.has(action.type) && isCompleteAction(action))
    .slice(0, 8);
}

export function extractJson(raw) {
  let text = String(raw || "").trim();
  text = text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) text = fence[1].trim();

  const objStart = text.indexOf("{");
  const arrStart = text.indexOf("[");
  const arrayFirst =
    arrStart !== -1 && (objStart === -1 || arrStart < objStart);

  if (arrayFirst) {
    const arrEnd = text.lastIndexOf("]");
    if (arrEnd > arrStart) return text.slice(arrStart, arrEnd + 1);
  }

  const objEnd = text.lastIndexOf("}");
  if (objStart !== -1 && objEnd > objStart) return text.slice(objStart, objEnd + 1);
  return text || "{}";
}

export function parsePlan(raw, userPrompt) {
  let parsed;
  try {
    parsed = JSON.parse(extractJson(raw));
  } catch {
    parsed = {
      goalSummary: "Fallback because the model did not emit valid JSON.",
      actions: [{ type: "done", why: "Model output was not valid JSON." }]
    };
  }

  if (Array.isArray(parsed)) parsed = { actions: parsed };

  const actions = sanitizeActions(parsed.actions);
  return {
    goalSummary: String(parsed.goalSummary || userPrompt || "").slice(0, 300),
    actions:
      actions.length > 0
        ? actions
        : [{ type: "done", why: "No valid action produced." }]
  };
}

function systemPrompt(provider) {
  const who =
    provider === "ollama"
      ? "You are a browser action planner."
      : "You are Grok, planning the next action for a browser controlled by Playwright.";
  return `${who} Return JSON only, no markdown.
Plan exactly one next action. The browser will run it, then you will see the updated page.
Use robust selectors when possible (prefer text selectors like text=Login, input[name='q'], #id).
If you are missing required information from the user, return ONE action:
{"type":"ask_user","question":"...","why":"..."}.
If the task is complete, return one action with type done.
JSON schema to follow exactly: ${schemaHint}`;
}

export async function planActions({
  userPrompt,
  pageContext,
  model,
  memoryNotes,
  recentChat,
  chatFn = chat
}) {
  const provider = getProvider();
  const selectedModel = String(model || "").trim() || getDefaultModel(provider);
  const user = `User goal:
${userPrompt}

Memory notes:
${memoryNotes || "none"}

Recent chat:
${recentChat || "none"}

Current page context:
URL: ${pageContext.url}
Title: ${pageContext.title}
Buttons: ${JSON.stringify(pageContext.buttons)}
Links: ${JSON.stringify(pageContext.links)}
Inputs: ${JSON.stringify(pageContext.inputs)}
Visible text snippet:
${pageContext.textSnippet}`;

  const response = await chatFn({
    model: selectedModel,
    temperature: 0.1,
    json: true,
    maxTokens: 800,
    messages: [
      { role: "system", content: systemPrompt(provider) },
      { role: "user", content: user }
    ]
  });

  const plan = parsePlan(response.content, userPrompt);
  return {
    provider: response.provider,
    model: response.model,
    ...plan
  };
}
