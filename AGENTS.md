# AGENTS.md

dsh-leader-agent —— dsh（DeepSeek Harness）的**仓外插件 bundle**：leader/worker 编排、项目树、交付看板。宿主是独立仓库，本仓只消费它的公开插件契约。本文件只列每个任务都适用的规则；细节按[按任务查阅](#按任务查阅)进归属文档。

**核心铁律：**

- 注释、文档、日志用中文，保留专业术语；Agent Note **文件名用英文**（`YYYY-MM-DD-<english-title>.md`），正文中文
- **宿主 API 按 `engines.dsh` 下限挑**（现在是 `>=0.2.1-rc.2`），不按本机最新版。只在更新版本才有的方法会在下限版本上抛 `TypeError`，而这类调用多半落在 `agent/created` 上——等于每个会话创建都失败。不确定某 API 何时引入就查宿主仓库的 tag
- **不改宿主仓库、不 import 宿主内部包、不 peer 依赖 dsh 包**：宿主产物与版本会漂移，带内部依赖的 bundle 会周期性失效（理由见 `src/host/message.js` 头注释）
- **worker 是本 bundle 用 `ctx.agents.create` 建的常驻根会话**，不走宿主 subagent 机制；宿主的 `list_agents` / `send_message` / `interrupt_agent` / `wait_agent` 对它们无效（`interrupt_agent` 还会返回假成功回执）
- **禁止直接修改主 checkout**：改动落在 `.worktrees/<任务名>`，主 checkout 保持干净
- **改 `src/client/` 必须重建再验证**：`lib/client.js` 不入库，宿主下发的是构建产物
- 不引 React / jsdom 等宿主平台依赖：client 侧用 `React.createElement`（无 JSX），hooks 与 React 实例都来自宿主的模块表
- 严禁真实调用付费 LLM API；真机验证用 mock/keyless provider

## 按任务查阅

| 任务 | 先读 |
|---|---|
| 理解整体架构、查模块归属 | [docs/architecture.md](docs/architecture.md)（分层、运行时模型、数据流、持久化布局、宿主契约落点） |
| 改用户可见操作、写/改使用手册 | [docs/usage.md](docs/usage.md)；限制变化同步 [docs/limitations.md](docs/limitations.md) |
| 查某处限制与代价 | [docs/limitations.md](docs/limitations.md)（完整限制清单） |
| 改 host 侧、加工具、动 `agent/created` | [docs/capability-gaps.md](docs/capability-gaps.md)（宿主能力边界，每条都有实测依据） |
| 加改 client 半边、看板与项目面板 | [2026-10-23-client-side-findings-and-build-constraints.md](.agents/notes/implemented/architecture/2026-10-23-client-side-findings-and-build-constraints.md) |
| 写/改客户端样式、挑颜色与圆角 | [docs/design-system.md](docs/design-system.md)（宿主令牌分层、色板与语义别名、排版阶梯、圆角与曲线、elevation、焦点与滚动条、组件规则） |
| 起开发实例、多 worktree 并行、构建与测试机制 | [docs/development.md](docs/development.md) |
| worker 生命周期、派工与结算 | [2026-10-29-worker-as-root-session.md](.agents/notes/implemented/architecture/2026-10-29-worker-as-root-session.md)、[2026-10-23-dispatch-and-wakeup.md](.agents/notes/implemented/architecture/2026-10-23-dispatch-and-wakeup.md)、[2026-11-02-spawn-then-message-and-card-context.md](.agents/notes/implemented/feature/2026-11-02-spawn-then-message-and-card-context.md) |
| 卡片、槽位与项目绑定 | [2026-10-23-card-storage-and-numbering-scope.md](.agents/notes/implemented/architecture/2026-10-23-card-storage-and-numbering-scope.md)、[2026-10-27-project-bound-board.md](.agents/notes/implemented/feature/2026-10-27-project-bound-board.md)、[2026-11-02-spawn-then-message-and-card-context.md](.agents/notes/implemented/feature/2026-11-02-spawn-then-message-and-card-context.md) |
| 项目级提示词（`LEADER.md` / `SLOTS.md`；旧名 `COORDINATOR.md` 只是兼容入口） | [2026-10-29-coordinator-manual-injection.md](.agents/notes/implemented/feature/2026-10-29-coordinator-manual-injection.md)、`src/host/leader-context.js`、`src/host/slots/` |
| 写浏览器 e2e 场景的断言与排查方法 | [e2e-scenarios](.agents/skills/e2e-scenarios/SKILL.md)（断言纪律、失败诊断、双向验证、搭场景；按任务加载） |
| 跑 `npm run e2e`、查车道命令与夹具、截图取证 | [docs/e2e-testing.md](docs/e2e-testing.md)（车道命令、文件职责、场景模板、mock 标记约定、截图落点、人工取证） |
| 决定测试层、写用例、交验证证据 | [testing playbook](.agents/skills/leader-mode/playbooks/testing.md)；本仓机制见 [development 的测试与构建](docs/development.md#测试与构建) |
| 审查 PR、以 bot 身份发评论 | [用 bot 身份发评论](#用-bot-身份发评论)、`scripts/github-app-token.mjs` |
| 增长资产、宣传片沉淀、OSS 媒体 | [growing/AGENTS.md](growing/AGENTS.md)（案例/源文件入库；视频/音频/standalone 与全尺寸封面走 OSS） |
| 改界面文案、加语言、查 locale 门禁 | [development 的 Locale 文案](docs/development.md#locale-文案) |
| 发版、发布包内容与 CI | [docs/release.md](docs/release.md)（发版手册；维护者专用，不进包）、[development 的发布与打包一节](docs/development.md#发布与打包)、[2026-11-03-npm-oidc-publishing.md](.agents/notes/implemented/process/2026-11-03-npm-oidc-publishing.md) |
| 协议层文案（`.agents/skills/`） | 现有 `.agents/skills/leader-mode/` 的行文与结构，保持同一口吻 |

## 目录与职责

```
index.js            包入口：导出 name / inject / apply（实现都在 src/host）
src/host/           宿主侧：工具、派工器、存储、项目服务、worker 会话生命周期
src/client/         浏览器侧：项目树、看板、会话行（React.createElement，无 JSX）
src/shared/         两端共用的纯函数与消息来源约定
.agents/skills/     协议层 skill（leader-mode 派工协议、init-leader-agent 初始化方法、e2e-scenarios 场景写法、宣传片流水线）
growing/            增长资产：案例、文案、源文件与 media.json（媒体在 OSS）
tests/              node:test 单测（纯函数与假件，不引 jsdom）
tests/e2e/          浏览器 e2e：实例夹具、mock provider、场景（`npm run e2e` 单独跑）
build/              esbuild 客户端构建：client.mjs 入口 + client-bundle.mjs（配置与原子写）
scripts/            开发实例、worktree 工具、门禁（Agent Note 格式、文档工具名、文档预算、覆盖率、发布包内容）
docs/               长期文档（架构地图、已知限制、宿主能力边界、开发与构建、e2e 车道与人工取证、发版手册）
.agents/notes/      决策记忆：按 {lifecycle}/{class}/ 归位（口径见目录内 README.md）
LEADER.md           本仓作为项目时，leader 会话自动注入的手册
COORDINATOR.md      旧名兼容入口，正文只指向 LEADER.md（外部工具用）
SLOTS.md            本仓作为项目时，执行者角色槽位（dev / review / video / video-review）
```

## 常用命令

```bash
npm run check                     # oxlint + Agent Note 格式 + 文档工具名 + 文档预算 + 语法检查 + 覆盖率门禁（含全部单测）
npm run lint                      # oxlint（--deny-warnings；index.js src tests scripts build .agents/skills）
npm run test                      # 只跑单测
npm run test:coverage             # 只跑单测 + per-file 行覆盖门禁
npm run e2e                       # 构建客户端产物 + 浏览器 e2e（真实宿主 + 本地 mock，无密钥）
npm run e2e:install               # 首次跑 e2e 前下载 chromium
npm run build:client              # 重建客户端产物 lib/client.js（加 `-- --watch` 常驻，改 src/client/ 自动替换运行中的插件）
npm run dev                       # 起一个挂当前工作树插件版本的 dsh 实例
npm start                         # 起日常实例（~/.dsh 的数据与 profile，先校验 dsh、profile 与产物）
npm run desktop                   # dev：用当前目录的代码起桌面版，隔离派生根（-- --remove 清理）
npm run desktop:prod              # prod：同一份代码 + 日常数据（影子根，线上 profile 不动；-- --remove 清理）
npm run worktree:spawn <任务名>    # 建 .worktrees/<任务名> + feature/<任务名>
npm run worktree:prune            # 清已合并的 worktree（默认只打印，--apply 才删）
npm run verify:pack               # 打一次真实的包，校验内容清单并装机加载一遍（需先 build:client）
npm run release:check             # 发版门禁：check + build:client + verify:pack，也是 prepublishOnly
```

## 测试

- **lint 用 oxlint**：`npm run lint` 已接进 `npm run check` 最前面，`--deny-warnings` 把 warning 也判成失败；未使用的 import 与死代码由 lint 拦住，拼写错误仍靠人工。
- **覆盖率按 per-file 行覆盖判**：`src` 下没登记门槛的文件要求 100%，存量欠账登记在 `scripts/coverage-manifest.json`。Node 只统计被加载过的文件，单测 import 不到的必须登记在 `unmeasured` 并写明理由，否则新增文件照样变红（机制见 [docs/development.md](docs/development.md#测试与构建)）。
- 判据在宿主 UI 里的行为跑 `npm run e2e`（真实 `dsh` + 本地 mock + chromium，不进 `npm run check`），e2e 只测行为与逻辑，不测样式（已修 bug 的最小几何守卫除外；样式走人工取证）；要截图取证时用同一套夹具——车道命令、场景模板与截图落点见 [docs/e2e-testing.md](docs/e2e-testing.md)，断言纪律与失败诊断见 [e2e-scenarios](.agents/skills/e2e-scenarios/SKILL.md)。能进 `tests/*.test.js` 的纯函数不要塞进 e2e。
- **假件照宿主的真实 API 面构造**：夹具多给一个宿主方法，就会掩盖「下限版本没有它」这类缺口——`tests/tool-gate.test.js` 的 `makeAgent` 是范例，它只给 rc.2 就有的 `restrict` / `get` / `schemas`。
- **修 bug 做双向验证**：精确撤销修复 → 对应用例变红 → 还原 → 全绿。没变红先怀疑用例（断言是否落在真实可观测量上），别先怀疑实现。
- 重大修复固化永久回归用例，并在同 PR 的 Agent Note 写明原因。
- 工具名只有一处来源：`src/host/index.js` 的 `createBundleTools`（门禁比对用的是它的 `documentedToolNames`）。`SLOTS.md`、`LEADER.md`、`.agents/skills/**/*.md` 与 `docs/release.md`（维护者手册，见 `MAINTAINER_DOCS`）里反引号写的工具名由 `scripts/verify-doc-tool-names.mjs` 比对，删工具时漏改文档 `npm run check` 会红。

## 代码风格

- 纯 JS（ESM），不做 TypeScript 编译；导出函数写 JSDoc 的参数与返回。
- 注释只在 WHY 不明显时写；不解释代码做了什么，不复述控制流。
- Fail Loud：配置错误与未知异常大声报错，不静默吞错；必须吞的地方在单行注释里写明原因。
- `try` 只包可能抛出的那一句。
- 未使用的代码直接删。不保留兼容垫片与旧格式迁移；**例外**是已落盘的运行时用户数据可以做读取退回（如 `name ?? label`），以及已经发出去的包要守住 `engines.dsh` 声明的宿主版本范围。
- client 侧的 CSS 写在 JS 模板字符串里时**不能出现反引号**——会截断模板。
- 用户可见文案走 `locale/*.json`，不硬编码在组件里。

## 宿主契约要点

- `tools.restrict({ deny })` 对**未注册的全局工具名直接抛错**，deny 之前先探存在性。
- 工具面按会话角色裁剪，在 `agent/created` 上应用——那个事件在**建会话内部**就发出来了，所以按身份分配工具面的会话必须让身份先于会话存在（第 37 条）。
- 建会话的实现接受调用方传入的 `sessionId`（`sessionController.create({ sessionId })` 与 `agents.create({ sessionId })`），预生成 id 是唯一不需要事后纠正的手段。
- 仓外插件不能新增 session event 类型（capability-gaps 第 8 条），卡片与项目状态只能走独立存储域 + session projection。
- client 产物不能用 `node:` 内置模块（第 23 条）。
- 客户端依赖解析走宿主冻结模块表（`PLATFORM_MODULES`）：基线模块由构建期 `build/client-bundle.mjs` 的 `BASELINE_EXTERNALS` 留在产物外、运行时同一实例，基线里的宿主包（如 `ui-primitives`）可直接复用；基线外的宿主 UI 包不保证可用。`dsh.client.external` 只用于宿主规则允许的其他插件行（需要 supplier），基线模块不要写进去（重复声明判违规）。Markdown 渲染复用基线的 `MarkdownText`，理由与例外见[已知限制的客户端与宿主耦合](docs/limitations.md#客户端与宿主耦合)。
- `ctx.sessions.list()` 只返回 live session，从会话推导的列表会随重启漂移（第 21 条）。
- profile 名要落在 `PROFILE_TEMPLATES`（`web` / `acp` / `headless` / `sdk` / `sdk-minimal`）里：自定义名会被 `dsh plugin` 按只含 `@deepseek-ai/dsh-base` 的默认模板建出来，缺 web-app bundle，插件客户端半边不加载。文档与脚本一律用 `web`。
- **agent-team（experimental）并存时 worker 会被当成隐式 Lead**：团队工具注册在 Agent scope，`restrict({ deny })` 只认全局名、挡不住，本 bundle 只做告警与运行时上下文禁令（`src/host/team-guard.js`）。机制与取舍见 [architecture 的 agent-team 并存时](docs/architecture.md#agent-team-并存时)。

## 提交与 PR

- 非平凡改动同 PR 携带 `.agents/notes/{lifecycle}/{class}/` 笔记：只记永久决策与边界，不写流水账；正文按 `# Agent Note` / `Status:` / `## Problem` 骨架，每个 lifecycle 都要 `## Alternatives considered`，`## Testing` 可选；双轴、类目、头部/Status 与骨架见[目录内 README](.agents/notes/README.md)，动笔清单见[目录内 AGENTS.md](.agents/notes/AGENTS.md)。结构由 `npm run check` 的 `verify-agent-note-format.mjs` 机械校验（路径双轴、文件名、真实日期、legacy marker、Status、首节/必需节、禁提案期节名、备选节、唯一 H1、节名不重复、笔记间链接可达），判定/遍历在 `agent-note-format.mjs` / `agent-note-audit.mjs`。
- 先 `npm run check` 再 `git add`。
- PR 附证据：单测数与新增用例、双向验证结果、真机读数；截图等临时证据不入库。
- 行为变更同步 README 与相关 `docs/`。
- 交付做到 PR 为止；合并与 approve 需用户明确指令。
- **合并方式**：本仓只允许 merge commit——GitHub 仓库设置只开 `Allow merge commits`（squash/rebase 已关闭），PR 合并一律用 `Create a merge commit`，不要用 squash/rebase 合并；取舍见[笔记](.agents/notes/implemented/process/2026-11-06-merge-commit-only.md)。
- **收尾才清 worktree**：`worktree:prune` 只在 PR 合并后跑，且先确认工作区干净。未合并的分支即使 PR 关掉也不删——那是没进 `main` 的代码。

## 用 bot 身份发评论

审查意见走单独注册的 GitHub App，评论显示为 `<app-slug>[bot]`，与作者账号（`fengshenx`）分离。merge、push 用本人凭证，bot 不做；approve 需用户明确指令。

**依赖本机私有凭据**：`scripts/github-app-token.mjs` 读 `~/.dsh-leader-agent/`；换机器/别人 clone/接 CI 要自备 App 与 installation，缺凭据时按 Fail Loud 报缺文件并退出 1，不降级成作者身份。

- 凭据不入库：`~/.dsh-leader-agent/github-app.env`（`GITHUB_APP_ID` / `GITHUB_APP_INSTALLATION_ID`）与 `github-app.pem`（`chmod 600`）。installation 覆盖 `fengshenx` 名下全部仓库，同机其它仓库共用，各自读自己的副本。
- 换 token：`node scripts/github-app-token.mjs`（RS256 JWT → installation token，1 小时有效，不落盘）。逻辑在 `github-app-credentials.mjs` 与 `github-app-jwt.mjs`；入口别加「是否直接执行」守卫——`import.meta.url` 解析软链而 `pathToFileURL(argv[1])` 不解析，路径过软链时守卫判错、脚本退 0 且 stdout 空，`$(…)` 不短路，`gh` 回落到本人凭证，正是要防的身份降级。
- **取 token 与调用写在同一行**：`TOKEN=$(node scripts/github-app-token.mjs) && GH_TOKEN="$TOKEN" gh pr comment <n> --body-file /tmp/review.md`。分两次调用 `$TOKEN` 已丢失，`gh` 回落本人凭证，评论照样发出但身份静默变成作者；`&&` 短路是第二道防线。
- 正文含中文/换行/代码块先写临时文件再 `--body-file`，用完删掉。
- **别用 `gh api user` 验身份**：installation token 访问该端点一律 403（`Resource not accessible by integration`），是预期形态不是故障——身份由 App slug 决定（`GET /app` 的 `slug` 就是评论作者句柄），签出的 token 发评必然显示 `[bot]`。要确认可用性查 `gh api /installation/repositories` 里有没有目标仓库。
- App 权限只有 `issues` / `pull_requests` / `metadata`：能评论，不能 merge/push；**不要**把 token `export` 成全局 `GH_TOKEN`，否则后续 `gh` 全是 bot 身份。

## 编辑本文件与文档分层

**一个事实只有一个归属，别处只放链接。** 改代码时只改事实已经变化的那一层；架构文档只在组成、接缝或数据流变化时改。

| 层 | 管什么 | 不写什么 |
|---|---|---|
| `AGENTS.md` | 每个任务都适用的铁律 + 按任务查阅入口 | 背景、实例、按场景的流程、已链接文档的复述 |
| `docs/architecture.md` | 有序地图：分层、运行时模型、数据流、持久化布局、宿主契约落点 | 逐文件职责、决策理由、实现状态标注 |
| `docs/design-system.md` | 宿主视觉令牌与呈现约定快照（不是契约） | 决策理由、像素承诺 |
| `docs/limitations.md` | 限制是什么、代价是什么 | 实现细节（链到代码或笔记） |
| `docs/development.md` | 开发环境、实例、构建契约、测试机制 | 架构接缝与运行时语义 |
| `docs/capability-gaps.md` | 宿主做不到什么，每条带实测依据 | 本仓自己的取舍 |
| `docs/usage.md` | 使用者视角的操作手册 | 实现与取舍 |
| `.agents/notes/` | 永久决策与边界（why、放弃了什么、怎么验证） | 迁移计划、验收清单、状态播报 |

**用户文档口径**：`docs/usage.md`、`docs/limitations.md` 的读者是人，不是模型。

- 模型侧只读 `LEADER.md` / `SLOTS.md` / `.agents/skills/`；不要把这两份注入提示词、复制进 skill，或当行为约束。
- usage 跟**用户可见操作**走：只写怎么做、看到什么、何时被拒；实现与版本耦合进 architecture / capability-gaps。
- limitations 跟**边界**走：1–2 句写清做不到什么与代价，推演链回 notes。
- README 只留概览与最短路径；长文只活在 `docs/`，`docs/` 不进 npm 包，不在此展开。

- 文档体量由 `scripts/doc-budgets.json` 管，`npm run check` 里的 [`scripts/verify-doc-budgets.mjs`](scripts/verify-doc-budgets.mjs) 超限变红；判定细节与 5–12% 边界见 [`scripts/doc-budget.mjs`](scripts/doc-budget.mjs)。`docs/`、根目录与 `growing/**` 的 Markdown 必须全部登记，漏登记同样变红。红了按顺序处理：**搬到对的层 → 压缩 → 抬天花板**；抬天花板要在 PR 里写明为什么，并按同一比例重算余量。**余量 = 天花板 / 当前值 − 1**（CJK 逐字 1，其余按空白分词；代码块/表格计入）。专项下限见清单；每个任务都要改的 `AGENTS.md` 与高频追加的 `capability-gaps.md` 至少 10%。
- 每条规则自包含，或一行断言加链接指向归属文档；背景与理由链到归属，不就地展开。
- 别处已有的规则不复制：在归属处改，此处只放链接（宿主限制归 `docs/capability-gaps.md`，构建约束归 `docs/development.md` 与对应 Agent Note）。
- 清晰度不损时优先压缩。
