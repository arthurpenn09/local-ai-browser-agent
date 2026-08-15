# Local Browser Agent

A small project to automate browser tasks using local LLMs (via Ollama) and Playwright.

## How it works
The agent takes a task from the user, opens a browser page, reads the visible elements on the screen (buttons, links, text inputs), and asks the local model to decide the next step (like clicking a button, typing in a field, or going to a URL).

It runs locally with Ollama, so it doesn't need paid API keys or cloud services.

## Project Structure
- `src/server.js`: Express server that handles the backend and main action loop.
- `src/planner.js`: Prompts the local Ollama model to pick the next browser action.
- `src/browserController.js`: Playwright wrapper to open and control the browser window.
- `public/`: Simple web UI to enter tasks and see the agent's progress.

## Setup

1. Make sure you have [Ollama](https://ollama.ai) installed and running locally with a model downloaded:
```bash
ollama pull qwen2.5:latest
```

2. Install Node dependencies:
```bash
npm install
```

3. Start the server:
```bash
npm start
```

4. Open `http://localhost:3333` in your browser.
