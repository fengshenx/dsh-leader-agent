---
name: init-leader-agent
description: 把项目上下文固化到 AGENTS.md、LEADER.md、SLOTS.md，并建立 worklogs/ 文字记录与 worktrees/ 任务工作区约定。当用户要求「初始化项目」「设定工程约定」「新项目上手」「写 LEADER.md / SLOTS.md」时使用；空目录也能初始化。
whenToUse: 项目还没有 LEADER.md / SLOTS.md 或 worklogs/、worktrees/，需要把约定、角色与工作目录固化到项目上下文，而不是每次会话口头交代时。
---

# 项目初始化

把项目上下文固化到三份文件，并建立任务工作目录，让后续会话自动遵守，不依赖人工重复交代：

| 文件或目录 | 解决什么 | 谁用 |
|---|---|---|
| `AGENTS.md` | 工程约定（语言、注释、测试、提交流程、工作目录） | 所有会话 |
| `LEADER.md` | 这个项目的 leader 怎么指挥：职责边界、派工、验收、硬约束 | 项目的 leader 会话，每轮注入 |
| `SLOTS.md` | 执行者角色（默认 `dev`；`review` 等独立审核角色按需声明）各自怎么做 | 被卡片绑到槽位的会话 |
| `worklogs/` | 每任务一份持久文字记录：开发、自查、合并、清理全过程 | leader 独占写入；worker 只回报事实 |
| `worktrees/` | 每个任务实际的 git worktree 与分支，也是 dev 工作目录 | 对应任务的 worker；leader 建与清理 |

## 一、先看目录现状

先读目标目录，再决定写什么：

- 有 `README.md`、`AGENTS.md`、语言清单文件（`package.json`、`pyproject.toml` 等）就读一遍；有 git 仓库就看最近提交。
- 同时看 `worklogs/`、`worktrees/`、`.gitignore` 是否已存在，已有规则优先于下面的默认约定。
- **空目录、或几乎没有可用信息时不要编造**：项目做什么、什么算交付完成、有哪些硬约束，只能由项目所有者回答。这时写入带 TODO 的骨架，并把问题一次问清（见第四节）。
- 已经有部分文件时只补缺的：先读已存在的，按需增量改，不重写用户写过的内容。

## 二、建立 worklogs/ 与 worktrees/

在项目根目录下只创建缺失的 `worklogs/` 与 `worktrees/`；已有目录保留全部内容，重复执行也不得清空、移动、重命名或删除其中任何文件。

- `worklogs/` 放持久化的纯文字工作记录，每任务一份 `worklogs/<任务标识>.md`。内容按 `references/worklog.md` 起稿，由 leader 随阶段更新；只写任务事实、提交、验证命令与读数、自查结论、授权与清理结果。不保存截图、二进制、压缩包、构建产物、依赖、源码副本或 worktree 副本，也不粘贴大段原始日志。
- `worktrees/` 放实际的任务工作区：任务开始时才由 leader 建 `worktrees/<任务标识>/` 的 git worktree 与任务分支（分支名按项目约定，默认 `feature/<任务标识>`）。初始化为空目录，不为不存在的任务预建 worktree 或分支。
- 非 git 项目也建立这两个目录，但不自动 `git init`；等仓库就绪后再按同样路径创建 worktree。
- 不自动改 `.gitignore`。先读现有规则并尊重；`worktrees/` 未被忽略时明确告知维护者由项目决定是否加入忽略，`worklogs/` 是否入库同样按项目约定。

## 三、写 AGENTS.md

1. 读 `references/conventions.md` 得到约定正文。
2. 读目标项目的 `AGENTS.md`（不存在就视为空）。
3. 把约定正文并入受管区块，保留文件里的其它内容：
   - 区块以 `<!-- dsh-leader-agent:conventions:start -->` 开头、`<!-- dsh-leader-agent:conventions:end -->` 结尾。
   - 已有同区块就整体替换该区块；没有就追加到文件末尾；空文件直接写入区块。

dsh 读取 `AGENTS.md` 作为系统提示段落，写入后立即对模型生效。

## 四、写 LEADER.md

1. 读 `references/LEADER.md`，得到骨架（每节都写着该写什么，工作目录与记录的最低规则已写在骨架里）。
2. 按项目实际改写：这个项目是什么、职责边界、派工粒度、验收口径、不能破的硬约束。工作目录、worklog 归属与清理授权的底线保留，只按项目实际替换路径、分支命名与命令。
3. 信息不足时保留骨架里的 TODO，不要用通用道理填满——空话会让 leader 在真正需要判断时仍然没有依据。同时把这三个问题问用户：
   - 这个项目做什么、给谁用，明确不做什么？
   - 什么算一次交付完成（命令、读数、人工检查项）？
   - 有哪些不能破的规则（分支与工作区、构建与发布、依赖与兼容范围）？
4. 写到项目根目录的 `LEADER.md`。已存在就先读再改，保留用户已经写好的部分。

`LEADER.md` 由 dsh-leader-agent 每轮 turn 读一次并注入项目的 leader 会话，改了下一轮就生效。

## 五、写 SLOTS.md

1. 读 `references/SLOTS.md`，得到骨架：frontmatter 默认只声明 `dev` 一个槽位，正文按 `## <槽位名>` 分节。
2. 按项目需要调整槽位（可以增删，frontmatter 与正文章节要同步）。需要单独的需求讨论角色，再加一节 `## discuss`。独立审核是可选路径：只有用户明确要求独立审核时，才加一节 `## review` 并在 frontmatter 补上声明，由 leader 另派审查者；默认流程不派。
3. 每节写这个项目对这类角色的具体要求：开工前读什么、改动范围、验证方式、自查判据。`dev` 的目录边界底线与自查职责保留，只补项目实际要求。
4. 可选：在 frontmatter 给角色写默认 `model` / `effort`（`model` 写 `provider/model`，或只写模型 id 沿用 leader 的 provider）；不写就回落 leader 当前模型。拿不准模型 id 时先用 `list_worker_models` 查，别编。这里只是槽位默认；派工和复用承接该槽位时，缺 `model` / `effort` 分别用它，显式值优先。
5. 写到项目根目录的 `SLOTS.md`。已存在就先读再改。

槽位只描述工作方法与人设，不授予工具权限。

## 六、任务过程与清理

- **开工**：leader 在项目根编排。确定任务标识后，先建 `worktrees/<任务标识>/` 的 git worktree 与任务分支，从该 worktree 的 git 读取实际基线（分支与 commit）；再用实际值创建 `worklogs/<任务标识>.md`（从 `references/worklog.md` 起稿），写清任务与验收、基线、分支及绝对路径。简报同时给绝对 worktree 路径、绝对 worklog 路径、分支与基线。
- **记录**：`worklogs/` 只由 leader 写入，阶段完成即更新并保留历次自查轮次、阻断与返工。合并与清理分别记录申请、审批（批准或拒绝、来源/时间或记录标识）、被拒与失败重试、结果（成功或失败）、残留与后续动作；只收文字，不贴大段原始日志。worker 不写 worklog，在回报中交齐可入账事实：改动摘要、提交、验证命令与读数、自查结论、阻断项。
- **开发与自查**：默认一张卡派一个 dev worker，由它走完实现 → 自查 → 修复 → PR。dev 开工先确认当前目录、`git rev-parse --show-toplevel` 与 `git branch --show-current` 的结果和简报一致，任一不符立即停报。任务源码改动、生成物与提交只落在自己的 worktree；可只读项目根已有文档或记录作参考，不得改动项目根主 checkout、他人的 worktree 或分支，也不得写 `worklogs/`。工具自动维护的临时目录与用户级缓存不属于任务产物，不作为越界改动。实现后按审查判据自查：读完整 diff、跑测试与检查、至少一条对抗探针、同步受影响的文档，并把证据写进回报；发现问题自行修复后重跑。只有用户明确要求独立审核时才另派 review worker：reviewer 只读核验，不修代码、不提交，按简报指定的 worktree 与提交核验，需要写盘的验证在 leader 给的隔离目录进行；阻断先返工，未通过不进入合并。
- **合并**：实现、自查与 PR 均完成并按项目授权流程取得合并授权后，leader 读真实产物验收并执行合并，在 worklog 记录合并申请与审批、合并提交和合并后验证。合并获批不等于清理获批。
- **清理**：开发、自查、合并均完成并取得合并授权后，另行取得清理授权（dsh-leader-agent 用看板的清理动作），再由 leader 移除 worktree、删除任务分支，例如先 `git worktree remove worktrees/<任务标识>` 再 `git branch -d <分支>`；最后把清理申请与审批来源、实际移除与删除结果（成功或失败）、残留和后续动作写入 worklog，清理至此完成。未取得清理授权或清理未完成时，保留 worktree 与分支并记录原因；不得因磁盘压力、卡标 done 或开始新任务提前删除。
- **清理后**：worklog（`worklogs/<任务标识>.md`）继续保留；部分失败按实际记录未删对象与后续动作。流程上先按约定完成清理并写入 worklog，再标任务完成；这只是工作流规则，不是运行时强制。

## 边界

- 幂等：可以重复执行；`AGENTS.md` 只动受管区块，另外两份文件先读后改；`worklogs/` 与 `worktrees/` 只补建缺失目录，不动已有内容。
- leader 在项目根主 checkout 编排、写 worklog，并按授权执行合并与清理；这些是明确的目录边界例外。
- 初始化不创建任务 worktree、不删分支、不清理任何 worktree；清理在开发、自查、合并均完成且另行取得清理授权后，按第六节执行。
- **不编造项目事实**：空目录写骨架并提问，不虚构目标、命令与约束。
- 不覆盖用户已写内容；已有内容与骨架冲突时按用户的写，把差异说明白。
- 三份文件都是活文档：项目变化后回来更新，不指望一次写全。
- 初始化不改项目的代码与依赖，也不是发布流程的一部分。

## 资源

- [references/conventions.md](references/conventions.md) —— 写进 `AGENTS.md` 的约定正文。
- [references/LEADER.md](references/LEADER.md) —— `LEADER.md` 骨架。
- [references/SLOTS.md](references/SLOTS.md) —— `SLOTS.md` 骨架。
- [references/worklog.md](references/worklog.md) —— 每任务文字工作记录骨架，含申请、审批、拒绝与失败重试、结果和残留；复制为 `worklogs/<任务标识>.md` 后由 leader 填写。
