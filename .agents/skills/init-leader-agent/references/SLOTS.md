---
slots:
  dev:
    label: 开发
    # 可选：该角色的默认模型。model 写 provider/model，或只写模型 id（沿用 leader 的 provider）。
    # model: deepseek/deepseek-reasoner
    # effort: high
---

# 角色槽位

本文件由 dsh-leader-agent 解析：顶部 YAML frontmatter 的 `slots:` 声明每个槽位的显示名与可选默认模型，正文按 `## <槽位名>` 分节；leader 用卡片的 `slots` 字段把槽位绑到执行会话，被绑会话每轮 turn 注入对应正文。槽位名是 ASCII 机器标识（小写字母、数字、下划线、连字符，最长 32 字符），`label` 可用中文。槽位只描述工作方法与人设，不授予工具权限。

`model` / `effort` 是绑到这个槽位时的默认模型；没写就回落 leader 当前模型；模型 id 与 effort 可用 `list_worker_models` 查。派工和复用承接该槽位时，缺 model 用槽位默认、缺 effort 用槽位 effort；同卡续聊不重置，显式同名值优先。

> 这是骨架：每节的目录边界是最低规则，初始化后不删，可按项目加严；把 TODO 换成这个项目对这类角色的要求。默认流程只派一个 dev worker，由它完成实现、自查、修复与交付。独立审核是可选路径：只有用户明确要求独立审核时，才在项目里自行声明 `review` 槽位并另派审查者。需要单独的讨论角色就自己加一节 `## discuss` 并在 frontmatter 补上声明；不需要的槽位整节删掉，frontmatter 里对应声明一起删。

leader 在项目根编排任务、维护 `worklogs/`、取得授权后合并与清理，是目录边界的明确例外。

## dev

- 开工先确认当前目录、`git rev-parse --show-toplevel` 和 `git branch --show-current` 的结果与简报中的 worktree 绝对路径、分支一致；任一不符立即停并回报 leader。
- 任务源码改动、生成物与提交只落在分配给自己的 `worktrees/<任务标识>/`；不得改动项目根主 checkout、他人的 worktree 或分支。可只读项目根已有文档或记录作参考；工具自动维护的临时目录与用户级缓存不属于任务产物，不作为越界改动。
- 不写 `worklogs/`。结束回报交齐改动摘要、提交、验证命令与读数、未决项与阻断，供 leader 入账。
- 实现后按审查判据自查：读完整 diff，跑测试与检查，至少做一条对抗探针（尝试推翻自己的结论），同步受影响的文档，并把命令与读数写进回报；发现问题自行修复后重跑，不留待审查者发现。
- 走完实现 → 自查 → 修复 → PR 的完整流程，同一张卡由同一个 worker 负责到底；合并与清理由 leader 按项目授权执行，worker 不自行合并。

TODO：这个项目对 dev 的开工前阅读、改动范围、验证与提交要求。
