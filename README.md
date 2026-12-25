# MeoW Agent Notify

[下载 Windows 绿色包](https://github.com/Fash0o0/meow-agent-notify/releases/latest) · [查看支持的事件](#支持的事件) · [卸载](#卸载) · [安全与隐私](#安全与隐私)

在 Windows 上使用 Claude Code、Codex CLI、OpenCode、Gemini CLI、Antigravity CLI、Copilot CLI 或 Cursor 时，把等待确认、任务完成和出错提醒推送到手机。

## MeoW 是什么

MeoW 是一项第三方消息推送服务。你在 MeoW 接收端设置昵称后，程序可以通过它的 HTTP 接口向这个昵称发送通知。本项目负责读取本机 Agent 的事件，整理消息并交给 MeoW 发送。

例如，离开电脑时，手机可以提醒你 Codex 正在等待命令执行许可。收到提醒后，回到对应的 Agent 查看命令并决定是否授权。通知本身不能批准操作。

首次安装请填写**自己的 MeoW 接收昵称**。这个昵称用于指定通知的接收方，和 GitHub 用户名无关。安装后可运行 `meow test --wait` 发送一条真实消息，确认手机能收到通知。

> **安装前请确认** 你需要先在 MeoW 接收端设置自己的昵称。启用后，项目名、会话标题、回复摘要、工具参数和错误信息可能发往第三方服务 `api.chuckfang.com`。程序会尝试隐藏常见密钥，但无法保证清除全部敏感内容。处理保密项目时请先评估是否允许外发。

- **异步推送**　hook 把通知写入本机队列，后台进程限流发送，队列处理完即退出。默认全天推送。
- **不向模型添加消息**　通常不写入标准输出，Antigravity CLI 和 Cursor 返回空 JSON 对象。
- **当前用户安装**　无需管理员权限。安装器会写入用户目录、配置 Agent hooks，并按需更新用户 PATH。

## 环境要求

- Windows 10/11
- PowerShell 5.1+（Windows 自带）
- Node.js **20+**（已加入 `PATH`；未安装或版本过低时安装器只提示并退出，不会自动安装）
- 使用自动通知需要至少一个受支持的 Agent。绿色安装器按命令或配置目录检测 Agent，OpenCode 插件会单独生成。

## 快速安装

1. 在 [Releases](https://github.com/Fash0o0/meow-agent-notify/releases/latest) 下载附件 `meow-agent-notify-v1.0.1.zip` 和同名 .sha256 文件。请选择绿色包，GitHub 自动生成的 Source code 是源码。
2. 在下载目录打开 PowerShell，运行下方校验命令。结果为 True 时，完整解压 ZIP，保留 `payload` 目录。
3. 双击 `install.cmd`，输入自己的 MeoW 昵称。重新安装会沿用已保存的昵称。安装结束后检查窗口中的诊断结果。
4. 重启使用的 Agent。Codex CLI 用户在交互界面输入 `/hooks`，审查并信任新增的 MeoW 命令。其他客户端见[安装后的手动步骤](#安装后的手动步骤)。
5. 新开终端运行 `meow doctor` 检查本地配置。如需确认接收端可用，运行 `meow test --wait` 发送一条真实通知。

### 校验下载

~~~powershell
$zip = 'meow-agent-notify-v1.0.1.zip'
(Get-FileHash $zip -Algorithm SHA256).Hash -eq ((Get-Content "$zip.sha256" -Raw) -split '\s+')[0]
~~~

若结果为 False，请停止安装并重新下载两个文件。

### 使用命令行安装

在解压后的目录中运行以下命令。直接使用源码时，先进入 `scripts` 目录。

~~~powershell
.\install.cmd
# 无交互安装时，请先把占位符替换成自己的接收昵称
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -Nickname "<你的MeoW昵称>" -NoPrompt
~~~

### 安装参数

| 参数 | 说明 |
| --- | --- |
| `-Nickname <name>` | 写入 MeoW 昵称；已有 `config.json` 且昵称非空时会保留现有昵称 |
| `-NoPrompt` | 禁用交互输入；未提供昵称且无已保存昵称时退出 |
| `-NoPath` | 不修改用户 PATH（测试/高级场景） |

## 安装器做了什么

1. 在当前 `PATH` 中查找 `node`，执行 `node -p "process.versions.node"` 检测版本（要求 20+）。
2. 复制运行脚本到 `%USERPROFILE%\.meow\`：
   - `core.mjs`、`hook.mjs`、`meow.mjs`、`install.mjs`、`uninstall.mjs`
   - `config.default.json`、`README.md`
   - `opencode-plugin.template.js`
3. 首次安装时生成 `%USERPROFILE%\.meow\config.json` 并写入昵称；已有配置、状态、日志和备份不覆盖。
4. 生成 OpenCode 插件 `%USERPROFILE%\.config\opencode\plugins\meow-notify.js`，其中写入本机实际的 Node 路径和 `hook.mjs` 路径。
5. 检测已安装的 Agent；只对检测到的 Agent 创建缺失配置、补充 hooks 并更新已识别的 MeoW 命令路径，保留已有设置和其他 hooks；修改前备份到 `%USERPROFILE%\.meow\backups\`。
6. 生成 `%USERPROFILE%\.local\bin\meow.cmd` 和 `meow` shim。
7. 把 `%USERPROFILE%\.local\bin` 追加到**当前用户 PATH**（不修改系统 PATH，不需要管理员权限），并通知环境变更；已打开的终端仍需重开。
8. 运行 `meow doctor` 并输出安装摘要。

相同环境下重复安装不会重复添加 hook 或 PATH。安装器遇到无法读取或备份的配置时，会停止修改该文件并报错。若有其他程序占用同名命令或插件，将保留该文件。部分步骤可能已经完成，排除错误后可重新运行安装器。压缩包可在安装后删除或移动，运行中的 hooks 不依赖压缩包位置。

## 支持的事件

下表列出适配器处理的事件。不同客户端版本的支持情况可能有差异。安装检查只能确认本地配置，建议再用实际任务验证通知。

| Agent | 事件 | 推送内容 |
| --- | --- | --- |
| Claude Code | `UserPromptSubmit`、`Stop`、`StopFailure`、`PermissionRequest`、`Notification` | 开始计时；完成摘要；API/执行错误；工具权限；等待输入/空闲 |
| Codex CLI | `UserPromptSubmit`、`Stop`、`PermissionRequest`、`PostModelRequest` | 开始计时；完成摘要；权限；模型请求失败（`status=failed`，异步） |
| Gemini CLI | `BeforeAgent`、`AfterAgent`、`Notification` | 开始计时；完成摘要；工具权限详情 |
| Antigravity CLI | `Stop` | 正常完成 / 出错；用户取消忽略 |
| Copilot CLI | `userPromptSubmitted`、`agentStop`、`notification`、`errorOccurred` | 开始计时；完成摘要；权限/输入；错误 |
| Cursor | `afterAgentResponse`、`stop` | 捕获最后回复；完成摘要；`status=error` 错误；中止忽略 |
| OpenCode | 插件订阅 `session.execution.started`、`session.text.ended`、`session.execution.succeeded`、`session.execution.failed`、`permission.asked`、`form.created` | 计时；完成摘要；错误；权限确认；表单输入；过滤子会话 |
| 手动 | `meow "消息"` | 自定义标题/分类或 stdin 内容 |

## 安装后的手动步骤

- **Codex CLI**：首次在交互界面运行 `/hooks`，审查并信任新增 hooks。
- **Claude Code**：若 `/hooks` 提示配置被外部修改，请进入审查确认。
- **新装 Agent 或 Agent 升级后**：重新运行 `meow install`（当前会写入全部受支持 Agent 的缺失 hooks，并创建缺失配置）或重新运行绿色包安装器（仅针对检测到的 Agent）。
- **OpenCode**：重启服务/应用以加载插件。
- **终端 PATH**：新开终端后 `meow` 命令才可用；安装摘要中的 `PATH` 行会提示结果。

## 常用命令

```powershell
meow help
meow test --wait                 # 发送真实测试推送并等待 MeoW 返回
meow "部署完成" --title "构建"   # 手动推送
echo "内容" | meow - --title "标题"
meow status                      # 配置、队列、drainer、最近发送
meow doctor                      # 昵称、各 Agent hooks、OpenCode 插件、近期错误
meow drain                       # 前台处理当前队列
meow install                     # 重写全部受支持 hooks、OpenCode 插件、CLI shim
meow uninstall                   # 打开菜单，选择普通卸载或彻底卸载
```

`meow doctor` 中 `⏭️` 表示该 Agent 未配置（通常是未安装），不等同于错误；`❌` 表示昵称/分类等配置问题。

## 配置 `~/.meow/config.json`

```json
{
  "nickname": "<你的MeoW昵称>",
  "category": "Agent",
  "events": { "done": true, "attention": true, "error": true },
  "agents": {
    "claude": true, "codex": true, "opencode": true, "gemini": true,
    "antigravity": true, "copilot": true, "cursor": true
  },
  "quietHours": null,
  "minTurnDurationSec": 0,
  "maxMessageChars": 520,
  "dedupeWindowSec": 20,
  "send": {
    "minIntervalMs": 3200,
    "perMinute": 15,
    "perHour": 60,
    "timeoutMs": 10000,
    "maxAttempts": 4
  }
}
```

- `nickname`：MeoW 昵称，对应 `POST https://api.chuckfang.com/{nickname}`。
- `category`：最多 10 个 Unicode 字符。
- `events` / `agents`：按事件类型或 Agent 开关。
- `quietHours`：如 `{ "start": "23:00", "end": "07:00", "allow": ["attention", "error"] }`；`null` 表示全天推送。
- `minTurnDurationSec`：`0` 表示不按任务时长过滤，仍受去重和队列合并规则影响。
- `maxMessageChars`：正文长度上限（实际范围 100–2500）；整条消息另有 3600 UTF-16 code units 上限，避免触发 MeoW 4096 限制。
- `dedupeWindowSec`：相同事件的去重窗口，默认 20 秒。
- `dryRun: true`：新增通知只记录处理结果，不入队发送，已有队列不受影响。
- 修改配置后立即生效，无需重启。

## 队列、限流与失败处理

- 队列持久化在 `~/.meow/state.json`，最大 100 条；优先级 `attention > error/manual > done`。
- 同一 Agent、同一会话待发送的 `done` 消息会合并。
- `state.lock` 保护并发状态写入；`drain.lock` 确保同一时间只有一个后台 drainer。
- 本地限流：发送完成间隔至少 3200ms、每 60 秒最多 15 条、每 3600 秒最多 60 条；超限等待，不抛异常。
- 成功仅当：HTTP 请求成功 + JSON `status === 200` + JSON `data === true`。
- HTTP 429：按 `Retry-After` 或指数退避重试，最多 `maxAttempts` 次。
- 超时、网络错误、5xx：结果不确定，**不自动重试**，记录为 `failed-uncertain` 并丢弃该条。如要求必须送达，请核实接收端后手动重发。
- 消息发送前会做 ANSI/控制字符清理、长度截断和常见密钥/Token/密码字段脱敏。

## 目录与文件

```text
~/.meow/
  core.mjs / hook.mjs / meow.mjs / install.mjs / uninstall.mjs
  config.json            # 用户配置（不入库）
  config.default.json
  opencode-plugin.template.js
  state.json / state.lock / drain.lock   # 运行时状态（不入库）
  logs/meow-YYYY-MM-DD.log
  backups/<时间戳>/...
  README.md
~/.config/opencode/plugins/meow-notify.js
~/.local/bin/meow.cmd
~/.local/bin/meow
```

## 卸载

请先关闭相关 Agent，等待正在发送的通知结束。双击 v1.0.1 绿色包中的 `uninstall.cmd`，或在交互式终端运行 `meow uninstall`。建议从安装数据目录以外的位置运行。

**从 v1.0.0 升级或卸载**　旧版的 `meow uninstall` 只执行普通卸载。可直接使用 v1.0.1 包内的 `uninstall.cmd` 打开新菜单，无需先升级。若要更新命令行菜单，运行新版 `install.cmd`，原昵称和设置会保留。

| 输入 | 操作 | 再次安装 |
| --- | --- | --- |
| `1` | 普通卸载，移除 MeoW 的 hooks、OpenCode 插件和命令入口，保留 `%USERPROFILE%\.meow` 内的运行文件、昵称、配置、队列、日志和备份 | 沿用原昵称 |
| `2` | 彻底卸载，除上述集成外，还会永久删除整个 `%USERPROFILE%\.meow` 目录，包括其中的所有文件和本次卸载产生的备份 | 需要重新提供昵称 |
| `0` 或直接回车 | 取消，保留原有文件和配置 | 无变化 |

选择 `2` 后，卸载器会列出要删除的完整路径。**核对清单后，输入大写 `DELETE` 并回车才会执行。此操作无法撤销。** 输入其他内容会取消整个卸载。想保留任何文件，请先取消并自行备份，或改用普通卸载。

- 两种模式都会在修改前备份受影响的文件，保留其他工具的 hooks。普通卸载后可在 `%USERPROFILE%\.meow\backups` 查看备份。
- 如果发现异常链接、备份失败或确认期间清单改变，卸载器会停止并提示。若文件被占用导致部分清理失败，请检查提示的路径。
- 绿色包卸载器在成功卸载且 `%USERPROFILE%\.local\bin` 为空时清理对应的用户 PATH 项。`uninstall.ps1 -NoPath` 或 `meow uninstall` 会保留 PATH。
- 卸载只清理本机通知桥，已送达的消息和 MeoW 接收端设置不受影响。

## 安全与隐私

- 通知内容会发送到第三方 MeoW API `https://api.chuckfang.com/{nickname}`；任务摘要、错误信息、工具命令可能包含敏感内容，请自行评估。
- 发送前会做规则化脱敏（常见 API key、GitHub token、Bearer、password/secret 等），但**不保证覆盖所有秘密格式**；不要把密钥直接放在会进入摘要/错误的内容里。
- 排查时设置 `MEOW_DEBUG_HOOK=1` 会把原始 hook payload 写入 `~/.meow/logs/debug.log`，其中可能含敏感输入；用完请删除该文件并移除环境变量。
- 请勿公开上传状态文件、日志、配置备份或未打码的状态截图。备份可能包含其他工具的完整配置。
- 仓库和 Release 不包含真实 `config.json`、`state.json`、日志、备份、Token 或本机 hook 配置。

## 故障排查

```powershell
meow doctor
meow status
Get-Content "$env:USERPROFILE\.meow\logs\meow-YYYY-MM-DD.log" -Tail 30
```

- 显示 `发送失败` / `failed-uncertain`：检查网络或代理后手动重试/重新推送。
- `hooks 未配置`：确认对应 Agent 已安装并运行过至少一次，然后重新运行安装器；Codex 还需要 `/hooks` 信任。
- `meow` 命令找不到：重开终端；若仍无效，检查用户 PATH 是否包含 `%USERPROFILE%\.local\bin`。
- 修改了 Node 路径：重新运行安装器更新 hooks 与插件中的 Node 路径。
- `install.cmd` 一运行就退出：在终端中直接运行 `install.ps1` 查看详细错误；或用 `-NoPrompt -Nickname <name>`。

## 开发与发布

仓库只包含源代码、安装器和模板，不包含运行数据：

```text
scripts/        install.cmd / install.ps1 / uninstall.cmd / uninstall.ps1
payload/meow/   运行脚本与默认配置
payload/plugins/meow-notify.js  OpenCode 插件模板
```

Release 压缩包由 `scripts/` 内的脚本、`payload/`、`LICENSE` 和 `README.md` 组成，包含 `install.cmd`、`install.ps1`、`uninstall.cmd`、`uninstall.ps1` 与 `payload/`。OpenCode 插件模板中的 `__MEOW_NODE_EXE_JSON__` / `__MEOW_HOOK_JS_JSON__` 在安装时由 `install.mjs` 替换为新电脑的真实路径。

### 验证与维护

项目仅使用 Node.js 内置模块。在源码根目录可用 PowerShell 做语法检查。

~~~powershell
Get-ChildItem payload/meow/*.mjs | ForEach-Object { node --check $_.FullName }
Get-Content -Raw -Encoding UTF8 payload/plugins/meow-notify.js | node --input-type=module --check
~~~

## License

[MIT](LICENSE)
