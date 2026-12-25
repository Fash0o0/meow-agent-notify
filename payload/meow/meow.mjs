#!/usr/bin/env node
// MeoW notification helper CLI.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  loadConfig,
  readState,
  enqueueNormalized,
  drainMain,
  isDrainerAlive,
  ensureDirs,
  logPath,
  CONFIG_PATH,
  STATE_PATH,
  MEOW_DIR,
  LOG_DIR,
} from "./core.mjs";

const args = process.argv.slice(2);
const command = args[0] || "";

function printHelp() {
  const text = `MeoW 通知桥

用法:
  meow "消息内容" [--title "标题"] [--category "分类"] [--wait]
      手动推送一条消息（也可: echo "内容" | meow - --title "标题"）
  meow test [--wait]
      发送一条测试推送并等待 MeoW API 返回结果
  meow status
      查看配置、队列、最近发送记录
  meow doctor
      检查昵称、各 Agent hook、OpenCode 插件、队列积压/近期错误；未配置的 Agent 不代表失败
  meow drain
      在前台处理当前队列（通常无需手动执行）
  meow install
      重新安装/修复全部受支持 Agent 的 hooks、OpenCode 插件与 CLI shim（创建缺失配置）
  meow uninstall
      移除 MeoW hook、OpenCode 插件与 CLI shim（保留 ~/.meow 配置和日志）
  meow help
      显示帮助

配置: ${CONFIG_PATH}
状态: ${STATE_PATH}
日志: ${LOG_DIR}
提示: 修改配置后无需重启，下一次 hook 立即生效。`;
  console.log(text);
}

function readRecentLogs(limit = 12) {
  const files = [];
  try {
    const names = fs.readdirSync(LOG_DIR).filter((n) => /^meow-\d{4}-\d{2}-\d{2}\.log$/.test(n)).sort();
    for (const name of names.slice(-2)) files.push(path.join(LOG_DIR, name));
  } catch {}
  const lines = [];
  for (const file of files) {
    try {
      for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          lines.push(JSON.parse(line));
        } catch {}
      }
    } catch {}
  }
  return lines.slice(-limit);
}

function logTime(iso) {
  try {
    return new Date(iso).toLocaleTimeString("zh-CN", { hour12: false });
  } catch {
    return "";
  }
}

function findResultForItem(itemId, sinceMs) {
  try {
    const file = logPath(new Date(sinceMs || Date.now()));
    const raw = fs.readFileSync(file, "utf8");
    const lines = raw.trim().split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const entry = JSON.parse(lines[i]);
        if (entry.type === "send" && entry.itemId === itemId) return entry;
      } catch {}
    }
  } catch {}
  return null;
}

function waitForItem(itemId, timeoutMs = 20000) {
  const start = Date.now();
  return new Promise((resolve) => {
    const tick = () => {
      const result = findResultForItem(itemId, start);
      if (result) return resolve(result);
      if (Date.now() - start >= timeoutMs) return resolve(null);
      setTimeout(tick, 300);
    };
    tick();
  });
}

function printSendResult(result) {
  if (!result) {
    console.log("等待超时：消息可能仍在队列中，请稍后运行 `meow status`。");
    return false;
  }
  if (result.ok) {
    console.log(`发送成功：${result.title}（HTTP/业务状态 ${result.status ?? 200}${result.msg ? "，" + result.msg : ""}）`);
    return true;
  }
  const uncertain = result.action === "failed-uncertain";
  console.log(
    `发送失败：${result.title}（状态 ${result.status ?? "?"}${result.msg ? "，" + result.msg : ""}）` +
      (uncertain ? " 结果不确定，未自动重试。" : ""),
  );
  return false;
}

async function cmdSend(args, { isTest = false } = {}) {
  const config = loadConfig();
  if (!String(config.nickname || "").trim()) {
    console.log(`未配置 MeoW 昵称。请编辑 ${CONFIG_PATH} 的 nickname 字段后重试。`);
    process.exitCode = 1;
    return;
  }
  let text = "";
  let title = "";
  let category = "";
  let wait = false;
  if (isTest) {
    wait = true;
    for (let i = 1; i < args.length; i++) {
      if (args[i] === "--wait") wait = true;
      if (args[i] === "--no-wait") wait = false;
    }
    const now = new Date();
    const stamp = now.toLocaleString("zh-CN", { hour12: false });
    title = "✅ MeoW 测试";
    text = `📡 MeoW 推送链路测试成功\n时间：${stamp}\n来源：meow CLI`;
  } else {
    const words = [];
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === "--title" || a === "-t") {
        title = args[++i] || "";
      } else if (a === "--category" || a === "-c") {
        category = args[++i] || "";
      } else if (a === "--wait" || a === "-w") {
        wait = true;
      } else {
        words.push(a);
      }
    }
    text = words.join(" ").trim();
    if ((!text || text === "-") && !process.stdin.isTTY) {
      try {
        text = fs.readFileSync(0, "utf8").trim();
      } catch {}
    }
  }

  if (!text) {
    console.log('消息内容不能为空。用法: meow "消息内容" --title "标题"');
    process.exitCode = 1;
    return;
  }

  const startedAt = Date.now();
  const result = enqueueNormalized({
    kind: "manual",
    agent: "manual",
    event: "manual",
    title: title || "MeoW",
    msg: text,
    category: category || undefined,
  });

  if (!result.ok) {
    console.log(`未能加入队列：${result.reason || "未知原因"}`);
    process.exitCode = 1;
    return;
  }
  if (!wait) {
    console.log(`已加入推送队列：${result.title || title || "MeoW"}（${result.itemId}，队列 ${result.queueLen} 条）`);
    return;
  }
  const sent = await waitForItem(result.itemId, 20000);
  if (!printSendResult(sent)) process.exitCode = 1;
}

function cmdStatus() {
  const config = loadConfig();
  const state = readState();
  const pending = state.queue.length;
  const draining = isDrainerAlive();
  const label = (agent) => {
    const map = {
      claude: "Claude Code",
      codex: "Codex",
      opencode: "OpenCode",
      gemini: "Gemini CLI",
      antigravity: "Antigravity",
      copilot: "Copilot",
      cursor: "Cursor",
    };
    return map[agent] || agent;
  };
  const eventMarks = Object.entries(config.events)
    .map(([key, on]) => `${key}${on ? "✓" : "✗"}`)
    .join(" ");
  const agentMarks = Object.entries(config.agents)
    .map(([key, on]) => `${label(key)}${on ? "✓" : "✗"}`)
    .join("  ");

  console.log("MeoW 通知状态");
  console.log(`  昵称: ${config.nickname || "(未配置)"}`);
  console.log(`  分类: ${config.category || "(无)"}`);
  console.log(`  事件: ${eventMarks}`);
  console.log(`  Agents: ${agentMarks}`);
  console.log(`  队列: ${pending} 条待发送 | 发送进程: ${draining ? "运行中" : "空闲"}`);
  if (config.quietHours) console.log(`  安静时段: ${config.quietHours.start}–${config.quietHours.end}`);
  console.log(`  配置: ${CONFIG_PATH}`);

  if (pending > 0) {
    console.log("  待发送:");
    const sorted = [...state.queue].sort((a, b) => (b.priority - a.priority) || (a.createdAt - b.createdAt)).slice(0, 8);
    for (const item of sorted) {
      const retry = item.nextAttemptAt > Date.now() ? `，重试于 ${new Date(item.nextAttemptAt).toLocaleTimeString("zh-CN", { hour12: false })}` : "";
      console.log(`    - [${item.kind}] ${item.push?.title || ""}（尝试 ${item.attempts || 0} 次${retry}）`);
    }
    if (pending > sorted.length) console.log(`    ... 另有 ${pending - sorted.length} 条`);
  }

  const recent = readRecentLogs(120).filter((e) => e.type === "send").slice(-8);
  console.log("  最近发送:");
  if (recent.length === 0) console.log("    (暂无)");
  for (const entry of recent) {
    const mark = entry.ok ? "✅" : entry.action === "retry" ? "🔁" : "❌";
    console.log(`    ${logTime(entry.t)} ${mark} ${entry.title || entry.agent} → ${entry.ok ? "成功" : `失败(${entry.status ?? "?"})`}${entry.msg && !entry.ok ? " " + entry.msg : ""}`);
  }
}

function containsMeowHook(file) {
  try {
    return fs.readFileSync(file, "utf8").includes(".meow") && fs.readFileSync(file, "utf8").includes("hook.mjs");
  } catch {
    return false;
  }
}

function cmdDoctor() {
  const config = loadConfig();
  const home = os.homedir();
  const checks = [];
  const add = (status, label, detail = "") => checks.push({ status, label, detail });
  const addHook = (file, label) => {
    if (containsMeowHook(file)) add("ok", label);
    else add("skip", label, "未配置（未检测到对应 Agent，或尚未运行安装器）");
  };
  add(String(config.nickname || "").trim() ? "ok" : "fail", "nickname 已配置");
  const catLen = Array.from(String(config.category || "")).length;
  add(catLen <= 10 ? "ok" : "fail", "category 不超过 10 个字", config.category || "");
  addHook(path.join(home, ".claude", "settings.json"), "Claude Code hook");
  addHook(path.join(home, ".codex", "hooks.json"), "Codex hook（首次需在 /hooks 里信任）");
  addHook(path.join(home, ".gemini", "settings.json"), "Gemini CLI hook");
  addHook(path.join(home, ".gemini", "config", "hooks.json"), "Antigravity CLI hook");
  addHook(path.join(home, ".copilot", "settings.json"), "Copilot CLI hook");
  addHook(path.join(home, ".cursor", "hooks.json"), "Cursor hook");
  const openCodePlugin = path.join(home, ".config", "opencode", "plugins", "meow-notify.js");
  if (fs.existsSync(openCodePlugin)) add("ok", "OpenCode plugin");
  else add("skip", "OpenCode plugin", "未配置");

  console.log("MeoW doctor");
  const icons = { ok: "✅", skip: "⏭️", fail: "❌" };
  for (const c of checks) console.log(`  ${icons[c.status] || "❌"} ${c.label}${c.detail ? ` (${c.detail})` : ""}`);

  const state = readState();
  console.log(`  队列: ${state.queue.length} 条 | drainer: ${isDrainerAlive() ? "运行中" : "空闲"}`);
  const logs = readRecentLogs(300).filter((e) => e.t && Date.now() - Date.parse(e.t) < 24 * 3600 * 1000);
  const errors = logs.filter((e) => e.type === "error" || (e.type === "send" && e.ok === false));
  if (errors.length) {
    console.log(`  近 24 小时错误/失败: ${errors.length} 条，最近 3 条:`);
    for (const e of errors.slice(-3)) {
      console.log(`    ${logTime(e.t)} ${e.type === "send" ? `${e.title} → ${e.status} ${e.msg || ""}` : `${e.where || ""} ${e.message || ""}`}`);
    }
  }
}

async function cmdDrain() {
  const result = await drainMain();
  if (result && result.alreadyRunning) console.log("已有 drainer 在运行。");
  else console.log("队列处理完毕。");
}

async function main() {
  ensureDirs();
  if (!command || command === "help" || command === "--help" || command === "-h") {
    printHelp();
    return;
  }
  if (command === "test") {
    await cmdSend(args, { isTest: true });
    return;
  }
  if (command === "status") {
    cmdStatus();
    return;
  }
  if (command === "doctor") {
    cmdDoctor();
    return;
  }
  if (command === "drain") {
    await cmdDrain();
    return;
  }
  if (command === "install") {
    await import("./install.mjs");
    return;
  }
  if (command === "uninstall") {
    await import("./uninstall.mjs");
    return;
  }
  if (command === "send" || command === "msg") {
    await cmdSend(args.slice(1));
    return;
  }
  await cmdSend(args);
}

main().catch((error) => {
  console.error("meow 执行出错:", (error && error.message) || error);
  process.exitCode = 1;
});
