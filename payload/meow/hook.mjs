#!/usr/bin/env node
// Normalizes hook payloads from every supported agent into MeoW notifications.
// Reads JSON from stdin, never writes anything to stdout except an empty "{}"
// for agents that require a JSON result (Antigravity CLI / Cursor). It never
// injects context into the model and always exits 0.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  enqueueNormalized,
  recordSessionStart,
  recordLastResponse,
  takeLastResponse,
  logEntry,
  ensureDirs,
  LOG_DIR,
  toSingleLine,
  redactSecrets,
} from "./core.mjs";

const EMPTY_JSON_AGENTS = new Set(["antigravity", "cursor"]);

function firstStr(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

function obj(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

function summarizeToolInput(input, max = 220) {
  if (typeof input === "string") return toSingleLine(input, max);
  const o = obj(input);
  if (!o) return "";
  const preferred = [
    "command",
    "cmd",
    "CommandLine",
    "file_path",
    "filePath",
    "path",
    "notebook_path",
    "pattern",
    "query",
    "url",
    "description",
    "prompt",
    "message",
  ];
  for (const key of preferred) {
    const value = o[key];
    if (typeof value === "string" && value.trim()) {
      const line = toSingleLine(value, max);
      if (["command", "cmd", "CommandLine"].includes(key)) return `$ ${line}`;
      return line;
    }
  }
  try {
    return toSingleLine(JSON.stringify(o), 160);
  } catch {
    return "";
  }
}

function toolDetail(tool, input, max = 240) {
  const name = toSingleLine(firstStr(tool), 40);
  const arg = summarizeToolInput(input);
  return toSingleLine(redactSecrets([name, arg].filter(Boolean).join(": ")), max);
}

function normalizeClaude(p, argEvent) {
  const event = firstStr(p.hook_event_name, argEvent);
  const sessionId = firstStr(p.session_id, p.sessionId);
  const cwd = firstStr(p.cwd);
  switch (event) {
    case "UserPromptSubmit":
      return { kind: "start", event, sessionId };
    case "Stop":
      if (p.stop_hook_active === true) return { kind: "ignore", event };
      return { kind: "done", event, sessionId, cwd, summary: firstStr(p.last_assistant_message) };
    case "StopFailure":
      return {
        kind: "error",
        event,
        sessionId,
        cwd,
        errorType: firstStr(p.error),
        detail: firstStr(p.last_assistant_message, p.error_details, p.error) || "API 请求失败",
      };
    case "PermissionRequest":
      return {
        kind: "attention",
        subtype: "permission",
        event,
        sessionId,
        cwd,
        tool: firstStr(p.tool_name),
        detail: toolDetail(p.tool_name, p.tool_input) || "请求使用工具",
      };
    case "Notification": {
      const type = firstStr(p.notification_type, p.notificationType);
      if (type === "permission_prompt") return { kind: "ignore", event };
      const subtype = type === "idle_prompt" ? "idle" : type.startsWith("elicitation") || type === "agent_needs_input" ? "input" : "generic";
      return {
        kind: "attention",
        subtype,
        event,
        sessionId,
        cwd,
        tool: firstStr(p.title),
        detail: firstStr(p.message, p.title) || type || "需要你处理",
      };
    }
    default:
      return null;
  }
}

function normalizeCodex(p, argEvent) {
  const event = firstStr(p.hook_event_name, argEvent);
  const sessionId = firstStr(p.session_id, p.sessionId);
  const cwd = firstStr(p.cwd);
  switch (event) {
    case "UserPromptSubmit":
      return { kind: "start", event, sessionId };
    case "Stop":
      if (p.stop_hook_active === true) return { kind: "ignore", event };
      return { kind: "done", event, sessionId, cwd, summary: firstStr(p.last_assistant_message) };
    case "PermissionRequest":
      return {
        kind: "attention",
        subtype: "permission",
        event,
        sessionId,
        cwd,
        tool: firstStr(p.tool_name),
        detail: toolDetail(p.tool_name, p.tool_input) || "请求使用工具",
      };
    case "PostModelRequest": {
      const status = firstStr(p.status).toLowerCase();
      if (status !== "failed") return { kind: "ignore", event };
      return {
        kind: "error",
        event,
        sessionId,
        cwd,
        errorType: firstStr(p.error_type, p.errorType) || "model_request_failed",
        detail: firstStr(p.error, p.message) || "模型请求失败",
      };
    }
    default:
      return null;
  }
}

function normalizeGemini(p, argEvent) {
  const event = firstStr(p.hook_event_name, argEvent);
  const sessionId = firstStr(p.session_id, p.sessionId);
  const cwd = firstStr(p.cwd);
  switch (event) {
    case "BeforeAgent":
      return { kind: "start", event, sessionId };
    case "AfterAgent":
      if (p.stop_hook_active === true) return { kind: "ignore", event };
      return { kind: "done", event, sessionId, cwd, summary: firstStr(p.prompt_response) };
    case "Notification": {
      const type = firstStr(p.notification_type, p.notificationType);
      const details = obj(p.details);
      let extra = "";
      if (details) {
        const kind = firstStr(details.type).toLowerCase();
        const label = firstStr(
          details.tool_name,
          details.tool,
          details.toolName,
          details.toolDisplayName,
          details.title,
        );
        let target = "";
        if (kind === "exec") target = firstStr(details.command, details.rootCommand);
        else if (kind === "edit") target = firstStr(details.filePath, details.fileName, details.path);
        else if (kind === "mcp") target = firstStr(details.toolDisplayName, details.toolName, details.serverName);
        else if (kind === "info") {
          target = firstStr(details.prompt);
          if (!target && Array.isArray(details.urls)) {
            target = toSingleLine(
              details.urls.filter((u) => typeof u === "string").slice(0, 3).join(", "),
              220,
            );
          }
        } else {
          target = firstStr(
            details.command,
            details.rootCommand,
            details.filePath,
            details.fileName,
            details.path,
            details.url,
            details.prompt,
          );
        }
        if (label && target) extra = kind === "mcp" ? `${label} (${target})` : `${label}: ${target}`;
        else extra = label || target;
        extra = toSingleLine(extra, 240);
      } else {
        extra = toSingleLine(p.details, 240);
      }
      const subtype = /permission/i.test(type) ? "permission" : "generic";
      const detail = toSingleLine([firstStr(p.message, p.title), extra].filter(Boolean).join(" · "), 320);
      return {
        kind: "attention",
        subtype,
        event,
        sessionId,
        cwd,
        tool: type,
        detail: detail || type || "需要你处理",
      };
    }
    default:
      return null;
  }
}

function normalizeAntigravity(p, argEvent) {
  const event = firstStr(p.hookEventName, p.hook_event_name, argEvent);
  const sessionId = firstStr(p.conversationId, p.conversation_id, p.session_id);
  const workspace = Array.isArray(p.workspacePaths) && typeof p.workspacePaths[0] === "string" ? p.workspacePaths[0] : "";
  const cwd = firstStr(p.cwd, workspace);
  if (event !== "Stop") return { kind: "ignore", event };
  const reason = firstStr(p.terminationReason, p.termination_reason);
  const error = firstStr(p.error);
  if (reason === "USER_CANCELED") return { kind: "ignore", event };
  if (reason === "ERROR" || error) {
    return {
      kind: "error",
      event,
      sessionId,
      cwd,
      errorType: reason || "ERROR",
      detail: error || "执行出错",
    };
  }
  let summary = "";
  if (reason && reason !== "NO_TOOL_CALL") summary = `结束原因：${reason}`;
  return { kind: "done", event, sessionId, cwd, summary };
}

function normalizeCopilot(p, argEvent) {
  const event = firstStr(argEvent, p.hook_event_name, p.hookEventName);
  const sessionId = firstStr(p.sessionId, p.session_id);
  const cwd = firstStr(p.cwd);
  const lower = event.toLowerCase();
  switch (lower) {
    case "userpromptsubmitted":
      return { kind: "start", event, sessionId };
    case "agentstop":
      if (p.stop_hook_active === true || p.stopHookActive === true) return { kind: "ignore", event };
      return {
        kind: "done",
        event,
        sessionId,
        cwd,
        summary: firstStr(p.lastAssistantMessage, p.last_assistant_message, p.response),
      };
    case "erroroccurred": {
      const err = p.error;
      const message = typeof err === "string" ? err : firstStr(obj(err)?.message, p.message);
      const type = firstStr(p.errorContext, p.error_context, obj(err)?.name);
      return {
        kind: "error",
        event,
        sessionId,
        cwd,
        errorType: type,
        detail: message || "执行过程中发生错误",
      };
    }
    case "notification": {
      const type = firstStr(p.notification_type, p.notificationType);
      if (["shell_completed", "shell_detached_completed", "agent_completed", "agent_idle"].includes(type)) {
        return { kind: "ignore", event };
      }
      const subtype = type === "permission_prompt" ? "permission" : type === "elicitation_dialog" ? "input" : "generic";
      return {
        kind: "attention",
        subtype,
        event,
        sessionId,
        cwd,
        tool: firstStr(p.title),
        detail: firstStr(p.message, p.title) || type || "需要你处理",
      };
    }
    default:
      return null;
  }
}

function normalizeCursor(p, argEvent) {
  const event = firstStr(argEvent, p.hook_event_name, p.hookEventName);
  const lower = event.toLowerCase();
  const sessionId = firstStr(p.conversation_id, p.conversationId, p.sessionId, p.session_id);
  const cwd = firstStr(p.cwd, Array.isArray(p.workspace_roots) ? p.workspace_roots[0] : "");
  if (lower === "afteragentresponse") {
    return { kind: "capture", event, sessionId, text: typeof p.text === "string" ? p.text : "" };
  }
  if (lower !== "stop") return { kind: "ignore", event };
  const status = firstStr(p.status).toLowerCase();
  if (status === "aborted" || status === "cancelled" || status === "canceled") return { kind: "ignore", event };
  if (status === "error") {
    return {
      kind: "error",
      event,
      sessionId,
      cwd,
      errorType: firstStr(p.error_type, p.errorType) || "error",
      detail: firstStr(p.error_message, p.errorMessage, p.error, p.message) || "任务执行出错",
    };
  }
  return {
    kind: "done",
    event,
    sessionId,
    cwd,
    summary: firstStr(p.last_assistant_message, p.lastAssistantMessage, p.summary, p.text),
  };
}

function normalizeOpenCode(p, argEvent) {
  const event = firstStr(p.event, argEvent).toLowerCase();
  const base = {
    event,
    sessionId: firstStr(p.sessionId, p.sessionID, p.session_id),
    cwd: firstStr(p.cwd),
    sessionTitle: firstStr(p.sessionTitle, p.title),
  };
  if (event === "done") {
    return {
      ...base,
      kind: "done",
      summary: firstStr(p.summary),
      durationMs: typeof p.durationMs === "number" && Number.isFinite(p.durationMs) ? p.durationMs : undefined,
    };
  }
  if (event === "error") {
    return {
      ...base,
      kind: "error",
      errorType: firstStr(p.errorType),
      detail: firstStr(p.error, p.detail, p.message) || "执行过程中发生错误",
    };
  }
  if (event === "attention") {
    return {
      ...base,
      kind: "attention",
      subtype: firstStr(p.subtype) || "generic",
      tool: firstStr(p.tool),
      detail: firstStr(p.detail, p.message) || "需要你处理",
    };
  }
  return null;
}

export function normalize(agent, argEvent, payload) {
  const p = obj(payload) || {};
  switch (agent) {
    case "claude":
      return normalizeClaude(p, argEvent);
    case "codex":
      return normalizeCodex(p, argEvent);
    case "gemini":
      return normalizeGemini(p, argEvent);
    case "antigravity":
      return normalizeAntigravity(p, argEvent);
    case "copilot":
      return normalizeCopilot(p, argEvent);
    case "cursor":
      return normalizeCursor(p, argEvent);
    case "opencode":
      return normalizeOpenCode(p, argEvent);
    default:
      return null;
  }
}

async function main() {
  const agent = firstStr(process.argv[2]).toLowerCase();
  const argEvent = firstStr(process.argv[3]);
  const emitEmptyJson = EMPTY_JSON_AGENTS.has(agent);
  let raw = "";
  try {
    raw = fs.readFileSync(0, "utf8");
  } catch {
    raw = "";
  }
  let payload = {};
  if (raw.trim()) {
    try {
      payload = JSON.parse(raw);
    } catch {
      payload = {};
    }
  }

  let ev = null;
  try {
    ev = normalize(agent, argEvent, payload);
  } catch (error) {
    logEntry({ type: "error", where: "normalize", agent, message: String((error && error.message) || error) });
  }

  if (process.env.MEOW_DEBUG_HOOK === "1") {
    try {
      ensureDirs();
      fs.appendFileSync(
        path.join(LOG_DIR, "debug.log"),
        JSON.stringify({ t: new Date().toISOString(), agent, argEvent, ev, payload }) + "\n",
      );
    } catch {}
  }

  if (agent === "cursor" && ev && ev.kind !== "capture" && firstStr(ev.event).toLowerCase() === "stop") {
    try {
      const stored = takeLastResponse(agent, ev.sessionId);
      if (ev.kind === "done" && !ev.summary && stored) ev.summary = stored;
    } catch {}
  }

  if (ev && ev.kind === "capture") {
    try {
      if (agent === "cursor" && ev.sessionId) recordLastResponse(agent, ev.sessionId, ev.text || "");
    } catch (error) {
      logEntry({ type: "error", where: "capture", agent, message: String((error && error.message) || error) });
    }
  } else if (ev && ev.kind === "start") {
    try {
      recordSessionStart(agent, ev.sessionId);
    } catch {}
  } else if (ev && ev.kind && ev.kind !== "ignore") {
    try {
      enqueueNormalized({ ...ev, agent });
    } catch (error) {
      logEntry({ type: "error", where: "hook-main", agent, message: String((error && error.message) || error) });
    }
  }

  if (emitEmptyJson) {
    try {
      process.stdout.write("{}\n");
    } catch {}
  }
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isDirectRun) {
  main()
    .catch(() => {})
    .finally(() => {
      process.exit(0);
    });
}
