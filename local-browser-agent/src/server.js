import "dotenv/config";
import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import { browserController } from "./browserController.js";
import { planActions } from "./planner.js";
import {
  chat,
  checkLlm,
  getDefaultModel,
  getProvider,
  listModels,
  providerLabel,
  publicErrorMessage
} from "./llm.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const parsedPort = Number(process.env.PORT || 3333);
const PORT =
  Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort < 65536
    ? parsedPort
    : 3333;
const HOST = String(process.env.HOST || "127.0.0.1").trim() || "127.0.0.1";

let provider;
try {
  provider = getProvider();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

let loopActive = false;

const agentState = {
  running: false,
  stopRequested: false,
  permissionGranted: false,
  goalPrompt: "",
  model: getDefaultModel(provider),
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
    provider: getProvider(),
    model: agentState.model,
    step: agentState.step,
    maxSteps: agentState.maxSteps,
    pendingQuestion: agentState.pendingQuestion,
    logs: agentState.logs,
    chat: agentState.chat
  };
}

async function runAgentLoop() {
  if (loopActive) return;
  if (!agentState.permissionGranted) {
    addLog("Cannot run: permission not granted.");
    agentState.running = false;
    return;
  }

  loopActive = true;
  agentState.running = true;
  addLog("Agent loop started.");

  try {
    try {
      await browserController.launch();
    } catch (error) {
      addLog(`Launch failed: ${publicErrorMessage(error)}`);
      agentState.pendingQuestion =
        "I could not launch Brave. Please fix the Brave path/setup and reply 'retry'.";
      addChat("assistant", agentState.pendingQuestion);
      return;
    }

    if (agentState.stopRequested) {
      addLog("Agent stopped by user.");
      addChat("assistant", "Stopped. I am waiting for your next instruction.");
      return;
    }

    while (agentState.running && !agentState.stopRequested) {
      if (agentState.step >= agentState.maxSteps) {
        addLog("Stopped: reached max steps.");
        agentState.pendingQuestion = `I paused after ${agentState.maxSteps} steps. Say 'continue' if you want me to keep going.`;
        addChat("assistant", agentState.pendingQuestion);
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
          return;
        }

        addLog(
          `${providerLabel(plan.provider)}: ${action.type} (${action.why || "no reason"})`
        );

        if (action.type === "ask_user") {
          agentState.pendingQuestion =
            action.question ||
            action.why ||
            "I need clarification before continuing. What should I do next?";
          addChat("assistant", agentState.pendingQuestion);
          addLog("Paused: waiting for user clarification.");
          return;
        }

        if (action.type === "done") {
          addLog("Task marked done by the planner.");
          addChat("assistant", "Task complete.");
          return;
        }

        if (agentState.stopRequested) {
          break;
        }

        await browserController.execute(action);
        addLog(`Executed step ${agentState.step}: ${action.type}`);
      } catch (error) {
        const message = publicErrorMessage(error);
        agentState.pendingQuestion = `I hit an error: ${message}. Tell me how you'd like to proceed or reply 'retry'.`;
        addChat("assistant", agentState.pendingQuestion);
        addLog(`Error at step ${agentState.step}: ${message}`);
        return;
      }
    }

    if (agentState.stopRequested) {
      addLog("Agent stopped by user.");
      addChat("assistant", "Stopped. I am waiting for your next instruction.");
    }
  } finally {
    loopActive = false;
    agentState.running = false;
  }
}

app.use(express.json({ limit: "1mb" }));
app.use(
  express.static(path.resolve(__dirname, "..", "public"), {
    setHeaders(res) {
      res.setHeader("Cache-Control", "no-store");
    }
  })
);

app.get("/api/health", (_req, res) => {
  try {
    const active = getProvider();
    res.json({
      ok: true,
      provider: active,
      model: getDefaultModel(active),
      xaiKeyConfigured: Boolean(String(process.env.XAI_API_KEY || "").trim())
    });
  } catch (error) {
    res.status(500).json({ ok: false, error: publicErrorMessage(error) });
  }
});

app.get("/api/models", async (_req, res) => {
  try {
    const result = await listModels();
    res.json({ ok: true, ...result });
  } catch (error) {
    let active = "grok";
    try {
      active = getProvider();
    } catch {
      // Keep the response useful even if LLM_PROVIDER is invalid.
    }
    res.status(500).json({
      ok: false,
      error: publicErrorMessage(error),
      provider: active,
      models: [],
      defaultModel: getDefaultModel(active === "ollama" ? "ollama" : "grok")
    });
  }
});

app.get("/api/preflight", async (req, res) => {
  let active;
  try {
    active = getProvider();
  } catch (error) {
    return res.status(500).json({ ok: false, error: publicErrorMessage(error) });
  }

  const model = String(req.query.model || "").trim() || getDefaultModel(active);
  const checks = {
    provider: active,
    model,
    brave: { ok: false, path: "", message: "" },
    llm: { ok: false, label: providerLabel(active), message: "" },
    modelReady: { ok: false, message: "" }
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
    const llm = await checkLlm(model);
    checks.llm = llm.llm;
    checks.modelReady = llm.modelReady;
  } catch (error) {
    checks.llm = {
      ok: false,
      label: providerLabel(active),
      message: publicErrorMessage(error)
    };
    checks.modelReady = {
      ok: false,
      message: "Model check skipped."
    };
  }

  const ok = checks.brave.ok && checks.llm.ok && checks.modelReady.ok;
  res.json({ ok, checks });
});

app.get("/api/agent/state", (_req, res) => {
  res.json({ ok: true, state: snapshotState() });
});

app.post("/api/agent/start", (req, res) => {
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
  if (agentState.running || loopActive) {
    return res.status(400).json({ ok: false, error: "Agent is already running." });
  }

  agentState.permissionGranted = true;
  agentState.goalPrompt = String(prompt);
  agentState.model = String(model || getDefaultModel());
  agentState.step = 0;
  agentState.pendingQuestion = "";
  agentState.memoryNotes = "";
  agentState.stopRequested = false;
  agentState.running = true;
  agentState.logs = [];
  agentState.chat = [];
  addChat("user", agentState.goalPrompt);
  addLog(
    `Task received. Provider: ${providerLabel()}. Model: ${agentState.model}`
  );

  runAgentLoop();
  res.json({ ok: true, state: snapshotState() });
});

app.post("/api/agent/stop", (_req, res) => {
  agentState.stopRequested = true;
  res.json({ ok: true, state: snapshotState() });
});

app.post("/api/agent/reply", (req, res) => {
  const { message } = req.body || {};
  if (!message) {
    return res.status(400).json({ ok: false, error: "Missing message" });
  }
  addChat("user", message);
  agentState.memoryNotes = `${agentState.memoryNotes}\n${message}`.trim();

  if (agentState.pendingQuestion) {
    const resumeAfterCap = /paused after \d+ steps/i.test(
      agentState.pendingQuestion
    );
    agentState.pendingQuestion = "";
    if (resumeAfterCap) agentState.step = 0;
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
  const active = getProvider();
  const selectedModel = String(model || agentState.model || getDefaultModel(active));
  const persona =
    active === "ollama"
      ? "You are the user's browser automation copilot, running on a local Ollama model. Be concise and aware of the running browser task."
      : "You are the user's browser automation copilot, powered by Grok. Be concise and aware of the running browser task.";

  try {
    const contextText = `Current task: ${agentState.goalPrompt || "none"}
Running: ${agentState.running}
Pending question: ${agentState.pendingQuestion || "none"}
Recent logs:
${agentState.logs
  .slice(-6)
  .map((entry) => `- ${entry.text}`)
  .join("\n")}`;

    const response = await chat({
      model: selectedModel,
      temperature: 0.3,
      maxTokens: 600,
      messages: [
        { role: "system", content: persona },
        { role: "user", content: `${contextText}\n\nUser message: ${message}` }
      ]
    });

    const answer = response.content || "No response.";
    addChat("assistant", answer);
    res.json({ ok: true, answer, state: snapshotState() });
  } catch (error) {
    res.status(500).json({ ok: false, error: publicErrorMessage(error) });
  }
});

app.post("/api/launch", async (_req, res) => {
  try {
    const result = await browserController.launch();
    const pageContext = await browserController.getContext();
    res.json({ ok: true, ...result, pageContext });
  } catch (error) {
    res.status(500).json({ ok: false, error: publicErrorMessage(error) });
  }
});

app.post("/api/goto", async (req, res) => {
  const { url } = req.body || {};
  if (!url) return res.status(400).json({ ok: false, error: "Missing url" });
  try {
    const pageContext = await browserController.goto(url);
    res.json({ ok: true, pageContext });
  } catch (error) {
    res.status(500).json({ ok: false, error: publicErrorMessage(error) });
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
      model: model || getDefaultModel()
    });
    res.json({ ok: true, plan, pageContext });
  } catch (error) {
    res.status(500).json({ ok: false, error: publicErrorMessage(error) });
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
    res.status(500).json({ ok: false, error: publicErrorMessage(error) });
  }
});

app.listen(PORT, HOST, () => {
  const model = getDefaultModel(provider);
  const label = providerLabel(provider);
  console.log(
    `${label} browser agent (${provider}, model ${model}) on http://${HOST}:${PORT}`
  );
  if (provider === "grok" && !String(process.env.XAI_API_KEY || "").trim()) {
    console.warn(
      "XAI_API_KEY is not set. Copy .env.example to .env and add a key from https://console.x.ai."
    );
  }
});
