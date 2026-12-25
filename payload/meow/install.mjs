#!/usr/bin/env node
// Idempotently installs/repairs the MeoW notification bridge.
// Supports creating missing config files for detected agents, generating the
// OpenCode plugin from a template, and optional CLI flags used by the portable
// PowerShell bootstrap.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MEOW_DIR, ensureDirs, logEntry, DEFAULT_CONFIG, managedCommand, readExisting, backupExisting, isManagedPlugin, isManagedShim } from "./core.mjs";

const HOME = os.homedir();
const NODE_EXE = process.execPath.replace(/\\/g, "/");
const HOOK_JS = path.join(MEOW_DIR, "hook.mjs").replace(/\\/g, "/");
const OPENCODE_PLUGIN_PATH = path.join(HOME, ".config", "opencode", "plugins", "meow-notify.js");
const STAMP = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 17) + "-" + process.pid;
const BACKUP_ROOT = path.join(MEOW_DIR, "backups", STAMP);

function parseOptions(argv) {
  const opts = { bootstrap: false, nickname: "", agents: null, pluginTemplate: "" };
  const setAgents = (value) => {
    const text = String(value || "").trim();
    opts.agents =
      !text || text === "-" || text.toLowerCase() === "none"
        ? new Set()
        : new Set(text.split(",").map((s) => s.trim()).filter(Boolean));
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--bootstrap") {
      opts.bootstrap = true;
    } else if (arg === "--nickname") {
      opts.nickname = argv[++i] ?? "";
    } else if (arg.startsWith("--nickname=")) {
      opts.nickname = arg.slice("--nickname=".length);
    } else if (arg === "--plugin-template") {
      opts.pluginTemplate = argv[++i] ?? "";
    } else if (arg.startsWith("--plugin-template=")) {
      opts.pluginTemplate = arg.slice("--plugin-template=".length);
    } else if (arg === "--agents") {
      setAgents(argv[++i] ?? "");
    } else if (arg.startsWith("--agents=")) {
      setAgents(arg.slice("--agents=".length));
    }
  }
  return opts;
}

const options = parseOptions(process.argv.slice(2));

function shouldInstall(agent) {
  return options.agents === null || options.agents.has(agent);
}

function cmd(agent, event) {
  if (agent === "codex" && process.platform === "win32") {
    // PowerShell requires the call operator for quoted executable paths.
    const quote = (path) => "'" + path.replaceAll("'", "''") + "'";
    return `& ${quote(NODE_EXE)} ${quote(HOOK_JS)} codex`;
  }
  return `"${NODE_EXE}" "${HOOK_JS}" ${agent}${event ? ` ${event}` : ""}`;
}

function backup(file) {
  backupExisting(file, BACKUP_ROOT);
}

function isPlainObject(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function readJsonDoc(file) {
  const original = readExisting(file);
  if (original === null) return { doc: {}, original, missing: true };
  if (!original.trim()) return { doc: {}, original, missing: false };
  const doc = JSON.parse(original.replace(/^\uFEFF/, ""));
  if (!isPlainObject(doc)) throw new Error("根节点必须是 JSON 对象");
  return { doc, original, missing: false };
}

function saveDocIfChanged(file, doc, original) {
  const text = JSON.stringify(doc, null, 2) + "\n";
  if (original === text) return false;
  if (original !== null) backup(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, "utf8");
  return true;
}

function messageOf(error) {
  return String((error && error.message) || error || "未知错误");
}

const results = [];
function report(name, status, detail = "") {
  results.push({ name, status, detail });
  const icon = status === "updated" ? "✅" : status === "ok" ? "✅" : status === "skip" ? "⏭️" : "❌";
  console.log(`${icon} ${name}: ${status}${detail ? " — " + detail : ""}`);
}

// ---------------------------------------------------------------------------
// Config

function ensureConfig() {
  const configFile = path.join(MEOW_DIR, "config.json");
  const defaultFile = path.join(MEOW_DIR, "config.default.json");
  const nickname = String(options.nickname || "").trim();

  const configText = readExisting(configFile);
  if (configText === null) {
    let template = {
      ...DEFAULT_CONFIG,
      events: { ...DEFAULT_CONFIG.events },
      agents: { ...DEFAULT_CONFIG.agents },
      send: { ...DEFAULT_CONFIG.send },
    };
    try {
      const raw = JSON.parse(readExisting(defaultFile));
      if (isPlainObject(raw)) template = { ...template, ...raw };
    } catch {}
    const cfg = { ...template, nickname };
    fs.writeFileSync(configFile, JSON.stringify(cfg, null, 2) + "\n", "utf8");
    if (nickname) report("配置", "updated", "已创建 config.json 并写入 nickname");
    else report("配置", "error", "已创建 config.json，但 nickname 为空；请用 -Nickname 指定或稍后手动编辑");
    return;
  }

  let cfg;
  try {
    cfg = JSON.parse(configText.replace(/^\uFEFF/, ""));
  } catch (error) {
    return report("配置", "error", `config.json 解析失败: ${messageOf(error)}`);
  }
  if (!isPlainObject(cfg)) return report("配置", "error", "config.json 根节点必须是 JSON 对象");

  const current = typeof cfg.nickname === "string" ? cfg.nickname.trim() : "";
  if (!current) {
    if (!nickname) {
      return report("配置", "error", "config.json 缺少 nickname；请用 -Nickname 指定或手动编辑");
    }
    backup(configFile);
    cfg.nickname = nickname;
    fs.writeFileSync(configFile, JSON.stringify(cfg, null, 2) + "\n", "utf8");
    return report("配置", "updated", "已补写 nickname");
  }
  if (nickname && nickname !== current) {
    return report("配置", "ok", "保留现有 nickname");
  }
  report("配置", "ok", "已配置昵称");
}

// ---------------------------------------------------------------------------
// Agent hook registration

function upsertHook(list, agent, group) {
  const desired = group.hooks?.[0] ?? group;
  let found = false;
  let changed = false;
  for (const item of list) {
    const commands = Array.isArray(item?.hooks) ? item.hooks : [item];
    for (const entry of commands) {
      const field = managedCommand(entry, agent);
      if (!field) continue;
      found = true;
      if (entry[field] !== desired[field]) {
        entry[field] = desired[field];
        changed = true;
      }
    }
  }
  if (!found) list.push(group);
  return !found || changed;
}

function addHooks(doc, file, original, missing, name, agent, entries) {
  if (doc.hooks === undefined) doc.hooks = {};
  if (!isPlainObject(doc.hooks)) throw new Error("hooks 字段不是 JSON 对象");
  const changed = missing;
  let added = false;
  for (const [event, group] of entries) {
    if (doc.hooks[event] === undefined) doc.hooks[event] = [];
    if (!Array.isArray(doc.hooks[event])) throw new Error(`hooks.${event} 不是数组`);
    if (upsertHook(doc.hooks[event], agent, group)) added = true;
  }
  if (!changed && !added) return report(name, "ok");
  saveDocIfChanged(file, doc, original);
  report(name, "updated", missing ? "已创建配置并写入 MeoW hooks" : "已写入 MeoW hooks");
}

function installClaude() {
  const name = "Claude Code";
  if (!shouldInstall("claude")) return report(name, "skip", "未检测到，跳过");
  const file = path.join(HOME, ".claude", "settings.json");
  try {
    const { doc, original, missing } = readJsonDoc(file);
    const hook = () => ({ type: "command", command: cmd("claude"), timeout: 8 });
    addHooks(doc, file, original, missing, name, "claude", [
      ["UserPromptSubmit", { hooks: [hook()] }],
      ["Stop", { hooks: [hook()] }],
      ["StopFailure", { hooks: [hook()] }],
      ["PermissionRequest", { matcher: "*", hooks: [hook()] }],
      [
        "Notification",
        {
          matcher: "idle_prompt|elicitation_dialog|elicitation_url_dialog|agent_needs_input",
          hooks: [hook()],
        },
      ],
    ]);
  } catch (error) {
    report(name, "error", messageOf(error));
  }
}

function installCodex() {
  const name = "Codex";
  if (!shouldInstall("codex")) return report(name, "skip", "未检测到，跳过");
  const file = path.join(HOME, ".codex", "hooks.json");
  try {
    const { doc, original, missing } = readJsonDoc(file);
    const hook = (extra = {}) => ({ hooks: [{ type: "command", command: cmd("codex"), timeout: 5, ...extra }] });
    addHooks(doc, file, original, missing, name, "codex", [
      ["UserPromptSubmit", hook()],
      ["Stop", hook()],
      ["PermissionRequest", hook()],
      ["PostModelRequest", hook({ async: true })],
    ]);
  } catch (error) {
    report(name, "error", messageOf(error));
  }
}

function installGemini() {
  const name = "Gemini CLI";
  if (!shouldInstall("gemini")) return report(name, "skip", "未检测到，跳过");
  const file = path.join(HOME, ".gemini", "settings.json");
  try {
    const { doc, original, missing } = readJsonDoc(file);
    const hook = (hookName) => ({
      hooks: [
        {
          type: "command",
          name: hookName,
          description: "MeoW notification bridge",
          command: cmd("gemini"),
          timeout: 3000,
        },
      ],
    });
    addHooks(doc, file, original, missing, name, "gemini", [
      ["BeforeAgent", hook("meow-notify-start")],
      ["AfterAgent", hook("meow-notify-done")],
      ["Notification", hook("meow-notify-attention")],
    ]);
  } catch (error) {
    report(name, "error", messageOf(error));
  }
}

function installAntigravity() {
  const name = "Antigravity CLI";
  if (!shouldInstall("antigravity")) return report(name, "skip", "未检测到，跳过");
  const file = path.join(HOME, ".gemini", "config", "hooks.json");
  try {
    const { doc, original, missing } = readJsonDoc(file);
    let changed = missing;
    if (doc.meow === undefined) {
      doc.meow = { enabled: true, Stop: [] };
      changed = true;
    }
    if (!isPlainObject(doc.meow)) throw new Error("meow 字段不是 JSON 对象");
    if (doc.meow.enabled !== true) {
      doc.meow.enabled = true;
      changed = true;
    }
    if (doc.meow.Stop === undefined) {
      doc.meow.Stop = [];
      changed = true;
    }
    if (!Array.isArray(doc.meow.Stop)) throw new Error("meow.Stop 不是数组");
    if (upsertHook(doc.meow.Stop, "antigravity", { type: "command", command: cmd("antigravity", "Stop"), timeout: 5 })) changed = true;
    if (!changed) return report(name, "ok");
    saveDocIfChanged(file, doc, original);
    report(name, "updated", missing ? "已创建配置并写入 meow.Stop" : "已写入 meow.Stop");
  } catch (error) {
    report(name, "error", messageOf(error));
  }
}

function installCopilot() {
  const name = "Copilot CLI";
  if (!shouldInstall("copilot")) return report(name, "skip", "未检测到，跳过");
  const file = path.join(HOME, ".copilot", "settings.json");
  try {
    const { doc, original, missing } = readJsonDoc(file);
    const quote = (value) => "'" + value.replaceAll("'", "''") + "'";
    const ps = (event) => ({
      type: "command",
      powershell: "& " + quote(NODE_EXE) + " " + quote(HOOK_JS) + " copilot " + event,
      timeoutSec: 5,
    });
    addHooks(doc, file, original, missing, name, "copilot", [
      ["userPromptSubmitted", ps("userPromptSubmitted")],
      ["agentStop", ps("agentStop")],
      ["notification", { ...ps("notification"), matcher: "permission_prompt|elicitation_dialog" }],
      ["errorOccurred", ps("errorOccurred")],
    ]);
  } catch (error) {
    report(name, "error", messageOf(error));
  }
}

function installCursor() {
  const name = "Cursor";
  if (!shouldInstall("cursor")) return report(name, "skip", "未检测到，跳过");
  const file = path.join(HOME, ".cursor", "hooks.json");
  try {
    const { doc, original, missing } = readJsonDoc(file);
    let changed = missing;
    if (!doc.version) {
      doc.version = 1;
      changed = true;
    }
    if (doc.hooks === undefined) {
      doc.hooks = {};
      changed = true;
    }
    if (!isPlainObject(doc.hooks)) throw new Error("hooks 字段不是 JSON 对象");
    for (const [event, suffix] of [
      ["stop", "stop"],
      ["afterAgentResponse", "afterAgentResponse"],
    ]) {
      if (doc.hooks[event] === undefined) {
        doc.hooks[event] = [];
        changed = true;
      }
      if (!Array.isArray(doc.hooks[event])) throw new Error(`hooks.${event} 不是数组`);
      if (upsertHook(doc.hooks[event], "cursor", { command: cmd("cursor", suffix), timeout: 5 })) changed = true;
    }
    if (!changed) return report(name, "ok");
    saveDocIfChanged(file, doc, original);
    report(name, "updated", missing ? "已创建配置并写入 stop / afterAgentResponse" : "已写入 stop / afterAgentResponse");
  } catch (error) {
    report(name, "error", messageOf(error));
  }
}

// ---------------------------------------------------------------------------
// OpenCode plugin

function installOpenCode() {
  const name = "OpenCode 插件";
  const templateFile = options.pluginTemplate
    ? path.resolve(options.pluginTemplate)
    : path.join(MEOW_DIR, "opencode-plugin.template.js");
  try {
    if (!fs.existsSync(templateFile)) {
      return report(name, "error", `未找到插件模板: ${templateFile}`);
    }
    const template = readExisting(templateFile);
    if (!template.includes("__MEOW_NODE_EXE_JSON__") || !template.includes("__MEOW_HOOK_JS_JSON__")) {
      return report(name, "error", "插件模板缺少占位符");
    }
    const output = template
      .replaceAll("__MEOW_NODE_EXE_JSON__", JSON.stringify(NODE_EXE))
      .replaceAll("__MEOW_HOOK_JS_JSON__", JSON.stringify(HOOK_JS));
    const target = OPENCODE_PLUGIN_PATH;
    const original = readExisting(target);
    if (original === output) return report(name, "ok", target);
    if (original !== null) {
      if (!isManagedPlugin(original)) throw new Error("已有同名插件，已保留 " + target);
      backup(target);
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, output, "utf8");
    report(name, "updated", target);
  } catch (error) {
    report(name, "error", messageOf(error));
  }
}

// ---------------------------------------------------------------------------
// CLI shims

function installCliShims() {
  const binDir = path.join(HOME, ".local", "bin");
  const nodeExe = process.execPath;
  const meowJs = path.join(MEOW_DIR, "meow.mjs");
  const nodeSh = nodeExe.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}`);
  const meowSh = meowJs.replace(/\\/g, "/");
  const files = [
    [path.join(binDir, "meow.cmd"), `@echo off\r\n"${nodeExe}" "${meowJs}" %*\r\n`],
    [path.join(binDir, "meow"), `#!/bin/sh\nexec "${nodeSh}" "${meowSh}" "$@"\n`],
  ];
  let changed = false;
  try {
    fs.mkdirSync(binDir, { recursive: true });
    const pending = [];
    for (const [file, text] of files) {
      const current = readExisting(file);
      if (current !== null) {
        if (current.replace(/\r\n/g, "\n") === text.replace(/\r\n/g, "\n")) continue;
        if (!isManagedShim(current)) throw new Error("已有同名命令，已保留 " + file);
        backup(file);
      }
      pending.push([file, text]);
    }
    for (const [file, text] of pending) {
      fs.writeFileSync(file, text, "utf8");
      changed = true;
    }
  } catch (error) {
    return report("meow CLI", "error", `无法写入 ${binDir}: ${messageOf(error)}`);
  }
  if (!changed) return report("meow CLI", "ok", path.join(binDir, "meow.cmd"));
  report("meow CLI", "updated", path.join(binDir, "meow.cmd"));
}

function main() {
  ensureDirs();
  ensureConfig();
  if (results.some((r) => r.status === "error")) {
    process.exitCode = 1;
    return;
  }
  installClaude();
  installCodex();
  installGemini();
  installAntigravity();
  installCopilot();
  installCursor();
  installOpenCode();
  installCliShims();
  const errors = results.filter((r) => r.status === "error");
  logEntry({
    type: "install",
    bootstrap: options.bootstrap,
    agents: options.agents === null ? "all" : Array.from(options.agents),
    results,
  });
  console.log(`\n配置备份（如有修改）: ${BACKUP_ROOT}`);
  console.log("提示: 首次接入或 hooks 被修改后，Claude Code 可能在 /hooks 提示审查；Codex 首次需在交互界面输入 /hooks 信任新增 hook。其余 Agent 新开/重启会话后生效。");
  if (errors.length) {
    console.log(`安装完成，但有 ${errors.length} 项失败，请查看上方 ❌ 项。`);
    process.exitCode = 1;
  }
}

main();
