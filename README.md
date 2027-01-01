# A browser agent built with Grok

[![CI](https://github.com/arthurpenn09/local-ai-browser-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/arthurpenn09/local-ai-browser-agent/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](local-browser-agent/package.json)

Grok decides the next browser action. Playwright performs it in Brave.

You give the agent a task in the local web UI. It opens Brave, reads a snapshot of the page (buttons, links, inputs, and visible text), and asks Grok for a single next step: open a URL, click, type, press a key, or wait. It repeats until Grok says the task is done, or until it needs something only you know.

Each planning step is one request to the xAI API, billed to your account. The app lives in [`local-browser-agent/`](local-browser-agent/).

This started as a local Ollama project. In December 2026 the default planner moved to Grok through the OpenAI-compatible API at `https://api.x.ai/v1`. Ollama still works as an optional fallback.

**Experimental.** The agent sees a short text snapshot, not a screenshot. It can misread a page, click the wrong control, or stop early. Watch the Brave window while it runs.

Maintained by [arthurpenn09](https://github.com/arthurpenn09), a student in Switzerland.

## How it works

1. The UI posts a task to an Express server (`local-browser-agent/src/server.js`).
2. The planner (`local-browser-agent/src/planner.js`) sends the goal and the current page to Grok via chat completions at `https://api.x.ai/v1`.
3. The planner expects JSON and keeps one usable action: `goto`, `click`, `type`, `press`, `wait`, `done`, or `ask_user`.
4. Playwright (`local-browser-agent/src/browserController.js`) runs that action in Brave.
5. The loop stops on `done`, `ask_user`, Stop, an error, or the 25-step cap.

`LLM_PROVIDER=grok` is the default. Set `LLM_PROVIDER=ollama` to plan with a local model instead. The browser loop and the UI are the same either way.

## Setup

1. Install [Node.js 20+](https://nodejs.org/) and [Brave](https://brave.com/).
2. Create an API key at [console.x.ai](https://console.x.ai). Live Grok runs need a key with credit.
3. From the app directory:

```bash
cd local-browser-agent
cp .env.example .env
```

A matching example file also sits at the repo root. The server loads `.env` from `local-browser-agent/`.

4. Put the key in `.env` as `XAI_API_KEY`. Do not commit that file.
5. Install and start:

```bash
npm install
npm start
```

6. Open [http://localhost:3333](http://localhost:3333).

The server binds to `127.0.0.1` by default. Brave has to be installed. The server checks the usual Windows, macOS, and Linux paths. If yours is somewhere else, set `BRAVE_PATH` in `.env`.

The default model is `grok-4.7`. Change it with `GROK_MODEL` or the model field in the UI.

## Usage

1. Click **Run Setup Check** and confirm Brave, the planner, and the model look ready.
2. Optionally launch Brave and open a starting URL.
3. Tick the permission box. After that, the agent acts without asking before each click or keystroke.
4. Describe the task and click **Run Task**.
5. Use chat if the agent asks a question, or **Stop Agent** if you want it to halt after the current planner step.

The Brave profile is stored in `local-browser-agent/.agent-browser-profile/` unless you set `BRAVE_PROFILE_DIR`. That profile can keep cookies and logins from earlier runs.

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
| `XAI_TIMEOUT_MS` | `180000` | Per-request timeout for Grok |
| `OLLAMA_MODEL` | `qwen3.5:latest` | Used only when the provider is Ollama |
| `BRAVE_PATH` | auto-detected | Brave executable |
| `BRAVE_PROFILE_DIR` | `.agent-browser-profile` | Persistent Playwright profile |
| `HOST` | `127.0.0.1` | Bind address |
| `PORT` | `3333` | HTTP port |

See [`.env.example`](.env.example) and [`local-browser-agent/.env.example`](local-browser-agent/.env.example).

## Safety

- Treat this as experimental automation of a real browser, not a sandbox.
- After you grant permission, the agent can click, type, and navigate with no per-action confirmation.
- Page text, URLs, and your task are sent to xAI when the planner is Grok.
- The persistent Brave profile may already be signed in to sites you use. Prefer a throwaway profile for experiments.
- Navigation is limited to `http` and `https` URLs.
- Keep `XAI_API_KEY` in `.env`. The repo ignores `.env` files.
- The UI is meant for local use. Leave `HOST` at `127.0.0.1` unless you know you want another bind address.

## Tests

From `local-browser-agent/`:

```bash
npm test
npm run lint
```

The unit tests cover planner JSON parsing, action sanitizing, the Grok provider default, the missing-key guard, and URL checks. `planActions` is tested with a mocked chat client. The suite does not call the xAI API and does not need `XAI_API_KEY`.

## CI

GitHub Actions runs on every push and pull request. The workflow installs with `npm ci`, then runs lint and the unit tests on Node LTS. CI does not use a Grok API key.

## License

[MIT](LICENSE) © 2026 arthurpenn09
