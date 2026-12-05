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

function sanitizeActions(actions) {
  if (!Array.isArray(actions)) return [];
  return actions
    .map((action) => ({
      type: String(action?.type || "").trim(),
      why: String(action?.why || "").slice(0, 200),
      url: action?.url ? String(action.url).trim() : undefined,
      selector: action?.selector ? String(action.selector).trim() : undefined,
      text: action?.text ? String(action.text) : undefined,
      key: action?.key ? String(action.key).trim() : undefined,
      ms: action?.ms ? Number(action.ms) : undefined,
      question: action?.question ? String(action.question).slice(0, 500) : undefined
    }))
    .filter((action) => ACTION_TYPES.has(action.type))
    .slice(0, 8);
}

export function extractJson(raw) {
  let text = String(raw || "").trim();
  text = text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) text = fence[1].trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start !== -1 && end > start) return text.slice(start, end + 1);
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
  recentChat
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

  const response = await chat({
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
