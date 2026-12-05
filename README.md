# A browser agent built with Grok

Grok decides the next browser action. Playwright performs it.

You give the agent a task in the web UI. It opens Brave, reads what is on the page (buttons, links, inputs, and visible text), and asks Grok for a single next step: open a URL, click, type, press a key, or wait. It repeats until Grok says the task is done, or until it needs something only you know.

Each step is one request to the xAI API, billed to your account. The app lives in [`local-browser-agent/`](local-browser-agent/).

This started as a local Ollama project. Grok is now the default planner. Ollama still works as an optional fallback.

## How it works

1. The UI posts a task to an Express server (`local-browser-agent/src/server.js`).
2. The planner (`local-browser-agent/src/planner.js`) sends the goal and the current page to Grok via the OpenAI-compatible chat completions API at `https://api.x.ai/v1`.
3. Playwright (`local-browser-agent/src/browserController.js`) runs the action Grok returns.
4. The loop stops on `done` or `ask_user`.

`LLM_PROVIDER=grok` is the default. Set `LLM_PROVIDER=ollama` to plan with a local model instead. The browser loop and the UI are the same either way.

## Setup

1. Create an API key at [console.x.ai](https://console.x.ai). Live runs need a key with credit.
2. From the app directory:

```bash
cd local-browser-agent
cp .env.example .env
```

3. Put the key in `.env` as `XAI_API_KEY`. Do not commit that file.
4. Install and start:

```bash
npm install
npm start
```

5. Open [http://localhost:3333](http://localhost:3333).

Brave has to be installed. The server checks the usual Windows, macOS, and Linux paths. If yours is somewhere else, set `BRAVE_PATH` in `.env`.

The default model is `grok-4.7` (the current flagship text model). Change it with `GROK_MODEL` or the model field in the UI.

## Optional: Ollama

To plan locally instead of calling xAI, install [Ollama](https://ollama.com), pull a model, and set:

```bash
LLM_PROVIDER=ollama
OLLAMA_MODEL=qwen3.5:latest
```

No xAI key is required in that mode.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `LLM_PROVIDER` | `grok` | `grok` or `ollama` |
| `XAI_API_KEY` | | xAI API key. Required for Grok. |
| `GROK_MODEL` | `grok-4.7` | Model id sent to xAI |
| `GROK_REASONING_EFFORT` | `low` | `low`, `medium`, `high`, or `xhigh` |
| `OLLAMA_MODEL` | `qwen3.5:latest` | Used only when the provider is Ollama |
| `BRAVE_PATH` | auto-detected | Brave executable |
| `PORT` | `3333` | HTTP port |

See [`local-browser-agent/.env.example`](local-browser-agent/.env.example).
