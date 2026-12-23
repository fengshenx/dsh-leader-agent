# Agent Note: init-leader-agent 的工作目录与文字工作记录约定

Status: implemented

## Problem

旧版 init-leader-agent 只写 `AGENTS.md`、`LEADER.md` 与 `SLOTS.md`，没有定义每个任务的工作目录与全过程记录。任务 worktree 与分支放在哪里、开发审核合并清理各留下什么、清理后记录是否保留，都依赖口头约定。实际派工时，worker 的读写边界和 reviewer 的只读要求没有写入技能；清理时也可能把唯一的过程记录随 worktree 一起删掉。本仓的 `.worktrees/` 与 `worktree:spawn` 属于本仓开发工具，不能直接当作被初始化项目的通用约定。

## Decision

> **默认流程表述已被 [默认流程改为一张卡一个 worker](2026-12-23-single-worker-flow.md) 部分取代**：默认由同一 worker 自查并自行修复，「审核轮次」「开发、审核、合并」现读作自查轮次与「开发、自查、合并」；独立审核改为用户明确要求时的可选路径。worktree、worklog、目录边界与合并/清理两次授权的结论仍然成立。

- init-leader-agent 仍是纯 skill。初始化在目标项目根只创建缺失的 `worklogs/` 与 `worktrees/`，两个目录中已有内容保留；重复执行只补缺失项，不清空、移动或删除已有文件。初始化也会按需写入或更新三份约定文档。不自动执行 `git init`，不改 `.gitignore`，不为不存在的任务预建 worktree 或分支。任务开始后使用 `worktrees/<任务标识>/` 与 `worklogs/<任务标识>.md`，项目已有命名约定时以项目为准并在 `LEADER.md` 与 `SLOTS.md` 写明。
- 开工先建 worktree 与任务分支，读取实际基线（分支与 commit），再创建 worklog；worklog 的基线字段必须是从已建 worktree 实际读取的值，不能照抄派工前的计划值。
- 合并与清理是两次独立授权。开发、审核、合并均完成并取得合并授权后，另行取得清理授权（合并获批不等于清理获批），再由 leader 移除 worktree、删除任务分支，最后把清理申请与审批来源、实际移除与删除结果（成功或失败）、残留和后续动作写入 worklog，清理至此完成。未取得清理授权或清理未完成时保留 worktree 与分支并记录原因；不得因磁盘压力、卡标 done 或开始新任务提前删除。清理后 worklog 继续保留。流程上先按约定完成清理并写入 worklog，再标任务完成；这只是工作流规则，不是运行时强制。
- 新增 `references/worklog.md` 作为纯文字记录模板，由 leader 独占维护，每阶段完成即更新，保留历次审核轮次与返工复审。合并与清理分别记录申请、审批（批准或拒绝，来源/时间或记录标识）、被拒与失败重试、结果（成功或失败）、残留与后续动作；合并还记提交与验证，清理还记 worktree 移除结果、分支删除结果与 worklog 保留。只记文字摘要，不贴大段原始日志，不保存截图、二进制、压缩包、构建产物、依赖、源码副本或 worktree 副本。
- 角色边界写入技能正文、`references/conventions.md`、`references/LEADER.md` 与 `references/SLOTS.md`。leader 在项目根编排并在派工简报中给出绝对 worktree 路径、绝对 worklog 路径、分支与基线。dev 开工先确认当前目录、`git rev-parse --show-toplevel` 与 `git branch --show-current`，任一不符立即停报；任务源码改动、生成物与提交只落在自己的 worktree，可只读项目根已有文档或记录作参考，不得改动项目根主 checkout、他人的 worktree 或分支，也不得写 `worklogs/`。工具自动维护的临时目录与用户级缓存不属于任务产物，不作为越界改动。review 只读核验，不修代码、不提交；需要写盘验证时只在 leader 给的隔离目录进行。worker 与 reviewer 都不写 worklog，只在回报中交齐可入账的事实。leader 在项目根编排、维护 worklog、取得授权后合并与清理是明确例外。
- 同步更新 `README.md`、`README_EN.md`、`docs/architecture.md`、`docs/getting-started.md` 与 `docs/usage.md`，说明初始化建立的目录、默认路径、记录归属、目录边界、授权顺序与清理条件。文档预算按新增事实重算：`README.md` 3098→3159、`README_EN.md` 1960→1999、`docs/architecture.md` 6567→6608、`docs/usage.md` 2634→2644、`docs/getting-started.md` 2192→3076（加入工作流顺序与非运行时强制说明后按 5% 余量重新校准），仍保留约 5% 的常规余量。

## Alternatives considered

- 只把约定写在 `LEADER.md` 或依赖口头提醒：leader 会看到，但 dev 与 review 槽位加载的是 `SLOTS.md`，边界无法随角色生效。因此把最低规则同时写进约定、LEADER 与 SLOTS。
- 把合并与清理合并成一次授权，或要求四步全部完成后才清理：前者会让合并批准隐式包含删除工作区，后者会让清理等待自身完成。因此拆成两次授权，清理只在开发、审核、合并完成后另行批准。
- 只允许 worker 在自己的 worktree 内读写：任务需要参考项目根已有文档，工具也会自动维护临时目录和用户级缓存；按字面禁止会阻塞正常开发。因此只限制任务源码改动、生成物与提交，并明确只读参考、工具缓存与 leader 编排的例外。
- 在运行时加入自动创建、清理 worktree 的代码：能减少手工步骤，但超出纯 skill 的范围，还会把合并与清理授权、活动会话判断和跨平台 git 行为耦合进宿主；未经授权删除未合并工作区风险更高。
- 让 worker 或 reviewer 直接写 worklog：能分摊记录工作，但 worker 会写到自己 worktree 之外，reviewer 的只读核验也会落盘，并发时还容易互相覆盖。因此由 leader 单一维护，worker 与 reviewer 只回报事实。
- 只建目录而不给模板，或保存 JSONL、压缩归档等机器格式：前者字段靠自由发挥，难以核对全过程；后者保真度更高，但占用更多磁盘且不便直接阅读，也不符合只保存文字记录的要求。采用可直接阅读的 Markdown 摘要模板。
- 自动把 `worktrees/` 加入 `.gitignore` 或初始化时为每个任务预建 worktree：前者会改动用户未要求的仓库配置，后者会留下空目录、无用分支并假定任务清单。初始化只补缺失目录；未被忽略的 worktree 由 leader 提醒维护者处理。

## Consequences

- 这是纯 skill 约定，没有运行时硬门禁。文档要求按流程完成清理并把结果写入 worklog 后再标任务完成，但卡片工具与测试不校验这条顺序：测试只约束文档契约，不能阻止跳过清理或直接调用 `update_card` 标 done。实际执行仍由 leader 核对。
- `worklogs/` 与 `worktrees/` 是否入库由项目决定。默认不修改 `.gitignore`，未忽略的 worktree 可能出现在主 checkout 的状态里；`worklogs/` 也不自动提交。
- worklog 是供审计的摘要而非原始日志或文件备份。需要细节时以提交、测试输出与 worktree 为准，清理后只能从摘要还原过程，不能还原源码或构建产物。
- 清理可能部分失败：worktree 已移除而分支删除失败，或二者都未完成。记录必须写实际结果、残留和后续动作，不能把申请或审批当成成功；worklog 不随清理删除。
- 五篇文档的预算上限提高，文档体量略有增长；预算脚本重新计算后 22 篇仍全部通过，其余文档不变。非 git 项目只得到两个目录，worktree 与分支操作不适用。

收益：初始化后的项目有一致的任务工作区、可长期保留的纯文字审计记录，以及开发、审核、合并、清理之间可核对的授权与目录边界。

## Testing

`node --test tests/skills.test.js`：16 个测试全部通过，其中 7 条 init-leader-agent 回归覆盖初始化目录、worklog 申请/审批/拒绝与失败重试模板、leader 独占记录与各文档同步、清理线性顺序与合并/清理授权分离、清理后标 done 的工作流顺序及非运行时强制边界、目录边界与工具缓存例外、开工顺序与实际基线，以及模板相对链接。新增断言按义务和先后顺序匹配，不再固化旧循环句或整句措辞。

`npm run lint`：300 files，0 warning、0 error。`node scripts/check-syntax.mjs`：152 个文件通过。`node scripts/verify-agent-note-format.mjs`：170 篇笔记合规。`node scripts/verify-doc-tool-names.mjs`：23 篇文档通过。`node scripts/verify-doc-budgets.mjs`：22 篇 standing docs 通过；相关读数为 README 3008/3159、README_EN 1903/1999、architecture 6293/6608、usage 2518/2644、getting-started 2929/3076。`node build/locales.mjs --check` 与 `node scripts/third-party-license.mjs --check` 通过。

`npm test`（X: worktree）独立运行两次：固定 1820 tests / 5 skipped，第一次 1811 pass / 4 fail，第二次 1810 pass / 5 fail；先前单次 1812 pass / 3 fail 未再复现。两次都失败的只有 3 条 Windows 既有基线：`tests/desktop-shadow.test.js:86`（438 !== 384）与 `tests/doc-budget.test.js:308`、`:457`（路径分隔符）。额外失败均为本次未改动的时序测试：`tests/leader-wiring.test.js:374` 两次（隔离单测 1/1、整文件 17/17 通过），`tests/dispatch.test.js:1334` 仅第二次（隔离单测 1/1 通过）。共享机器负载下全量读数有波动，不能据单次计数认定无回归。
