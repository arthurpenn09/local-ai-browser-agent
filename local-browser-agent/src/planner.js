import ollama from "ollama";

const DEFAULT_MODEL = process.env.OLLAMA_MODEL || "qwen3.5:latest";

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

function sanitizeActions(actions) {
  if (!Array.isArray(actions)) return [];
  return actions
    .map((action) => ({
      type: String(action.type || "").trim(),
      why: String(action.why || "").slice(0, 200),
      url: action.url ? String(action.url).trim() : undefined,
      selector: action.selector ? String(action.selector).trim() : undefined,
      text: action.text ? String(action.text) : undefined,
      key: action.key ? String(action.key).trim() : undefined,
      ms: action.ms ? Number(action.ms) : undefined,
      question: action.question ? String(action.question).slice(0, 500) : undefined
    }))
    .filter((action) =>
      ["goto", "click", "type", "press", "wait", "done", "ask_user"].includes(
        action.type
      )
    )
    .slice(0, 8);
}

export async function planActions({
  userPrompt,
  pageContext,
  model,
  memoryNotes,
  recentChat
}) {
  const selectedModel = model || DEFAULT_MODEL;
  const system = `You are a browser action planner. Return JSON only, no markdown.
You plan the NEXT BEST browser action for a visible browser controlled by Playwright.
Use robust selectors when possible (prefer text selectors like text=Login, input[name='q'], #id).
If you are missing required information from the user, return ONE action:
{"type":"ask_user","question":"...","why":"..."}.
If task is complete, return one action with type done.
JSON schema to follow exactly: ${schemaHint}`;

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

  const response = await ollama.chat({
    model: selectedModel,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user }
    ],
    options: {
      temperature: 0.1
    }
  });

  const raw = response.message?.content || "{}";
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = {
      goalSummary: "Fallback because model did not emit valid JSON.",
      actions: [{ type: "done", why: "Model output was not valid JSON." }]
    };
  }

  const actions = sanitizeActions(parsed.actions);
  return {
    model: selectedModel,
    goalSummary: String(parsed.goalSummary || userPrompt).slice(0, 300),
    actions:
      actions.length > 0
        ? actions
        : [{ type: "done", why: "No valid action produced." }]
  };
}
