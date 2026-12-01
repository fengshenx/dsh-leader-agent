# Agent Note: worker 名册：不淘汰、列表上限与标签检索

Status: proposed

## Problem

worker 是常驻根会话，派工登记表按项目记录续聊与归属。现行规则是每个项目未归档 worker 上限 50，到顶时 `spawn_worker` 拒绝并劝复用，传 `force` 可绕过（[worker 常驻化](../../implemented/architecture/2026-10-29-worker-as-root-session.md)）。这套规则与当前工作方式有三处冲突：

- **默认策略反了**：新工作一般该用干净上下文的新 worker，只有与之前的 PR 相关时才唤醒旧 worker；软上限把“新建”当异常，逼 leader 复用不相关的上下文。
- **PR 与 worker 的关联在关卡时丢失**：关联链是 `卡 → slots → sessionId`，卡标 done/archived 会清空 `slots`。PR 合并、卡关闭之后，“PR#150 是谁做的”恰好查不到。
- **没人想真的归档**：归档会把会话从项目树与官方列表摘掉，是用户可见的持久状态；按最久未用自动归档还会淘汰下次想唤醒的那个 PR worker。leader 需要的是“名册别撑爆上下文”，不是“自动销毁会话”。

同时，现行活性只记派工与回报，不记用户下钻的轮次；登记表 500 条上限按登记时间静默裁记录，可能裁掉挂着 active 卡的 worker。

## Proposal

### 派工策略

- 新工作默认新建 worker；与已有 PR/卡相关时，先按标签或卡的 `slots` 找回原执行者，用 `message_worker` 唤醒，不为“可能相关”预先复用。

### 上限降级为输出上限

- `list_workers` 每个项目最多列 50 个（默认 20），超出时明确提示“还有 N 个更久未用的未列出”。
- `spawn_worker` 不再按数量拦截，`force` 参数删除；允许临时超过 50，由后续 GC 清理。
- 50 按项目计，与现行口径一致；`total` 只算本项目、本 leader 派出的未归档 worker。

### 标签是检索入口

- 登记表记录增加 `tags: string[]`，自由词表；`list_workers` 展示，并在截断前按标签过滤。
- 先按 `tag`（精确、大小写不敏感）或 `tagPrefix` 过滤，再截断 50 条；`offset` 作为不知道标签时的兜底翻页。否则目标 worker 排在 51 位时，标签也找不到它。
- 每行只显示前 3–4 条标签（或 60 字节），余下写“+N”，避免 50 行 × 200 字节顶掉整张名册。

### 标签预算

| 规则 | 取法 |
|---|---|
| 总预算 | 标签文本按 UTF-8 合计 ≤ 200 字节 |
| 单条 | ≤ 64 字节；超长拒绝，不截断 |
| 溢出 | 从数组头部整条丢弃，不切半条 |
| 去重 | 大小写不敏感；重复添加移到末尾（touch），保住 `dev`/`auth` 这类稳定标签 |
| 写入 | 走登记表串行链；返回 `{ tags, dropped }`，丢弃可观测 |

200 字节约等于 20 条 `PR#150:dev`，它定义的是“记忆窗口”；窗口外的旧 PR 查不到，这与“不会唤醒很久以前的 worker”的假设一致。

### 自动标签：关卡时把 PR 记到执行者

- 卡还 active 时 `slots` 就是 PR→worker 的现成映射；关卡清空 `slots` 才是信息丢失的时刻。
- `update_card` 关闭卡（active → done/archived）时，用更新前的 `slots` 与最终 `links` 给每个绑定槽位打标签。
- 只解析 `github.com/<owner>/<repo>/pull/<n>`；issue/文档链接不打；同一张卡多个 PR 都打。
- 格式 `PR#<n>:<slot>`，ASCII 冒号，`PR` 大写，slot 用 `SLOTS.md` 里的名字。**合并**而不是拆成 `PR#150` + `dev`：一个 worker 可能在一个 PR 里是 dev、在另一个 PR 里是 review，拆开就丢了配对。
- 多槽位各打自己的角色；没有绑定槽位的卡不打；同一次调用既加链接又关卡时用合并后的 links。
- 写标签失败不阻断关卡：记 warning，卡照常关。

### 入口

- `spawn_worker({ tags })`：出生标签。
- `tag_worker({ sessionId, add, remove })`：事后补/删，**不唤醒** worker；不要塞进 `message_worker`，那会真的开一轮。
- `list_workers({ tag, tagPrefix, offset, includeRetired })`：过滤、翻页与找回退休 worker。

### GC 的边界（后续实现）

- 现在不实现自动 GC；先留判据：`lastActiveAt`（任何 turn，包括用户下钻）、`retiredAt`/`dormant`，以及“挂 active 卡 / 在跑的永不回收”。
- 活性不能只看 `lastUsedAt`：它只记派工与回报，用户天天聊的 worker 会被误判。
- GC 建议“退休”而不是“删除”：`dispose` 释放内存，保留登记记录、标签与会话日志；`list_workers` 默认不列退休的，但 `includeRetired` 能找回；`message_worker` 命中退休的时 `agents.resume` 冷恢复并清退休标记。这样不需要归档工具，也不丢 PR→worker 的链。
- `maxWorkers` 从 500 提到 5000；裁剪要跳过挂卡/在跑的记录、按 `lastActiveAt` 而不是 `registeredAt`，并打日志。5000 条在本机约 3MB、单次读改写十几毫秒；慢盘或要上 5 万时再考虑紧凑 JSON / 合并时间戳写。

## Alternatives considered

- **硬上限 50 + 自动归档最久未用**：会淘汰下次想唤醒的 PR worker；归档是用户可见的持久状态，需要反归档；还要排除在跑/挂卡/用户正在聊的 worker。否决。
- **加一个归档工具**：同上；用户明确不需要。
- **标签拆成 `PR#150` + `dev`**：更省字节，但一个 worker 可能在一个 PR 是 dev、另一个 PR 是 review，拆开就答不出“PR#151 是谁 review 的”。否决。
- **只靠卡片映射，不打标签**：卡关闭会清空 `slots`，PR 合并后恰好查不到。否决。
- **只让 leader 手写标签**：一定会漏；把 PR 链接自动转成标签更可靠。
- **继续保留软上限 + `force`**：与“可以临时超过 50”冲突，且“到顶劝复用”与“新工作默认新建”相反。否决。

## Acceptance criteria

- 已有 50 个 worker 时 `spawn_worker` 仍成功；`force` 从工具参数与文档中消失。
- `list_workers` 最多返回 50 条；超过时带“还有 N 个”的提示，且提示给出 `tag`/`offset` 的下一步。
- 排在第 51 位的 worker 能通过 `tag` 或 `tagPrefix` 被列出；仅靠 `limit` 不行。
- 200 字节溢出时丢最老的整条标签；重复添加的标签被 touch；单条超长被拒绝且报错可读。
- 关闭带 PR 链接与绑定槽位的卡，给执行者加上 `PR#<n>:<slot>`；没有槽位/没有 PR 链接时不打；写标签失败只记 warning、不阻断关卡。
- `tag_worker` 不改模型 route、不唤醒 worker；`spawn_worker` 接受出生标签。
- 退休 worker 能通过 `includeRetired` + `tag` 找到，`message_worker` 冷恢复后清退休标记。
- 单元测试覆盖：标签规范化与裁剪（UTF-8、touch、整条丢）、PR URL 解析、`list_workers` 的过滤/截断顺序、`update_card` 的关卡打标、`maxWorkers` 裁剪跳过挂卡记录。

## Risks

- **GC 落地前没有资源/UI 上限**：会话与登记表会持续增长；项目树里的 worker 行也会越来越多。列表上限只管 leader 上下文。
- **200 字节窗口有限**：旧 PR 会随 FIFO 掉出；如果以后要“很久以前也能查”，需要更长的历史存储，而不是调大标签预算。
- **自由词表会漂移**：手写标签可能出现同义词/大小写/空格变体；自动标签必须保持规范形式，过滤只能做到大小写不敏感。
- **多仓项目 PR 号会撞**：`PR#150` 默认按项目内唯一处理；多仓要带仓库短名，预算更紧。
- **用户活跃尚未落盘**：`lastActiveAt` 要在 GC 之前补上，否则 GC 会误杀用户常聊的 worker。
- **5000 是全局登记表上限**：每次更新仍整表读写；慢盘、多实例共享 home 时会更明显。多实例本来就会互相覆盖，加缓存前要先解决。
- **手动归档仍会删记录与标签**：现有归档路径会移除登记记录；如果希望手动归档后还能按标签找回，需要另行改成 tombstone，不在本提案范围。
- **删 `force` 是工具契约变更**：`LEADER.md`、项目 skill、usage 与现有测试要同一批改，漏改会让 leader 继续传一个不存在的参数。
