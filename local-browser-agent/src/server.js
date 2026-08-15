import "dotenv/config";
import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import ollama from "ollama";
import { browserController } from "./browserController.js";
import { planActions } from "./planner.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT || 3333);
const DEFAULT_MODEL = process.env.OLLAMA_MODEL || "qwen3.5:latest";

function normalizeModelName(name) {
  return String(name || "").trim().toLowerCase().replace(/:latest$/, "");
}

function normalizeLoose(name) {
  return normalizeModelName(name).replace(/[^a-z0-9]/g, "");
}

function getModelName(entry) {
  if (!entry) return "";
  if (typeof entry === "string") return entry;
  return (
    entry.model ||
    entry.name ||
    entry.id ||
    entry?.details?.family ||
    ""
  );
}

function getInstalledModelNames(listResult) {
  const raw = listResult?.models || [];
  const out = [];
  const seen = new Set();

  for (const entry of raw) {
    const name = String(getModelName(entry) || "").trim();
    if (!name) continue;
    const key = normalizeModelName(name);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }

  return out;
}

const agentState = {
  running: false,
  stopRequested: false,
  permissionGranted: false,
  goalPrompt: "",
  model: DEFAULT_MODEL,
  step: 0,
  maxSteps: 25,
  pendingQuestion: "",
  memoryNotes: "",
  logs: [],
  chat: []
};

function addLog(text) {
  const entry = {
    ts: new Date().toISOString(),
    text
  };
  agentState.logs.push(entry);
  if (agentState.logs.length > 300) {
    agentState.logs = agentState.logs.slice(-300);
  }
}

function addChat(role, content) {
  const entry = {
    ts: new Date().toISOString(),
    role,
    content: String(content || "")
  };
  agentState.chat.push(entry);
  if (agentState.chat.length > 200) {
    agentState.chat = agentState.chat.slice(-200);
  }
}

function snapshotState() {
  return {
    running: agentState.running,
    stopRequested: agentState.stopRequested,
    permissionGranted: agentState.permissionGranted,
    goalPrompt: agentState.goalPrompt,
    model: agentState.model,
    step: agentState.step,
    maxSteps: agentState.maxSteps,
    pendingQuestion: agentState.pendingQuestion,
    logs: agentState.logs,
    chat: agentState.chat
  };
}

async function runAgentLoop() {
  if (agentState.running) return;
  if (!agentState.permissionGranted) {
    addLog("Cannot run: permission not granted.");
    return;
  }

  agentState.running = true;
  agentState.stopRequested = false;
  addLog("Agent loop started.");

  try {
    await browserController.launch();
  } catch (error) {
    agentState.running = false;
    addLog(`Launch failed: ${error.message}`);
    agentState.pendingQuestion =
      "I could not launch Brave. Please fix the Brave path/setup and reply 'retry'.";
    addChat("assistant", agentState.pendingQuestion);
    return;
  }

  while (agentState.running && !agentState.stopRequested) {
    if (agentState.step >= agentState.maxSteps) {
      agentState.running = false;
      addLog("Stopped: reached max steps.");
      addChat(
        "assistant",
        `I paused after ${agentState.maxSteps} steps. Say 'continue' if you want me to keep going.`
      );
      return;
    }

    agentState.step += 1;
    addLog(`Planning step ${agentState.step}...`);

    try {
      const pageContext = await browserController.getContext();
      const recentChat = agentState.chat
        .slice(-8)
        .map((m) => `${m.role}: ${m.content}`)
        .join("\n");

      const plan = await planActions({
        userPrompt: agentState.goalPrompt,
        pageContext,
        model: agentState.model,
        memoryNotes: agentState.memoryNotes,
        recentChat
      });

      const action = (plan.actions || [])[0];
      if (!action) {
        addLog("No action returned; stopping.");
        agentState.running = false;
        return;
      }

      addLog(`Action: ${action.type} (${action.why || "no reason"})`);

      if (action.type === "ask_user") {
        agentState.pendingQuestion =
          action.question ||
          action.why ||
          "I need clarification before continuing. What should I do next?";
        addChat("assistant", agentState.pendingQuestion);
        addLog("Paused: waiting for user clarification.");
        agentState.running = false;
        return;
      }

      if (action.type === "done") {
        addLog("Task marked done by model.");
        addChat("assistant", "Task complete.");
        agentState.running = false;
        return;
      }

      await browserController.execute(action);
      addLog(`Executed step ${agentState.step}: ${action.type}`);
    } catch (error) {
      agentState.running = false;
      agentState.pendingQuestion = `I hit an error: ${error.message}. Tell me how you'd like to proceed or reply 'retry'.`;
      addChat("assistant", agentState.pendingQuestion);
      addLog(`Error at step ${agentState.step}: ${error.message}`);
      return;
    }
  }

  agentState.running = false;
  if (agentState.stopRequested) {
    addLog("Agent stopped by user.");
    addChat("assistant", "Stopped. I am waiting for your next instruction.");
  }
}

app.use(express.json({ limit: "1mb" }));
app.use(
  express.static(path.resolve(__dirname, "..", "public"), {
    setHeaders(res) {
      // Avoid stale cached frontend assets while iterating quickly.
      res.setHeader("Cache-Control", "no-store");
    }
  })
);

app.get("/api/health", async (_req, res) => {
  res.json({
    ok: true,
    model: DEFAULT_MODEL
  });
});

app.get("/api/models", async (_req, res) => {
  try {
    const list = await ollama.list();
    const models = getInstalledModelNames(list);
    res.json({ ok: true, models, defaultModel: DEFAULT_MODEL });
  } catch (error) {
    res.status(500).json({
      ok: false,
      error: `Cannot load models from Ollama. ${error.message}`,
      models: [],
      defaultModel: DEFAULT_MODEL
    });
  }
});

app.get("/api/preflight", async (req, res) => {
  const model = String(req.query.model || DEFAULT_MODEL);
  const checks = {
    model,
    brave: { ok: false, path: "", message: "" },
    ollama: { ok: false, message: "" },
    modelPulled: { ok: false, message: "" }
  };

  try {
    const bravePath = browserController.resolveBravePath();
    checks.brave = {
      ok: true,
      path: bravePath,
      message: "Brave executable found."
    };
  } catch (error) {
    checks.brave = {
      ok: false,
      path: "",
      message: error.message
    };
  }

  try {
    const list = await ollama.list();
    const models = getInstalledModelNames(list);
    checks.ollama = { ok: true, message: "Ollama is reachable." };
    const wanted = normalizeModelName(model);
    const wantedLoose = normalizeLoose(model);
    const hasModel = models.some((m) => {
      const installed = normalizeModelName(m);
      const installedLoose = normalizeLoose(m);
      return (
        installed === wanted ||
        installed.startsWith(`${wanted}:`) ||
        installedLoose === wantedLoose
      );
    });
    checks.modelPulled = hasModel
      ? { ok: true, message: `Model '${model}' is available.` }
      : {
          ok: false,
          message: `Model '${model}' missing. Installed: ${models.join(", ") || "none found"}`
        };
  } catch (error) {
    checks.ollama = {
      ok: false,
      message: `Cannot connect to Ollama. Start Ollama app/service. Details: ${error.message}`
    };
    checks.modelPulled = {
      ok: false,
      message: "Model check skipped because Ollama is unreachable."
    };
  }

  const ok = checks.brave.ok && checks.ollama.ok && checks.modelPulled.ok;
  res.json({ ok, checks });
});

app.get("/api/agent/state", async (_req, res) => {
  res.json({ ok: true, state: snapshotState() });
});

app.post("/api/agent/start", async (req, res) => {
  const { prompt, model, permissionGranted } = req.body || {};
  if (!prompt) {
    return res.status(400).json({ ok: false, error: "Missing prompt" });
  }
  if (!permissionGranted) {
    return res.status(400).json({
      ok: false,
      error: "Permission is required. Enable autonomous control first."
    });
  }
  if (agentState.running) {
    return res.status(400).json({ ok: false, error: "Agent is already running." });
  }

  agentState.permissionGranted = true;
  agentState.goalPrompt = String(prompt);
  agentState.model = String(model || DEFAULT_MODEL);
  agentState.step = 0;
  agentState.pendingQuestion = "";
  agentState.memoryNotes = "";
  agentState.stopRequested = false;
  agentState.logs = [];
  agentState.chat = [];
  addChat("user", agentState.goalPrompt);
  addLog(`Task received. Model: ${agentState.model}`);

  runAgentLoop();
  res.json({ ok: true, state: snapshotState() });
});

app.post("/api/agent/stop", async (_req, res) => {
  agentState.stopRequested = true;
  agentState.running = false;
  res.json({ ok: true, state: snapshotState() });
});

app.post("/api/agent/reply", async (req, res) => {
  const { message } = req.body || {};
  if (!message) {
    return res.status(400).json({ ok: false, error: "Missing message" });
  }
  addChat("user", message);
  agentState.memoryNotes = `${agentState.memoryNotes}\n${message}`.trim();

  if (agentState.pendingQuestion) {
    agentState.pendingQuestion = "";
    addLog("Received clarification from user.");
    if (!agentState.running) {
      runAgentLoop();
    }
  }

  res.json({ ok: true, state: snapshotState() });
});

app.post("/api/chat", async (req, res) => {
  const { message, model } = req.body || {};
  if (!message) {
    return res.status(400).json({ ok: false, error: "Missing message" });
  }
  const selectedModel = String(model || agentState.model || DEFAULT_MODEL);

  try {
    const contextText = `Current task: ${agentState.goalPrompt || "none"}
Running: ${agentState.running}
Pending question: ${agentState.pendingQuestion || "none"}
Recent logs:
${agentState.logs.slice(-6).map((l) => `- ${l.text}`).join("\n")}`;

    const response = await ollama.chat({
      model: selectedModel,
      messages: [
        {
          role: "system",
          content:
            "You are the user's local automation copilot. Be concise, helpful, and aware of the running browser task."
        },
        {
          role: "user",
          content: `${contextText}\n\nUser message: ${message}`
        }
      ],
      options: { temperature: 0.3 }
    });

    const answer = response.message?.content || "No response.";
    addChat("assistant", answer);
    res.json({ ok: true, answer, state: snapshotState() });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

app.post("/api/launch", async (_req, res) => {
  try {
    const result = await browserController.launch();
    const pageContext = await browserController.getContext();
    res.json({ ok: true, ...result, pageContext });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

app.post("/api/goto", async (req, res) => {
  const { url } = req.body || {};
  if (!url) return res.status(400).json({ ok: false, error: "Missing url" });
  try {
    const pageContext = await browserController.goto(url);
    res.json({ ok: true, pageContext });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

app.post("/api/plan", async (req, res) => {
  const { prompt, model } = req.body || {};
  if (!prompt) {
    return res.status(400).json({ ok: false, error: "Missing prompt" });
  }

  try {
    const pageContext = await browserController.getContext();
    const plan = await planActions({
      userPrompt: prompt,
      pageContext,
      model: model || DEFAULT_MODEL
    });
    res.json({ ok: true, plan, pageContext });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

app.post("/api/execute", async (req, res) => {
  const { action } = req.body || {};
  if (!action?.type) {
    return res.status(400).json({ ok: false, error: "Missing action.type" });
  }

  try {
    const pageContext = await browserController.execute(action);
    res.json({ ok: true, pageContext });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

app.listen(PORT, () => {
  console.log(`Local Browser Agent running on http://localhost:${PORT}`);
});
