# Grok browser agent

This directory contains the runnable app. The full project notes, safety section, and CI badge are in the [root README](../README.md).

Grok plans each browser step. Playwright carries it out in Brave. Ollama remains available as a local fallback.

## Setup

```bash
cp .env.example .env   # set XAI_API_KEY for Grok
npm install
npm start
```

Then open [http://localhost:3333](http://localhost:3333). Brave must be installed, or set `BRAVE_PATH`.

Live Grok runs need a key from [console.x.ai](https://console.x.ai) with credit. Do not commit `.env`.

## Scripts

- `npm start` — run the local UI and agent loop
- `npm test` — planner and parser unit tests with a mocked LLM client
- `npm run lint` — ESLint

## Layout

- `src/server.js` — Express server and the action loop
- `src/planner.js` — turns a page snapshot into the next action
- `src/llm.js` — Grok by default, Ollama when `LLM_PROVIDER=ollama`
- `src/browserController.js` — Playwright driver for Brave
- `public/` — task UI
- `test/` — unit tests that do not call the xAI API
