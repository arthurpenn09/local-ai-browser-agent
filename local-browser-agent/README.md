# A browser agent built with Grok

Grok decides the next browser action. Playwright performs it.

You give the agent a task in the web UI. It opens Brave, reads what is on the page (buttons, links, inputs, and visible text), and asks Grok for a single next step: open a URL, click, type, press a key, or wait. It repeats until Grok says the task is done, or until it needs something only you know.

Each step is one request to the xAI API, billed to your account.

This started as a local Ollama project. Grok is now the default planner. Ollama still works as an optional fallback.

## How it works

1. The UI posts a task to the Express server (`src/server.js`).
2. The planner (`src/planner.js`) sends the goal and the current page to Grok via the OpenAI-compatible chat completions API at `https://api.x.ai/v1`.
3. Playwright (`src/browserController.js`) runs the action Grok returns.
4. The loop stops on `done` or `ask_user`.

`LLM_PROVIDER=grok` is the default. Set `LLM_PROVIDER=ollama` to plan with a local model instead. The browser loop and the UI are the same either way.

## Setup

1. Create an API key at [console.x.ai](https://console.x.ai). Live runs need a key with credit.
2. Copy the example env file and set the key. Do not commit `.env`.

```bash
cp .env.example .env
```

3. Install and start:

```bash
npm install
npm start
```

4. Open [http://localhost:3333](http://localhost:3333).

Brave has to be installed. The server checks the usual Windows, macOS, and Linux paths. If yours is somewhere else, set `BRAVE_PATH` in `.env`.

The default model is `grok-4.7` (the current flagship text model). Change it with `GROK_MODEL` or the model field in the UI.

## Optional: Ollama

To plan locally instead of calling xAI, install [Ollama](https://ollama.com), pull a model, and set:

```bash
LLM_PROVIDER=ollama
OLLAMA_MODEL=qwen3.5:latest
```

No xAI key is required in that mode.

## Layout

- `src/server.js` — Express server and the action loop
- `src/planner.js` — turns a page snapshot into the next action
- `src/llm.js` — Grok by default, Ollama when `LLM_PROVIDER=ollama`
- `src/browserController.js` — Playwright driver for Brave
- `public/` — task UI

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

`npm test` runs the planner unit tests (JSON parsing, provider default, missing-key guard). They do not call the xAI API.
