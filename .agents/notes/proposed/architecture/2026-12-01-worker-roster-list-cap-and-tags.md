# Agent Note: worker 名册：不淘汰、列表上限与工作标签检索

Status: proposed

## Problem

worker 是常驻根会话，派工登记表按项目记录续聊与归属。现行规则是每个项目未归档 worker 上限 50，到顶时 `spawn_worker` 拒绝并劝复用，传 `force` 可绕过（[worker 常驻化](../../implemented/architecture/2026-10-29-worker-as-root-session.md)）。这套规则与当前工作方式有三处冲突：

- **默认策略反了**：新工作一般该用干净上下文的新 worker，只有与已有工作相关时才唤醒旧 worker；软上限把“新建”当异常，逼 leader 复用不相关的上下文。
- **工作单元与 worker 的关联在关卡时丢失**：关联链是 `卡 → slots → sessionId`，卡标 done/archived 会清空 `slots`。卡关闭之后，“这张卡/这个交付物是谁做的”恰好查不到。
- **没人想真的归档**：归档会把会话从项目树与官方列表摘掉，是用户可见的持久状态；按最久未用自动归档还会淘汰下次想唤醒的那个 worker。leader 需要的是“名册别撑爆上下文”，不是“自动销毁会话”。

同时，现行活性只记派工与回报，不记用户下钻的轮次；登记表 500 条上限按登记时间静默裁记录，可能裁掉挂着 active 卡的 worker。

## Proposal

### 派工策略

- 新工作默认新建 worker；与已有工作单元（卡）或交付物相关时，先按标签或卡的 `slots` 找回原执行者，用 `message_worker` 唤醒，不为“可能相关”预先复用。
- “相关”不限于代码 PR：研究、视频、运维、数据、设计都算；判断依据是同一张卡/同一个交付物，而不是交付物类型。

### 上限降级为输出上限

- `list_workers` 每个项目最多列 50 个（默认 20），超出时明确提示“还有 N 个更久未用的未列出”。
- `spawn_worker` 不再按数量拦截，`force` 参数删除；允许临时超过 50，由后续 GC 清理。
- 50 按项目计，与现行口径一致；`total` 只算本项目、本 leader 派出的未归档 worker。

### 标签是检索入口

- 登记表记录增加 `tags: string[]`，自由词表；`list_workers` 展示，并在截断前按标签过滤。
- 先按 `tag`（精确、大小写不敏感）或 `tagPrefix` 过滤，再截断 50 条；`offset` 作为不知道标签时的兜底翻页。否则目标 worker 排在 51 位时，标签也找不到它。
- 每行只显示前 3–4 条标签（或 60 字节），余下写“+N”，避免 50 行 × 200 字节顶掉整张名册。
- 自动标签有两种来源（不是每张卡固定两条），全部由通用事实生成，不绑定 PR：
  - `card#<number>:<slot>`：工作单元 + 角色。卡是本地工作单元，研究、视频、运维都一样。
  - `ref:<type>:<id>`：可识别的交付物引用，如 `ref:pr:150`、`ref:issue:7`、`ref:mr:12`；只是倒排索引，不是主键。文档/视频这类没有稳定 ID 的交付物靠 `card#` 与卡上的 links。
- 一次关卡新增几条取决于槽位与链接：1 个槽位 + 无链接 = 1 条；1 个槽位 + 一个 PR = 2 条；dev/review 两个槽位 + 一个 PR = 每个 worker 2 条。
- **不自动打 `kind:`**：一个 worker 可能同时/先后做多种任务，`kind` 是卡片的属性，不是 worker 的稳定属性；复制到 worker 上会重复、会过期，而且卡号 + 卡本身已经能查到 `kind`。
- 领域/能力用**手写标签**（`video`、`research`、`auth`、`ffmpeg`）表达；要按领域自动检索，正确的位置是给 `list_cards` 加 `kind` 过滤，而不是把 `kind` 复制到每个 worker 上。

### 标签预算

| 规则 | 取法 |
|---|---|
| 总预算 | 标签文本按 UTF-8 合计 ≤ 200 字节 |
| 单条 | ≤ 64 字节；超长拒绝，不截断 |
| 溢出 | 从数组头部整条丢弃，不切半条 |
| 去重 | 大小写不敏感；重复添加移到末尾（touch），同一标签只占一份预算 |
| 写入 | 走登记表串行链；返回 `{ tags, dropped }`，丢弃可观测 |

200 字节约等于 16–20 条短标签；一次关卡通常新增 1–3 条，所以窗口大约 6–12 张卡。它定义的是“记忆窗口”，窗口外的旧工作查不到——这与“不会唤醒很久以前的 worker”的假设一致。

### 自动标签：关卡时把工作单元记到执行者

- 卡还 active 时 `slots` 就是工作单元→worker 的现成映射；关卡清空 `slots` 才是信息丢失的时刻。
- `update_card` 关闭卡（active → done/archived）时，用更新前的 `slots` 与最终 `links` 给每个绑定槽位打标签：
  - 每个槽位：`card#<number>:<slot>`；
  - links 里每个可识别的交付物：`ref:<type>:<id>`。
- 识别是通用映射，不绑死 GitHub：`github.com/<owner>/<repo>/pull/<n>` → `ref:pr:<n>`；`/issues/<n>` → `ref:issue:<n>`；GitLab `/-/merge_requests/<n>` → `ref:mr:<n>`；其他链接不猜，留给 `card#` + links。
- 多个槽位各打自己的 `card#`；同一交付物被多个槽位共享时只加一条 `ref:`，角色由 `card#` 区分。
- 同一次调用既加链接又关卡时用合并后的 links。
- 写标签失败不阻断关卡：记 warning，卡照常关。

### 入口

- `spawn_worker({ tags })`：出生标签。
- `tag_worker({ sessionId, add, remove })`：事后补/删，**不唤醒** worker；不要塞进 `message_worker`，那会真的开一轮。
- `list_workers({ tag, tagPrefix, offset, includeRetired })`：过滤、翻页与找回退休 worker。

### 唤醒 vs 新建：冷恢复有成本

- **贵在冷恢复，不在空闲时长**：worker 还在内存里时 `message_worker` 走 `steer`，不重建上下文；进程重启或 GC dispose 之后再唤醒才 `agents.resume`，把旧会话重新组装进上下文。
- `list_workers` 每行给 `lastActiveAt` 与 `cold`（无活 agent）；`lastUsedAt` 只记派工/回报，用户下钻不算，不能当活性判据。
- 默认新建：cold 且超过 24h、或任务只是“相关”而非“直接续跑”时，新建 worker，简报里引用 `card#`/`ref:` 与旧 session id，需要细节再 `read_worker_session`。
- 直接续跑才唤醒：同一个工作单元/交付物的未完成线索（同一卡、同一研究线程、同一视频分镜、同一事故），即使超过 24h 也值得唤醒；第一条消息写“重新同步”（当前 head、卡/交付物状态、这段时间变了什么），不能假设旧上下文还准确。
- 24h 是启发式，写进 `LEADER.md`/skill 让 leader 判断，不做硬门禁；插件能提供 `cold` + `lastActiveAt`，算不出精确 token 成本。

### GC 的边界（后续实现）

- 现在不实现自动 GC；先留判据：`lastActiveAt`（任何 turn，包括用户下钻）、`retiredAt`/`dormant`，以及“挂 active 卡 / 在跑的永不回收”。
- 活性不能只看 `lastUsedAt`：它只记派工与回报，用户天天聊的 worker 会被误判。
- GC 建议“退休”而不是“删除”：`dispose` 释放内存，保留登记记录、标签与会话日志；`list_workers` 默认不列退休的，但 `includeRetired` 能找回；`message_worker` 命中退休的时 `agents.resume` 冷恢复并清退休标记。这样不需要归档工具，也不丢工作单元→worker 的链。
- `maxWorkers` 从 500 提到 5000；裁剪要跳过挂卡/在跑的记录、按 `lastActiveAt` 而不是 `registeredAt`，并打日志。5000 条在本机约 3MB、单次读改写十几毫秒；慢盘或要上 5 万时再考虑紧凑 JSON / 合并时间戳写。

## Alternatives considered

- **硬上限 50 + 自动归档最久未用**：会淘汰下次想唤醒的 worker；归档是用户可见的持久状态，需要反归档；还要排除在跑/挂卡/用户正在聊的 worker。否决。
- **加一个归档工具**：同上；用户明确不需要。
- **把 PR 当主键（`PR#150:dev`）**：只覆盖 GitHub 代码工作流；研究、视频、运维、数据这些工作场没有 PR，会被漏掉。改为 `card#` 主键 + `ref:` 倒排；领域用能力标签或卡片的 `kind`。否决。
- **把角色写进交付物标签**：一个 PR 可能有 dev/review 两个执行者，交付物标签会重复；角色留在 `card#...:<slot>`，`ref:` 只做倒排。否决。
- **只靠卡片映射，不打标签**：卡关闭会清空 `slots`，工作结束后恰好查不到。否决。
- **只让 leader 手写标签**：一定会漏；把卡号/可识别交付物自动转成标签更可靠。
- **继续保留软上限 + `force`**：与“可以临时超过 50”冲突，且“到顶劝复用”与“新工作默认新建”相反。否决。

## Acceptance criteria

- 已有 50 个 worker 时 `spawn_worker` 仍成功；`force` 从工具参数与文档中消失。
- `list_workers` 最多返回 50 条；超过时带“还有 N 个”的提示，且提示给出 `tag`/`offset` 的下一步。
- 排在第 51 位的 worker 能通过 `tag` 或 `tagPrefix` 被列出；仅靠 `limit` 不行。
- 关闭一张非 PR 的卡（研究/视频/运维），执行者能通过 `card#<number>:<slot>` 找到；领域检索用能力标签（或后续给 `list_cards` 加 `kind` 过滤），不依赖 worker 上的 `kind:`。
- 关闭带多个槽位与一个 PR 链接的卡：每个槽位有 `card#...:<slot>`，`ref:pr:<n>` 只加一条；角色由 `card#` 区分。
- 200 字节溢出时丢最老的整条标签；重复添加的标签被 touch；单条超长被拒绝且报错可读。
- `tag_worker` 不改模型 route、不唤醒 worker；`spawn_worker` 接受出生标签。
- `list_workers` 给出 `lastActiveAt` 与 `cold`；退休 worker 能通过 `includeRetired` + `tag` 找到，`message_worker` 冷恢复后清退休标记。
- 单元测试覆盖：标签规范化与裁剪（UTF-8、touch、整条丢）、卡号/ref 生成、`list_workers` 的过滤/截断顺序、`update_card` 的关卡打标、`maxWorkers` 裁剪跳过挂卡记录。

## Risks

- **GC 落地前没有资源/UI 上限**：会话与登记表会持续增长；项目树里的 worker 行也会越来越多。列表上限只管 leader 上下文。
- **200 字节窗口有限**：一次关卡带一个 PR + 两个槽位就占约 30 字节，约 6–7 次填满；要更长的记忆，得抬预算或去掉自动 `ref:`。
- **`ref:` 只覆盖可识别 ID 的交付物**：文档、视频、设计稿没有稳定数字 ID，只能靠 `card#` + 卡上的 links；这是有意的取舍，不猜 URL。
- **无卡的临时活自动标签覆盖不到**：`spawn_worker` 可以不带卡；这类工作只能靠 `spawn_worker({tags})` / `tag_worker` 手写工作标识。文档要写明。
- **不自动复制 `kind`，按领域找 worker 多一步**：要靠手写能力标签，或先按 `list_cards` 的 `kind` 找卡再按 `card#` 找 worker；这是为了不在 worker 上堆会重复、会过期的卡属性。
- **自由词表会漂移**：手写标签可能出现同义词/大小写/空格变体；自动标签保持规范形式，过滤只能做到大小写不敏感。
- **用户活跃尚未落盘**：`lastActiveAt` 要在 GC 之前补上，否则 GC 会误杀用户常聊的 worker。
- **5000 是全局登记表上限**：每次更新仍整表读写；慢盘、多实例共享 home 时会更明显。多实例本来就会互相覆盖，加缓存前要先解决。
- **手动归档仍会删记录与标签**：现有归档路径会移除登记记录；如果希望手动归档后还能按标签找回，需要另行改成 tombstone，不在本提案范围。
- **删 `force` 是工具契约变更**：`LEADER.md`、项目 skill、usage 与现有测试要同一批改，漏改会让 leader 继续传一个不存在的参数。
