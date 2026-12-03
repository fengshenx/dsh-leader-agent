# Agent Note: worker 名册：不淘汰、列表上限与可读工作标签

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

- 登记表记录增加 `tags: string[]`，自由词表；`list_workers` 直接展示，截断前按标签过滤。
- 自动标签只保留最近 3 条工作记录，格式 `card#<number>:<slot> <title>`：
  - `card#42:dev 实现登录页`：前缀是稳定的卡+槽位，标题是给人看的快照。
  - 标题正文最多 30 字符，超出时截到 30 再加 `…`；换行/控制字符折成空格；空标题不带后缀。
  - 同一卡+槽位重复关卡时移到末尾（touch）；第 4 条起丢最老的 card 标签。
- 手写标签放能力/工具（`video`、`research`、`auth`、`ffmpeg`）和可选的 `PR#150`/`issue#7`；不做自动 `kind:`/`ref:`——自动标签必须让人一眼看懂。
- 领域由卡片的 `kind`/标题表达；要按领域自动检索，给 `list_cards` 加 `kind` 过滤，不在 worker 上复制 `kind`。

### 标签预算

| 规则 | 取法 |
|---|---|
| 总预算 | 标签文本 ≤ 200 字符（UTF-8 存储按 ≤600 字节兜底） |
| 单条 | card 标签 ≤ 50 字符（前缀 + 30 字标题）；手写标签 ≤ 30 字符 |
| 标题 | 正文 ≤ 30 字符，超出截到 30 再加 `…` |
| card 条数 | 只留最近 3 条；第 4 条丢最老 |
| 溢出 | 非 card 标签从最老开始整条丢，不切半条 |
| 去重 | 大小写不敏感；重复添加移到末尾（touch） |
| 写入 | 走登记表串行链；返回 `{ tags, dropped }`，丢弃可观测 |

3 条带 30 字标题的 tag 约 126 字符；30 个汉字约 90 字节，3 条约 300+ 字节，所以在 200 字符（约 600 字节）内能放下。若按 200 字节算，30 个汉字一条就 90 字节，3 条装不下——标题得压到 ~15 个汉字。

### 自动标签：关卡时把工作单元记到执行者

- 卡还 active 时 `slots` 就是工作单元→worker 的现成映射；关卡清空 `slots` 才是信息丢失的时刻。
- `update_card` 关闭卡（active → done/archived）时，用更新前的 `slots` 给每个绑定槽位加 `card#<number>:<slot> <title>`。
- 标题取关卡时的卡标题：30 字符截断、换行/控制字符折空格、空标题不带后缀。标题是快照；之后改标题不回写，card ID 前缀仍然对。
- 同一卡+槽位重复关卡 touch；只保留最近 3 条 card 标签。
- 不做自动 `ref:`/`kind:`：自动标签必须可读；要按 PR/issue 查，手写 `PR#150`/`issue#7`，或先按卡号查卡。
- 写标签失败不阻断关卡：记 warning，卡照常关。

### 入口

- `spawn_worker({ tags })`：出生标签。
- `tag_worker({ sessionId, add, remove })`：事后补/删，**不唤醒** worker；不要塞进 `message_worker`，那会真的开一轮。
- `list_workers({ tag, tagPrefix, offset, includeRetired })`：过滤、翻页与找回退休 worker。

### 唤醒 vs 新建：冷恢复有成本

- **贵在冷恢复，不在空闲时长**：worker 还在内存里时 `message_worker` 走 `steer`，不重建上下文；进程重启或 GC dispose 之后再唤醒才 `agents.resume`，把旧会话重新组装进上下文。
- `list_workers` 每行给 `lastActiveAt` 与 `cold`（无活 agent）；`lastUsedAt` 只记派工/回报，用户下钻不算，不能当活性判据。
- 默认新建：cold 且超过 24h、或任务只是“相关”而非“直接续跑”时，新建 worker，简报里引用 `card#`/标题与旧 session id，需要细节再 `read_worker_session`。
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
- **把 PR 当主键（`PR#150:dev`）**：只覆盖 GitHub 代码工作流；研究、视频、运维、数据这些工作场没有 PR，会被漏掉。改为卡+槽位+标题。否决。
- **标题只做展示、不进 tag**：更规范，但 leader 要看懂还得再调一次工具；标题在关卡时写入、之后改动概率低，快照可接受。否决。
- **自动打 `ref:pr:150` / `kind:dev`**：内容抽象、PR 中心、会重复；自动标签只留可读的 card 标题，PR/领域用手写标签或卡查询。否决。
- **只靠卡片映射，不打标签**：卡关闭会清空 `slots`，工作结束后恰好查不到。否决。
- **只让 leader 手写标签**：一定会漏；关卡自动写 card+标题更可靠。
- **继续保留软上限 + `force`**：与“可以临时超过 50”冲突，且“到顶劝复用”与“新工作默认新建”相反。否决。

## Acceptance criteria

- 已有 50 个 worker 时 `spawn_worker` 仍成功；`force` 从工具参数与文档中消失。
- `list_workers` 最多返回 50 条；超过时带“还有 N 个”的提示，且提示给出 `tag`/`offset` 的下一步。
- 排在第 51 位的 worker 能通过 `tag` 或 `tagPrefix` 被列出；仅靠 `limit` 不行。
- 关闭卡后，`list_workers` 直接显示 `card#42:dev 实现登录页`；leader 不需要再调 `read_card` 才能看懂。
- 标题正文 30 字符截断、换行折空格；第 4 次关卡时最老的 card 标签被丢掉，仍只有 3 条。
- `tagPrefix=card#42` 能找到；`tag=video` 能找到手写能力标签；不做自动 `kind:`/`ref:`。
- 200 字符溢出时先丢最老的非 card 标签，card 标签按 3 条上限；不切半条。
- `tag_worker` 不改模型 route、不唤醒 worker；`spawn_worker` 接受出生标签。
- `list_workers` 给出 `lastActiveAt` 与 `cold`；退休 worker 能通过 `includeRetired` + `tag` 找到，`message_worker` 冷恢复后清退休标记。
- 单元测试覆盖：标题截断/清洗、3 条 card 上限、200 字符裁剪、`tagPrefix` 过滤、`update_card` 的关卡打标、`maxWorkers` 裁剪跳过挂卡记录。

## Risks

- **标题是快照**：关卡后改标题不回写，tag 里的标题会旧；card ID 前缀仍然对，读卡可看最新。概率低，接受。
- **200 字符约 600 字节**：5000 个 worker 最多多 ~3MB 登记表；本机解析多几毫秒。慢盘、多实例共享 home 时更明显。
- **3 条 card 是短窗口**：第 4 张卡起旧标题丢失；卡库里还在，可用 `list_cards` / `read_card` 找回。
- **不自动打 PR/issue 索引**：按 PR 找人要手写 `PR#150` 或先按卡 links 找卡；这是为可读性做的取舍。
- **标题可能含敏感内容**：标签落本地登记表；不额外脱敏，按项目数据边界处理。
- **无卡的临时活覆盖不到**：`spawn_worker` 可以不带卡；这类工作只能靠 `spawn_worker({tags})` / `tag_worker` 手写工作标识。
- **不复制 `kind`**：按领域找人靠手写能力标签或 `list_cards` 的 `kind` 过滤。
- **自由词表会漂移**：手写标签可能出现同义词/大小写/空格变体；自动标签保持规范形式，过滤只能做到大小写不敏感。
- **用户活跃尚未落盘**：`lastActiveAt` 要在 GC 之前补上，否则 GC 会误杀用户常聊的 worker。
- **5000 是全局登记表上限**：每次更新仍整表读写；慢盘、多实例共享 home 时会更明显。多实例本来就会互相覆盖，加缓存前要先解决。
- **手动归档仍会删记录与标签**：现有归档路径会移除登记记录；如果希望手动归档后还能按标签找回，需要另行改成 tombstone，不在本提案范围。
- **删 `force` 是工具契约变更**：`LEADER.md`、项目 skill、usage 与现有测试要同一批改，漏改会让 leader 继续传一个不存在的参数。
