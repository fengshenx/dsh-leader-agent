# Agent Note: init-leader-agent 的工作目录与文字工作记录约定

Status: implemented

## Problem

旧版 init-leader-agent 只写 `AGENTS.md`、`LEADER.md` 与 `SLOTS.md`，没有定义每个任务的工作目录与全过程记录。任务 worktree 与分支放在哪里、开发审核合并清理各留下什么、清理后记录是否保留，都依赖口头约定。实际派工时，worker 的读写边界和 reviewer 的只读要求没有写入技能；清理时也可能把唯一的过程记录随 worktree 一起删掉。本仓的 `.worktrees/` 与 `worktree:spawn` 属于本仓开发工具，不能直接当作被初始化项目的通用约定。

## Decision

- init-leader-agent 仍是纯 skill。初始化在目标项目根只创建缺失的 `worklogs/` 与 `worktrees/`，保留已有内容，重复执行不改动任何文件；不自动执行 `git init`，不改 `.gitignore`，不为不存在的任务预建 worktree 或分支。任务开始后使用 `worktrees/<任务标识>/` 与 `worklogs/<任务标识>.md`，项目已有命名约定时以项目为准并在 `LEADER.md` 与 `SLOTS.md` 写明。
- 新增 `references/worklog.md` 作为纯文字记录模板，由 leader 独占维护，每阶段完成即更新，保留历次审核轮次与返工复审。记录必须能还原任务与验收、分支基线、worktree 绝对路径、改动摘要、验证命令与读数、审核结论与阻断项、合并授权与合并提交、清理授权与实际结果、未决项。不保存截图、二进制、压缩包、构建产物、依赖、源码副本、worktree 副本或大段原始日志。
- 角色目录边界写入技能正文、`references/conventions.md`、`references/LEADER.md` 与 `references/SLOTS.md`。leader 在项目根编排并在派工简报中给出绝对 worktree 路径、绝对 worklog 路径、分支与基线。dev 开工前核对当前目录、`git rev-parse --show-toplevel` 与 `git branch --show-current`，只在自己的 worktree 内读写、构建与提交。review 只读核验，不修代码、不提交，写盘验证放在 leader 指定的隔离目录。worker 与 reviewer 都不写 worklog，只在回报中交齐可入账的事实。
- 清理仍以授权为前提。只有开发、审核、合并、清理四步全部完成且必要授权齐备，leader 才移除 worktree 并删除对应分支；合并获批不等于清理获批。未完成、未合并或被阻塞的任务保留 worktree 与分支并记录状态，磁盘压力、卡片标 done 或新任务开始都不能作为提前删除的理由。清理后 worklog 继续保留，并补记授权、实际结果与残留。
- 同步更新 `README.md`、`README_EN.md`、`docs/architecture.md`、`docs/getting-started.md` 与 `docs/usage.md`，说明初始化建立的目录、默认路径、记录归属与清理条件。文档预算按新增事实重算：`README.md` 3098→3159、`README_EN.md` 1960→1999、`docs/architecture.md` 6567→6608、`docs/usage.md` 2634→2644、`docs/getting-started.md` 2192→2728，仍保留约 5% 的常规余量。

## Alternatives considered

- 只把约定写在 `LEADER.md` 或依赖口头提醒：leader 会看到，但 dev 与 review 槽位加载的是 `SLOTS.md`，边界无法随角色生效。因此把最低规则同时写进约定、LEADER 与 SLOTS。
- 在运行时加入自动创建、清理 worktree 的代码：能减少手工步骤，但超出纯 skill 的范围，还会把合并与清理授权、活动会话判断和跨平台 git 行为耦合进宿主；未经授权删除未合并工作区风险更高。
- 让 worker 或 reviewer 直接写 worklog：能分摊记录工作，但 worker 会写到自己 worktree 之外，reviewer 的只读核验也会落盘，并发时还容易互相覆盖。因此由 leader 单一维护，worker 与 reviewer 只回报事实。
- 只建目录而不给模板，或保存 JSONL、压缩归档等机器格式：前者字段靠自由发挥，难以核对全过程；后者保真度更高，但占用更多磁盘且不便直接阅读，也不符合只保存文字记录的要求。采用可直接阅读的 Markdown 摘要模板。
- 自动把 `worktrees/` 加入 `.gitignore` 或初始化时为每个任务预建 worktree：前者会改动用户未要求的仓库配置，后者会留下空目录、无用分支并假定任务清单。初始化只补缺失目录；未被忽略的 worktree 由 leader 提醒维护者处理。

## Consequences

- 这是纯 skill 约定，没有运行时硬门禁：模型若跳过初始化或清理步骤，测试只能约束文档中的义务，不能阻止真实 git 操作。实际执行仍由 leader 核对。
- `worklogs/` 与 `worktrees/` 是否入库由项目决定。默认不修改 `.gitignore`，未忽略的 worktree 可能出现在主 checkout 的状态里；`worklogs/` 也不自动提交。
- worklog 是供审计的摘要而非原始日志或文件备份。需要细节时以提交、测试输出与 worktree 为准，清理后只能从摘要还原过程，不能还原源码或构建产物。
- 五篇文档的预算上限提高，文档体量略有增长；预算脚本重新计算后 22 篇仍全部通过，其余文档不变。非 git 项目只得到两个目录，worktree 与分支操作不适用。

收益：初始化后的项目有一致的任务工作区、可长期保留的纯文字审计记录，以及开发、审核、合并、清理之间可核对的授权与目录边界。

## Testing

`node --test tests/skills.test.js`：15 个测试全部通过，其中 6 条新增回归测试覆盖只补缺失目录且保留已有内容、非 git 与 `.gitignore` 处理、worklog 模板全过程字段与纯文字限制、leader 独占记录与简报绝对路径、四步完成且授权后才清理、dev/review 目录边界及模板相对链接。`npm run lint` 通过（300 个文件，0 warning、0 error）；`node scripts/verify-doc-budgets.mjs` 通过（22 篇文档）；`node scripts/verify-agent-note-format.mjs` 通过（170 篇笔记）。`npm test` 在 worktree 内补齐既有 `node_modules` junction 后得到 1819 tests / 1811 pass / 3 fail / 5 skipped，3 条失败均为 Windows 上既有基线：`tests/desktop-shadow.test.js:86`（438 !== 384）与 `tests/doc-budget.test.js:308`、`:457`（路径分隔符）；本次改动未引入失败。
