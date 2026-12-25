#!/usr/bin/env node
// Inspect first. No writes until the user has chosen a mode and confirmed it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import {
  MEOW_DIR, backupPath, backupExisting, readExisting, managedCommand,
  isManagedPlugin, isManagedShim, isDrainerAlive,
} from "./core.mjs";

const HOME = os.homedir();
const BACKUPS = path.join(MEOW_DIR, "backups");
const BACKUP_ROOT = path.join(BACKUPS, Date.now() + "-" + process.pid);

// Never follow a symlink or junction in a target or its parent directories.
function inspect(file) {
  const rel = path.relative(HOME, file);
  if (!rel || rel.startsWith(".." + path.sep) || rel === ".." || path.isAbsolute(rel)) {
    throw new Error("路径超出用户目录 " + file);
  }
  let item = HOME;
  let info;
  for (const part of rel.split(path.sep)) {
    item = path.join(item, part);
    info = fs.lstatSync(item, { throwIfNoEntry: false });
    if (!info) return null;
    if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile()) ||
        path.relative(item, fs.realpathSync.native(item)) !== "" ||
        (info.isFile() && info.nlink > 1)) {
      throw new Error("拒绝处理链接或特殊路径 " + item);
    }
  }
  return info;
}

function readTarget(file) {
  return inspect(file) ? readExisting(file) : null;
}

function cleanHooks(agent, original) {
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
  if (!changed) return original;
  if (agent === "antigravity" && Object.keys(hooks).every((key) => key === "enabled")) delete doc.meow;
  return JSON.stringify(doc, null, 2) + "\n";
}

function planChanges() {
  const changes = [];
  for (const [agent, relative] of [
    ["claude", ".claude/settings.json"],
    ["codex", ".codex/hooks.json"],
    ["gemini", ".gemini/settings.json"],
    ["antigravity", ".gemini/config/hooks.json"],
    ["copilot", ".copilot/settings.json"],
    ["cursor", ".cursor/hooks.json"],
  ]) {
    const file = path.join(HOME, relative);
    const original = readTarget(file);
    if (original === null) continue;
    let next;
    try {
      next = cleanHooks(agent, original);
    } catch {
      throw new Error("无法解析配置，已停止卸载 " + file);
    }
    if (original !== next) changes.push({ file, original, next });
  }
  for (const [relative, owned] of [
    [".config/opencode/plugins/meow-notify.js", isManagedPlugin],
    [".local/bin/meow.cmd", isManagedShim],
    [".local/bin/meow", isManagedShim],
  ]) {
    const file = path.join(HOME, relative);
    const original = readTarget(file);
    if (original !== null && owned(original)) changes.push({ file, original, next: null });
  }
  return changes;
}

function checkIdle() {
  const lock = inspect(path.join(MEOW_DIR, "state.lock"));
  inspect(path.join(MEOW_DIR, "drain.lock"));
  if ((lock && Date.now() - lock.mtimeMs < 30000) || isDrainerAlive()) {
    throw new Error("MeoW 正在处理通知，请关闭 Agent 并稍后重试。");
  }
}

function fingerprint(info) {
  const id = [info.dev, info.ino, info.birthtimeMs];
  if (info.isFile()) id.push(info.size, info.mtimeMs);
  return id.join(":");
}

// Post-order inventory allows removal of empty directories without recursive deletion.
function inventory() {
  checkIdle();
  const entries = new Map();
  function visit(file) {
    const info = inspect(file);
    if (!info) throw new Error("文件清单已改变 " + file);
    if (info.isDirectory()) {
      for (const child of fs.readdirSync(file).sort()) visit(path.join(file, child));
    }
    entries.set(file, fingerprint(info));
  }
  visit(MEOW_DIR);
  return entries;
}

function checkInventory(expected) {
  const current = inventory();
  if (current.size !== expected.size ||
      [...current].some(([file, id]) => expected.get(file) !== id)) {
    throw new Error("清单已改变，停止清理。请重新运行卸载器并核对路径。");
  }
  return current;
}

function applyChanges(changes, expected) {
  if (!inspect(MEOW_DIR)?.isDirectory() || JSON.stringify(planChanges()) !== JSON.stringify(changes) || inspect(BACKUP_ROOT)) {
    throw new Error("待处理的配置或备份目录已变化，请重新检查。");
  }
  if (expected) checkInventory(expected);
  // Complete and verify all backups before touching any Agent file.
  for (const { file, original } of changes) {
    const copy = backupExisting(file, BACKUP_ROOT);
    if (readTarget(copy) !== original) throw new Error("备份校验失败 " + file);
    if (expected) {
      for (const added of [BACKUPS, BACKUP_ROOT, copy]) {
        if (!expected.has(added)) expected.set(added, fingerprint(inspect(added)));
      }
    }
  }
  if (expected) checkInventory(expected);
  for (const { file, original, next } of changes) {
    if (readTarget(file) !== original) throw new Error("文件已改变 " + file);
    if (next === null) fs.unlinkSync(file);
    else fs.writeFileSync(file, next, "utf8");
  }
  if (!expected) return;
  const verified = checkInventory(expected);
  for (const [file, id] of verified) {
    const info = inspect(file);
    if (!info || fingerprint(info) !== id) throw new Error("文件已改变 " + file);
    if (info.isDirectory()) fs.rmdirSync(file);
    else fs.unlinkSync(file);
  }
}

async function uninstall(ask) {
  if (!inspect(MEOW_DIR)?.isDirectory() ||
      !readTarget(path.join(MEOW_DIR, "meow.mjs"))?.includes("MeoW") ||
      !readTarget(path.join(MEOW_DIR, "core.mjs"))?.includes("MEOW_DIR")) {
    throw new Error("未识别到 MeoW 安装，请检查 " + MEOW_DIR);
  }
  const changes = planChanges();
  console.log("两种方式都会移除以下 MeoW 集成，其他工具的配置会保留。");
  for (const { file, next } of changes) console.log(next === null ? "删除文件" : "更新配置", file);
  if (changes.length) console.log("修改前将备份至", BACKUP_ROOT);
  console.log("[1] 普通卸载，保留昵称、配置、队列、日志、备份和运行文件");
  console.log("[2] 彻底卸载，额外清除整个目录", MEOW_DIR);
  console.log("[0] 取消");
  const mode = (await ask("请选择 1 / 2 / 0（回车取消）：")).trim();
  if (mode !== "1" && mode !== "2") return false;
  let expected;
  if (mode === "2") {
    const workingDir = path.relative(MEOW_DIR, process.cwd());
    if (!workingDir || (!path.isAbsolute(workingDir) && workingDir !== ".." && !workingDir.startsWith(".." + path.sep))) {
      throw new Error("请在 MeoW 数据目录外重新运行卸载器。");
    }
    expected = inventory();
    console.log("\n以下文件和目录将永久删除，包括历史备份和本次卸载产生的备份：");
    for (const file of expected.keys()) console.log(file);
    if (changes.length) {
      if (!expected.has(BACKUPS)) console.log(BACKUPS);
      console.log(BACKUP_ROOT);
      for (const { file } of changes) console.log(backupPath(file, BACKUP_ROOT));
    }
    console.log("无法撤销。需要保留数据时请取消并选择普通卸载。");
    if ((await ask("再次确认，请输入大写 DELETE 继续，其他输入取消：")).trim() !== "DELETE") return false;
  }
  applyChanges(changes, expected);
  console.log(expected ? "彻底卸载完成。重新安装时需提供昵称。" : "普通卸载完成。数据仍保留在 " + MEOW_DIR);
  return true;
}

async function main() {
  if (!process.stdin.isTTY) throw new Error("请在交互式终端运行卸载器。");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    if (!await uninstall((prompt) => rl.question(prompt))) {
      console.log("已取消，未修改任何文件。");
      if (process.argv.includes("--from-installer")) process.exitCode = 2;
    }
  } finally {
    rl.close();
  }
}

await main().catch((error) => {
  console.error("卸载未完成：", error.message);
  process.exitCode = 1;
});
