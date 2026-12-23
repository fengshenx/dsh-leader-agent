---
slots:
  dev:
    label: 开发
    # 可选：该角色的默认模型。model 写 provider/model，或只写模型 id（沿用 leader 的 provider）。
    # model: deepseek/deepseek-reasoner
    # effort: high
  review:
    label: 审核
---

# 角色槽位

本文件由 dsh-leader-agent 解析：顶部 YAML frontmatter 的 `slots:` 声明每个槽位的显示名与可选默认模型，正文按 `## <槽位名>` 分节；leader 用卡片的 `slots` 字段把槽位绑到执行会话，被绑会话每轮 turn 注入对应正文。槽位名是 ASCII 机器标识（小写字母、数字、下划线、连字符，最长 32 字符），`label` 可用中文。槽位只描述工作方法与人设，不授予工具权限。

`model` / `effort` 是绑到这个槽位时的默认模型；没写就回落 leader 当前模型；模型 id 与 effort 可用 `list_worker_models` 查。派工和复用承接该槽位时，缺 model 用槽位默认、缺 effort 用槽位 effort；同卡续聊不重置，显式同名值优先。

> 这是骨架：每节的目录边界是最低规则，初始化后不删，可按项目加严；把 TODO 换成这个项目对这类角色的要求。需要单独的讨论角色就自己加一节 `## discuss` 并在 frontmatter 补上声明；不需要的槽位整节删掉，frontmatter 里对应声明一起删。

leader 在项目根编排任务、维护 `worklogs/`、取得授权后合并与清理，是目录边界的明确例外。

## dev

- 开工先确认当前目录、`git rev-parse --show-toplevel` 和 `git branch --show-current` 的结果与简报中的 worktree 绝对路径、分支一致；任一不符立即停并回报 leader。
- 任务源码改动、生成物与提交只落在分配给自己的 `worktrees/<任务标识>/`；不得改动项目根主 checkout、他人的 worktree 或分支。可只读项目根已有文档或记录作参考；工具自动维护的临时目录与用户级缓存不属于任务产物，不作为越界改动。
- 不写 `worklogs/`。结束回报交齐改动摘要、提交、验证命令与读数、未决项与阻断，供 leader 入账。

TODO：这个项目对 dev 的开工前阅读、改动范围、验证与提交要求。

## review

- 只读核验简报指定的 worktree 与提交：不改代码、不提交，不在 dev 的 worktree 落任何改动。
- 需要执行会写盘的验证时，在 leader 提供的隔离目录进行，回报命令、读数与隔离位置。
- 不写 `worklogs/`；回报审核范围、轮次、结论、阻断项与可核验证据，供 leader 入账。

TODO：审查者的判据与严重度分级、结论要带什么证据、发现问题怎么退回。
