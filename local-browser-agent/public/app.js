const contextBox = document.getElementById("contextBox");
const promptInput = document.getElementById("promptInput");
const launchBtn = document.getElementById("launchBtn");
const stopBtn = document.getElementById("stopBtn");
const runTaskBtn = document.getElementById("runTaskBtn");
const refreshStateBtn = document.getElementById("refreshStateBtn");
const preflightBtn = document.getElementById("preflightBtn");
const permissionToggle = document.getElementById("permissionToggle");
const urlInput = document.getElementById("urlInput");
const gotoBtn = document.getElementById("gotoBtn");
const modelSelect = document.getElementById("modelSelect");
const providerHint = document.getElementById("providerHint");
const reloadModelsBtn = document.getElementById("reloadModelsBtn");
const customModelInput = document.getElementById("customModelInput");
const checkList = document.getElementById("checkList");
const healthStatus = document.getElementById("healthStatus");
const logBox = document.getElementById("logBox");
const chatBox = document.getElementById("chatBox");
const chatInput = document.getElementById("chatInput");
const chatSendBtn = document.getElementById("chatSendBtn");

let knownLogCount = 0;
let knownChatCount = 0;
let setupOk = null;

function setStatus(text) {
  if (healthStatus) healthStatus.textContent = text;
}

function addLog(message, ts) {
  if (!logBox) return;
  const line = document.createElement("div");
  line.className = "log-line";
  const when = ts ? new Date(ts) : new Date();
  line.textContent = `${when.toLocaleTimeString()} - ${message}`;
  logBox.prepend(line);
}

async function request(url, options = {}) {
  const response = await fetch(url, options);
  const payload = await response.json();
  if (!response.ok) {
    throw new Error(payload.error || "Request failed.");
  }
  return payload;
}

function getChosenModel() {
  const custom = (customModelInput.value || "").trim();
  return custom || modelSelect.value || "";
}

function renderChecks(checks) {
  checkList.innerHTML = "";
  const rows = [
    {
      label: "Brave",
      ok: Boolean(checks.brave?.ok),
      text: checks.brave?.message || "No Brave check."
    },
    {
      label: checks.llm?.label || "Planner",
      ok: Boolean(checks.llm?.ok),
      text: checks.llm?.message || "No planner check."
    },
    {
      label: "Model",
      ok: Boolean(checks.modelReady?.ok),
      text: checks.modelReady?.message || "No model check."
    }
  ];
  rows.forEach((row) => {
    const div = document.createElement("div");
    div.className = `check-row ${row.ok ? "check-ok" : "check-bad"}`;
    div.textContent = `${row.label}: ${row.text}`;
    checkList.appendChild(div);
  });
}

function appendChat(role, content, ts) {
  const row = document.createElement("div");
  row.className = "log-line";
  const when = ts ? new Date(ts).toLocaleTimeString() : new Date().toLocaleTimeString();
  row.textContent = `${when} [${role}] ${content}`;
  chatBox.appendChild(row);
  chatBox.scrollTop = chatBox.scrollHeight;
}

function renderState(state) {
  const slim = {
    provider: state.provider,
    running: state.running,
    step: state.step,
    model: state.model,
    pendingQuestion: state.pendingQuestion || null,
    goalPrompt: state.goalPrompt
  };
  contextBox.textContent = JSON.stringify(slim, null, 2);

  if (state.pendingQuestion) {
    setStatus("Agent waiting for your clarification in chat.");
  } else if (state.stopRequested && state.running) {
    setStatus("Stopping after the current planner step...");
  } else if (state.running) {
    setStatus(`Agent running (${state.step}/${state.maxSteps})...`);
  } else if (setupOk === false) {
    setStatus("Idle. Setup has issues. See diagnostics.");
  } else if (setupOk === true) {
    setStatus("Idle. Setup looks good.");
  } else {
    setStatus("Idle.");
  }

  for (let i = knownLogCount; i < state.logs.length; i += 1) {
    addLog(state.logs[i].text, state.logs[i].ts);
  }
  knownLogCount = state.logs.length;

  for (let i = knownChatCount; i < state.chat.length; i += 1) {
    const m = state.chat[i];
    appendChat(m.role, m.content, m.ts);
  }
  knownChatCount = state.chat.length;
}

function resetStreams() {
  knownLogCount = 0;
  knownChatCount = 0;
  logBox.innerHTML = "";
  chatBox.innerHTML = "";
}

async function refreshState() {
  const out = await request("/api/agent/state");
  renderState(out.state);
}

async function loadModels() {
  try {
    const out = await request("/api/models");
    modelSelect.innerHTML = "";
    const source = out.models?.length ? out.models : [out.defaultModel || "grok-4.7"];
    source.forEach((m) => {
      const option = document.createElement("option");
      option.value = m;
      option.textContent = m;
      modelSelect.appendChild(option);
    });
    if (source.includes(out.defaultModel)) {
      modelSelect.value = out.defaultModel;
    }
    if (providerHint) {
      providerHint.textContent =
        out.provider === "ollama"
          ? "Planner: Ollama (local fallback)."
          : "Planner: Grok, via the xAI API.";
    }
    addLog(`Loaded ${source.length} model(s).`);
    if (out.warning) addLog(out.warning);
  } catch (error) {
    addLog(`Model load failed: ${error.message}`);
  }
}

async function runPreflight() {
  try {
    const out = await request(`/api/preflight?model=${encodeURIComponent(getChosenModel())}`);
    renderChecks(out.checks);
    setupOk = out.ok;
    setStatus(
      out.ok
        ? "Setup looks good."
        : "Setup has issues. See diagnostics."
    );
  } catch (error) {
    setStatus("Preflight failed.");
    addLog(`Preflight failed: ${error.message}`);
    alert(error.message);
  }
}

launchBtn.onclick = async () => {
  try {
    await request("/api/launch", { method: "POST" });
    addLog("Brave launched.");
  } catch (error) {
    addLog(`Launch failed: ${error.message}`);
    alert(error.message);
  }
};

gotoBtn.onclick = async () => {
  const url = urlInput.value.trim();
  if (!url) return;
  try {
    await request("/api/goto", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url })
    });
    addLog(`Navigated to ${url}`);
  } catch (error) {
    addLog(`Navigation failed: ${error.message}`);
    alert(error.message);
  }
};

runTaskBtn.onclick = async () => {
  const prompt = promptInput.value.trim();
  if (!prompt) {
    alert("Please enter a task.");
    return;
  }
  if (!permissionToggle.checked) {
    alert("Please grant autonomous permission first.");
    return;
  }

  try {
    resetStreams();
    const out = await request("/api/agent/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt,
        model: getChosenModel(),
        permissionGranted: permissionToggle.checked
      })
    });
    renderState(out.state);
    addLog("Task started.");
  } catch (error) {
    addLog(`Start failed: ${error.message}`);
    alert(error.message);
  }
};

stopBtn.onclick = async () => {
  try {
    const out = await request("/api/agent/stop", { method: "POST" });
    renderState(out.state);
  } catch (error) {
    addLog(`Stop failed: ${error.message}`);
  }
};

chatSendBtn.onclick = async () => {
  const text = chatInput.value.trim();
  if (!text) return;
  chatInput.value = "";

  try {
    // Always send to agent reply so it can resume when waiting.
    await request("/api/agent/reply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: text })
    });

    // Also ask copilot chat endpoint for direct model conversation.
    const out = await request("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: text, model: getChosenModel() })
    });
    renderState(out.state);
  } catch (error) {
    addLog(`Chat failed: ${error.message}`);
    alert(error.message);
  }
};

chatInput.addEventListener("keydown", async (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    await chatSendBtn.onclick();
  }
});

preflightBtn.onclick = runPreflight;
reloadModelsBtn.onclick = loadModels;
refreshStateBtn.onclick = refreshState;

window.addEventListener("error", (event) => {
  addLog(`Frontend error: ${event.message}`);
});

window.addEventListener("unhandledrejection", (event) => {
  addLog(`Unhandled rejection: ${event.reason?.message || event.reason}`);
});

setInterval(() => {
  refreshState().catch(() => {});
}, 1500);

async function init() {
  await runPreflight();
  await refreshState();
  await loadModels();
}

init();
