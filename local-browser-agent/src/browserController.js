import path from "path";
import fs from "fs";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

const MAX_WAIT_MS = 30_000;

export function isAllowedNavigationUrl(url) {
  try {
    const parsed = new URL(String(url || ""));
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function requireSelector(selector, actionType) {
  const value = String(selector || "").trim();
  if (!value) {
    throw new Error(`Action '${actionType}' needs a selector.`);
  }
  return value;
}

const DEFAULT_BRAVE_PATHS = [
  "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
  "C:\\Program Files (x86)\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
  process.env.LOCALAPPDATA
    ? path.join(
        process.env.LOCALAPPDATA,
        "BraveSoftware",
        "Brave-Browser",
        "Application",
        "brave.exe"
      )
    : "",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  "/usr/bin/brave-browser",
  "/usr/bin/brave",
  "/snap/bin/brave"
].filter(Boolean);

class BrowserController {
  constructor() {
    this.context = null;
    this.page = null;
  }

  async launch() {
    if (this.context && this.page) {
      return { alreadyRunning: true };
    }

    const executablePath = this.resolveBravePath();
    const profileDir =
      process.env.BRAVE_PROFILE_DIR ||
      path.resolve(process.cwd(), ".agent-browser-profile");

    try {
      this.context = await chromium.launchPersistentContext(profileDir, {
        channel: undefined,
        executablePath,
        headless: false,
        args: ["--start-maximized"]
      });
    } catch (error) {
      throw new Error(
        `Failed to launch Brave via Playwright. Check BRAVE_PATH in .env. Details: ${error.message}`,
        { cause: error }
      );
    }

    const pages = this.context.pages();
    this.page = pages[0] || (await this.context.newPage());
    await this.page.bringToFront();
    return { alreadyRunning: false };
  }

  resolveBravePath() {
    const fromEnv = process.env.BRAVE_PATH;
    if (fromEnv && fs.existsSync(fromEnv)) {
      return fromEnv;
    }
    const detected = DEFAULT_BRAVE_PATHS.find((p) => p && fs.existsSync(p));
    if (detected) {
      return detected;
    }
    throw new Error(
      `Brave executable not found. Set BRAVE_PATH in .env. Tried: ${DEFAULT_BRAVE_PATHS.join(", ")}`
    );
  }

  async ensure() {
    if (!this.context || !this.page) {
      await this.launch();
    }
  }

  async goto(url) {
    await this.ensure();
    if (!isAllowedNavigationUrl(url)) {
      throw new Error("Only http and https URLs are allowed.");
    }
    await this.page.goto(url, { waitUntil: "domcontentloaded" });
    return this.getContext();
  }

  async click(selector) {
    await this.ensure();
    await this.page.click(requireSelector(selector, "click"), { timeout: 7000 });
    return this.getContext();
  }

  async type(selector, text) {
    await this.ensure();
    if (text == null) {
      throw new Error("Action 'type' needs text.");
    }
    await this.page.fill(requireSelector(selector, "type"), String(text));
    return this.getContext();
  }

  async press(selector, key) {
    await this.ensure();
    const pressed = String(key || "").trim();
    if (!pressed) {
      throw new Error("Action 'press' needs a key.");
    }
    await this.page.focus(requireSelector(selector, "press"));
    await this.page.keyboard.press(pressed);
    return this.getContext();
  }

  async wait(ms) {
    await this.ensure();
    const parsed = Number(ms);
    const duration = Number.isFinite(parsed) ? parsed : 1000;
    const clamped = Math.min(Math.max(duration, 0), MAX_WAIT_MS);
    await delay(clamped);
    return this.getContext();
  }

  async getContext() {
    await this.ensure();
    const snapshot = await this.page.evaluate(() => {
      const text = document.body?.innerText || "";
      const buttons = Array.from(document.querySelectorAll("button"))
        .slice(0, 15)
        .map((el) => el.innerText.trim())
        .filter(Boolean);
      const links = Array.from(document.querySelectorAll("a"))
        .slice(0, 15)
        .map((el) => el.innerText.trim())
        .filter(Boolean);
      const inputs = Array.from(document.querySelectorAll("input, textarea"))
        .slice(0, 15)
        .map((el) => ({
          tag: el.tagName.toLowerCase(),
          type: el.getAttribute("type") || "",
          name: el.getAttribute("name") || "",
          placeholder: el.getAttribute("placeholder") || "",
          id: el.id || ""
        }));

      return {
        textSnippet: text.slice(0, 3000),
        buttons,
        links,
        inputs
      };
    });

    return {
      url: this.page.url(),
      title: await this.page.title(),
      ...snapshot
    };
  }

  async execute(action) {
    const { type } = action;
    if (type === "goto") return this.goto(action.url);
    if (type === "click") return this.click(action.selector);
    if (type === "type") return this.type(action.selector, action.text);
    if (type === "press") return this.press(action.selector, action.key);
    if (type === "wait") {
      return this.wait(action.ms == null ? 1000 : Number(action.ms));
    }
    if (type === "done") return this.getContext();
    throw new Error(`Unsupported action type: ${type}`);
  }
}

export const browserController = new BrowserController();
