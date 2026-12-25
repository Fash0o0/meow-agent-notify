#!/usr/bin/env node
// Removes only the MeoW hook registrations, the OpenCode plugin and the CLI
// shims. All other hooks/settings are preserved, and modified files are backed
// up first. ~/.meow (config, logs, queue state, backups) is left untouched.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MEOW_DIR, ensureDirs, logEntry, managedCommand, readExisting, backupExisting, isManagedPlugin, isManagedShim } from "./core.mjs";

const HOME = os.homedir();
const STAMP = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 17) + "-" + process.pid;
const BACKUP_ROOT = path.join(MEOW_DIR, "backups", STAMP);

const results = [];
function report(name, status, detail = "") {
  results.push({ name, status, detail });
  const icon = status === "updated" ? "✅" : status === "ok" ? "✅" : status === "skip" ? "⏭️" : "❌";
  console.log(`${icon} ${name}: ${status}${detail ? " — " + detail : ""}`);
}

function backup(file) {
  backupExisting(file, BACKUP_ROOT);
}

function removeManagedHooks(name, agent, file) {
  const original = readExisting(file);
  if (original === null) return report(name, "skip", "文件不存在");
  const doc = original.trim() ? JSON.parse(original.replace(/^\uFEFF/, "")) : {};
  const hooks = agent === "antigravity" ? doc.meow : doc.hooks;
  let changed = false;
  for (const [event, list] of Object.entries(hooks ?? {})) {
    if (!Array.isArray(list)) continue;
    let removed = false;
    const remaining = list.filter((item) => {
      if (Array.isArray(item?.hooks)) {
        const kept = item.hooks.filter((entry) => !managedCommand(entry, agent));
        if (kept.length === item.hooks.length) return true;
        removed = true;
        item.hooks = kept;
        return kept.length > 0;
      }
      if (!managedCommand(item, agent)) return true;
      removed = true;
      return false;
    });
    if (!removed) continue;
    changed = true;
    if (remaining.length) hooks[event] = remaining;
    else delete hooks[event];
  }
  if (!changed) return report(name, "ok", "未发现 MeoW hook");
  if (agent === "antigravity" && Object.keys(hooks).every((key) => key === "enabled")) delete doc.meow;
  backup(file);
  fs.writeFileSync(file, JSON.stringify(doc, null, 2) + "\n", "utf8");
  report(name, "updated", "已移除 MeoW hook");
}

function removeOpenCodePlugin() {
  const name = "OpenCode plugin";
  const file = path.join(HOME, ".config", "opencode", "plugins", "meow-notify.js");
  const text = readExisting(file);
  if (text === null) return report(name, "skip", "插件不存在");
  if (!isManagedPlugin(text)) {
    return report(name, "ok", "不是 MeoW 插件，已跳过");
  }
  backup(file);
  fs.unlinkSync(file);
  report(name, "updated", "已移除插件（备份在 " + BACKUP_ROOT + "）");
}

function removeCliShims() {
  const name = "meow CLI";
  const binDir = path.join(HOME, ".local", "bin");
  let removed = 0;
  for (const fileName of ["meow.cmd", "meow"]) {
    const file = path.join(binDir, fileName);
    const text = readExisting(file);
    if (text === null || !isManagedShim(text)) continue;
    backup(file);
    fs.unlinkSync(file);
    removed++;
  }
  if (!removed) return report(name, "skip", "shim 不存在或不属于 MeoW");
  report(name, "updated", "已移除 CLI shim");
}

function main() {
  ensureDirs();
  removeManagedHooks("Claude Code", "claude", path.join(HOME, ".claude", "settings.json"));
  removeManagedHooks("Codex", "codex", path.join(HOME, ".codex", "hooks.json"));
  removeManagedHooks("Gemini CLI", "gemini", path.join(HOME, ".gemini", "settings.json"));
  removeManagedHooks("Antigravity CLI", "antigravity", path.join(HOME, ".gemini", "config", "hooks.json"));
  removeManagedHooks("Copilot CLI", "copilot", path.join(HOME, ".copilot", "settings.json"));
  removeManagedHooks("Cursor", "cursor", path.join(HOME, ".cursor", "hooks.json"));
  removeOpenCodePlugin();
  removeCliShims();
  logEntry({ type: "uninstall", results });
  console.log(`\n配置备份（如有修改）: ${BACKUP_ROOT}`);
  console.log(`MeoW 数据和配置仍保留在 ${MEOW_DIR}，如不再需要可手动移除该目录。`);
}

main();
