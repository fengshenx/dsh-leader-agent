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

- `list_workers` 每个项目最多取 50 条（默认 20；当前上限是 100，这是行为变更），超出时提示“还有 N 个更久未用的未列出”。
- `spawn_worker` 不再按数量拦截，`force` 参数删除；允许临时超过 50，由后续 GC 清理。
- 50 是 spawn 的历史上限，不是 list 的现行上限；两者不是同一口径。

### 登记表安全线：与删上限同批

- `maxWorkers` 从 500 提到 5000，是**全局安全裁剪目标，不是产品上限**。
- 裁剪决策放在 dispatcher（它能读卡片、活 agent 与 open turn），把 protectedIds 传给登记表；registry 只做机械删除。protected = 挂 active 卡 ∪ 有活 agent ∪ 有 open turn（含用户下钻） ∪ 有 `retiredAt` 的记录；不能只看 `inflight`，它只记 leader 派出的轮次。
- 写标签同时 touch `lastActiveAt`，避免刚写的 card tag 在下一次裁剪被当成最老记录。退休记录由 GC 的保留期清理，不由安全线裁；如果所有记录都受保护，宁可不裁（文件变大），也不静默删。
- 裁剪按 `lastActiveAt` 而不是 `registeredAt`，并打日志。
- 删 50 上限必须和这条同批落地。当前 `register()` 超过上限时直接 `splice` 最老记录、无任何保护；先删 50 再等 GC，第 501 个 worker 起会静默删掉挂卡记录，卡上 `slots` 变成死引用，`message_worker` 只能报“没有派工记录”。

### 标签是检索入口

- 登记表记录增加 `tags: string[]`，自由词表；`list_workers` 直接展示，截断前按标签过滤。
- 自动标签只保留最近 3 条工作记录，格式 `card#<number>:<slot> <title>`：
  - `card#42:dev 实现登录页`：前缀是稳定的卡+槽位，标题是给人看的快照。
  - 标题正文 ≤ `min(30, 50 - 前缀 - 2)`；超出公式时截到该长度再加 `…`；前缀本身 >50 的极端卡号跳过并 warning；换行/控制字符折成空格；空标题不带后缀。
  - 同一身份（`card#<n>:<slot>`）重复关卡时替换标题并移到末尾；不是按整串比较，否则重开关卡改标题会变成两条、吃掉 3 条上限。
  - 第 4 条起丢最老的 card 标签。
- 手写标签放能力/工具（`video`、`research`、`auth`、`ffmpeg`）和可选的 `PR#150`/`issue#7`；不做自动 `kind:`/`ref:`——自动标签必须让人一眼看懂。
- `card#` 是自动命名空间（大小写不敏感）：`spawn_worker({tags})` 与 `tag_worker` 的 `add` 都拒绝 `card#`，`remove` 可以删（包括过期的 card 标签）；自动标签只由关卡维护，下次关卡会重新加回。
- 所有写标签路径（`spawn_worker({tags})`、`tag_worker({add})`、关卡自动打标）共用一套 normalize/validate：控制字符清洗、30/50 预算、超限拒绝并可见；不存在“某个入口绕过命名空间/预算”的旁路。
- 标签是 leader 的字段：worker 不能给自己打标签（与 `update_card` 只能动 links 同一口径）；`tag_worker` 与 `message_worker` 同口径校验 `parentSessionId` 归属，防跨项目写。
- 领域由卡片的 `kind`/标题表达；按领域自动检索依赖 `list_cards` 加 `kind` 过滤（依赖项，见「依赖」），不在 worker 上复制 `kind`。

### 标签预算

| 规则 | 取法 |
|---|---|
| 总预算 | 标签文本 ≤200 字符（UTF-8 存储 ≤600 字节兜底） |
| card 标签 | ≤50 字符/条，最多 3 条，合计 ≤150；超出单条时截标题，不截前缀 |
| card 标题 | `min(30, 50 - 前缀长度 - 2)` 字符（2 = 空格 + `…`）；≤0 时不留空格/标题 |
| card 条数 | 第 4 条先丢最老，再加新的；始终只留 3 条 |
| 手写标签 | ≤30 字符/条，合计 ≤50；超了拒绝新增并返回 `dropped` |

- `min(30, 50 - 前缀 - 2)` 解决“单条 50 字符”和“30 字标题”的冲突：常见 `dev` 前缀约 11 字符，标题正好 30；32 字符槽位只剩几字符标题，这是有意的边界，不是违背规则。`-2` 是给空格和截断后的 `…` 留的位置；空标题不留尾随空格。
- 3 条 × 50 = 150，手写保底 50，合计 200；常见 `card#42:dev ` 42 字符 × 3 = 126，手写还有 74 的余量，但只允许用 50，留一点缓冲。
- 手写标签是 leader 的判断，不静默丢：满了就拒绝新增并返回 `dropped`，由 leader 先 remove 再加。

### 自动标签：关卡时把工作单元记到执行者

- 卡还 active 时 `slots` 就是工作单元→worker 的现成映射；关卡清空 `slots` 才是信息丢失的时刻。
- `update_card` 关闭卡（active → done/archived）时，用更新前的 `slots` 给每个绑定槽位加 `card#<number>:<slot> <title>`。
- 标题取最终标题（同一次调用改标题时用 `input.title ?? existing.title`）；按 `min(30, 50 - 前缀 - 2)` 截断、换行/控制字符折空格、空标题不带后缀；前缀 >50 的极端卡号跳过并 warning。标题是快照；之后改标题不回写，card ID 前缀仍然对。
- 只给登记表里确认是 worker、且 `parentSessionId` 属于这张卡所在项目 leader 的 session 打标；`update_card` 的 `slots` 只校验 sessionId 非空，不能当归属证明。卡没有 `projectId`（旧卡）时回落到调用方所在项目；仍无法判定就跳过并 warning。非 worker/别项目 session 跳过并记 warning，不补一条没有 `parentSessionId` 的记录。
- 写标签失败不阻断关卡，但 warning 要进 `update_card` 的 `warnings` 结果，不能只写 logger；这条映射会丢，leader 要能看到。
- `cards.detachSession()`（worker 被归档时）也会清 `slots`，但不触发关卡打标；这条路径不补标签，Risks 里写明。

### 入口

- `spawn_worker({ tags })`（加参数）：出生标签与 `tag_worker` 同规则（拒绝 `card#`、清洗、预算），在建会话前校验。首选把 `register` 移到 bind/present 之前；保持现顺序时失败按反向清理：detach 卡槽、撤销/推迟 present、dispose、清 owners/workerIds；不能只 dispose，也不能回执成功。
- `tag_worker({ sessionId, add?, remove? })`（**新增工具**）：leader 增/删/改标签；先 remove 后 add，整次 all-or-nothing；**不唤醒** worker；worker 调用拒绝；校验 `parentSessionId` 归属；手写标签清洗换行/控制字符；`card#` 的 add 拒绝、remove 允许。
- `list_workers({ tag?, tagPrefix?, sessionId?, sort?, cursor?, includeRetired? })`（加参数）：查；`sessionId` 返回该 worker 的完整标签，便于核对后再改；`tag`/`tagPrefix` 做过滤；翻页用 `cursor`（见「列表分页」）。

### 依赖

- `list_cards({ kind })` 是领域检索的后续依赖（当前 `parseListQuery` 没有 `kind`）。本 note 不把它列为验收；在它落地前，领域检索只能靠手写能力标签或按卡号查卡；实现 PR 不要把它当阻塞。

### 唤醒 vs 新建：冷恢复有成本

- **贵在冷恢复，不在空闲时长**：worker 还在内存里时 `message_worker` 走 `steer`，不重建上下文；进程重启或 GC dispose 之后再唤醒才 `agents.resume`，把旧会话重新组装进上下文。
- `lastActiveAt` 在内存累计，按轮次/最多每 5 秒 flush 一次，不每 turn 整表写；崩溃丢几秒活性可接受。旧记录读取时回落到 `lastUsedAt`/`registeredAt`，不能排到 0。
- `list_workers` 每行给 `lastActiveAt`、`cold`（无活 agent）与 `lastUsedAt`；排序用 `max(lastUsedAt, lastActiveAt)`，用户下钻也会把它往前排。
- 默认新建：cold 且超过 24h、或任务只是“相关”而非“直接续跑”时，新建 worker，简报里引用 `card#`/标题与旧 session id，需要细节再 `read_worker_session`。
- 直接续跑才唤醒：同一个工作单元/交付物的未完成线索（同一卡、同一研究线程、同一视频分镜、同一事故），即使超过 24h 也值得唤醒；第一条消息写“重新同步”（当前 head、卡/交付物状态、这段时间变了什么），不能假设旧上下文还准确。
- 24h 是启发式，写进 `LEADER.md`/skill 让 leader 判断，不做硬门禁；插件能提供 `cold` + `lastActiveAt`，算不出精确 token 成本。

### 列表分页与渲染

- `list_workers` 加 `sort`：`recent`（默认，按 `max(lastUsedAt, lastActiveAt)` 降序）与 `registered`（按 `registeredAt` 降序）。翻页用 keyset `cursor`（上一页最后一条的排序键 + sessionId），不用 offset：不可变键不等于稳定分页，新 spawn 会插到顶部，offset 仍会跳/重。
- `sort=registered` 的 cursor 对新增稳定（新记录在 cursor 之前，不会让后续页跳/重）；`sort=recent` 的 cursor 是尽力而为，移动中的 worker 可能被跳过，但不会重复。
- 50 行预算要把 `lastActiveAt`/`lastUsedAt`/`cold`/标签都算进去：当前多行格式 50 行 + 新字段会超 12k。实现固定压成紧凑单行（默认 20、最大 50、渲染上限 12k），不再保留“降 max / 抬 limit”的分支；验收断言渲染出的行数 + 时间戳 + 标签提示，不只 `workers.length`。

### GC 的边界（后续实现）

- 现在不实现自动 GC；先留判据：`lastActiveAt`（任何 turn，包括用户下钻）、`retiredAt`/`dormant`，以及“挂 active 卡 / 在跑的永不回收”。
- 活性不能只看 `lastUsedAt`：它只记派工与回报，用户天天聊的 worker 会被误判。
- GC 建议“退休”而不是“删除”：`dispose` 释放内存，保留登记记录、标签与会话日志；`list_workers` 默认不列退休的，但 `includeRetired` 能找回；任何恢复/活 agent 出现（包括用户从项目树直接打开）都清 `retiredAt`，不能只靠 `message_worker` 的入口。
- `maxWorkers`/裁剪保护已经移到“登记表安全线”，与删上限同批；GC 只负责退休，不再负责防止记录被静默删。

## Alternatives considered

- **硬上限 50 + 自动归档最久未用**：会淘汰下次想唤醒的 worker；归档是用户可见的持久状态，需要反归档；还要排除在跑/挂卡/用户正在聊的 worker。否决。
- **加一个归档工具**：同上；用户明确不需要。
- **把 PR 当主键（`PR#150:dev`）**：只覆盖 GitHub 代码工作流；研究、视频、运维、数据这些工作场没有 PR，会被漏掉。改为卡+槽位+标题。否决。
- **标题只做展示、不进 tag**：更规范，但 leader 要看懂还得再调一次工具；标题在关卡时写入、之后改动概率低，快照可接受。否决。
- **自动打 `ref:pr:150` / `kind:dev`**：内容抽象、PR 中心、会重复；自动标签只留可读的 card 标题，PR/领域用手写标签或卡查询。否决。
- **只靠卡片映射，不打标签**：卡关闭会清空 `slots`，工作结束后恰好查不到。否决。
- **不做 `tag_worker`，只靠出生标签**：标签成为只写字段，leader 不能修正过期标题或补能力标签；否决。
- **让 worker 自己打标签**：等于让执行者自评/自荐，prompt injection 也能污染名册；标签是 leader 的判断，否决。
- **只让 leader 手写标签**：一定会漏；关卡自动写 card+标题更可靠。
- **继续保留软上限 + `force`**：与“可以临时超过 50”冲突，且“到顶劝复用”与“新工作默认新建”相反。否决。

## Acceptance criteria

- 已有 50 个 worker 时 `spawn_worker` 仍成功；`force` 从工具参数与文档中消失。
- 超过 `maxWorkers` 时：dispatcher 提供 protectedIds（挂卡 ∪ 活 agent ∪ open turn ∪ retired，含用户下钻），挂卡/在跑记录不被裁；刚写 tag 的 worker 不被优先裁；退休记录不被安全线裁（GC 保留期负责）；裁剪有日志；全受保护时允许文件变大，不静默删。
- `list_workers` 最多取 50 条；`sort=recent` 首屏按活跃排序；`sort=registered` 用 cursor 连续两页不重不漏，翻页期间新 spawn 不会让第 2 页跳/重；`sort=recent` 不重复、可能跳过移动项；超过时带“还有 N 个”的提示。
- 50 行压成紧凑单行在 12k 内；超出的行/标签有提示；验收断言渲染行数 + 时间戳 + 标签提示。
- 排在第 51 位的 worker 能通过 `tag` 或 `tagPrefix` 被列出；`tagPrefix=card#42:` 不命中 `card#420:dev`；仅靠 `limit` 不行。
- 每行显示最近一条 card 标签（如 `card#42:dev 实现登录页`）；完整用 `sessionId`；目标卡不在最近一条时用 tag/tagPrefix 过滤；leader 不需要再调 `read_card` 才能看懂最近一条。
- 标题正文按 `min(30, 50 - 前缀 - 2)` 截断，空标题不留尾随空格；前缀 >50 的极端卡号跳过并 warning；第 4 次关卡时最老的 card 标签被丢掉，仍只有 3 条；重开关卡改标题只保留一条同身份标签。
- 200 字符预算：3 条 card ≤150、手写 ≤50；长槽位标题变短；单条超 50 截标题，第 4 条丢最老 card，手写超 50 拒绝新增。
- `spawn_worker({tags})` 与 `tag_worker` 同规则：`card#` 被拒、控制字符清洗、超预算拒绝，且在建会话前校验；register 失败后无卡槽、无半成品会话、无 owners/workerIds 残留，spawn 失败。
- `tag_worker` 的 add/remove 先 remove 后 add、整次原子生效；非法 add 不删除旧标签；`card#` 的 add 被拒绝、remove 允许（大小写不敏感）；跨项目写被拒绝；不改模型 route、不唤醒 worker。
- `list_workers({ sessionId })` 返回完整标签；`list_workers({ tag })` / `tagPrefix` 能找到对应 worker；`spawn_worker` 接受出生标签。
- `lastActiveAt` 在用户下钻后更新并参与排序；旧记录回落后不排到 0；写盘有节流。
- 同一次 `update_card` 改标题+关卡用最终标题；非 worker/别项目 session 跳过并记 warning；旧卡无 `projectId` 时回落到调用方项目，仍无法判定则跳过 + warning；写标签失败在 `update_card` 的 `warnings` 里可见；归档路径不补标签。
- 用户从项目树直接打开退休 worker 后，默认名册可见/退休标记被清。
- `list_cards({ kind })` 是依赖项，不在本 note 的验收内；未落地前领域检索只能手写能力标签或按卡号查卡。
- 单元测试覆盖：标题截断/清洗、身份去重、3 条 card 上限、200 字符优先级、`card#42:` 前缀边界、`update_card` 的关卡打标/归属回落、`maxWorkers` 裁剪 protectedIds（含 retired/活 agent）、`tag_worker` 的原子性/越权、出生标签同规则与 register 回滚、`sort` 分页、退休恢复、紧凑渲染预算。

## Risks

- **标题是快照**：关卡后改标题不回写，tag 里的标题会旧；card ID 前缀仍然对，读卡可看最新。概率低，接受。
- **200 字符约 600 字节**：5000 个 worker 最多多 ~3MB 登记表；本机解析多几毫秒。慢盘、多实例共享 home 时更明显。
- **50 行要塞进 12k，展示格式会变**：固定压成紧凑单行，现有逐字段多行格式的可读性要重新复核。
- **出生标签/登记写失败会让 spawn 失败并回滚**：比现在 logger-only 更严格，IO 抖动时更容易被看到；换来的是不会回执成功却没有登记记录。
- **register 失败的补偿顺序容易漏**：卡槽、present/materialize、owners/workerIds 都要反序清；漏一处就留下死槽位或半成品会话。
- **3 条 card 是短窗口**：第 4 张卡起旧标题丢失；卡库里还在，可用 `list_cards` / `read_card` 找回。
- **不自动打 PR/issue 索引**：按 PR 找人要手写 `PR#150` 或先按卡 links 找卡；这是为可读性做的取舍。
- **标题可能含敏感内容**：标签落本地登记表；不额外脱敏，按项目数据边界处理。
- **无卡的临时活覆盖不到**：`spawn_worker` 可以不带卡；这类工作只能靠 `spawn_worker({tags})` / `tag_worker` 手写工作标识。
- **不复制 `kind`**：按领域找人靠手写能力标签或 `list_cards` 的 `kind` 过滤；后者是依赖，未落地前多一步。
- **自由词表会漂移**：手写标签可能出现同义词/大小写/空格变体；自动标签保持规范形式，过滤只能做到大小写不敏感。
- **`lastActiveAt` 节流会丢几秒活性**：崩溃/强杀时最后几秒不落盘；只影响排序与 GC 判据，不影响续聊。
- **5000 是全局安全线**：全受保护时文件可以超过 5000，每次更新仍整表读写；慢盘、多实例共享 home 时会更明显。退休记录受安全线保护，GC 前会累积；保留期与清理由 GC 负责。
- **安全线会裁旧 tag 记录**：写 tag 会 touch `lastActiveAt`，但很久没动的记录仍可能被裁；card 标题窗口之外的旧 tag 本来也会丢，安全线只是另一条淘汰路径。
- **手动归档仍会删记录与标签**：现有归档路径会移除登记记录；`detachSession` 清 `slots` 时也不触发关卡打标，这条路径的链接会丢。
- **删 `force` 是工具契约变更**：`LEADER.md`、项目 skill、usage 与现有测试要同一批改，漏改会让 leader 继续传一个不存在的参数。
- **`tag_worker` 是新的 leader 工具**：工具面多一件；worker 自打标签必须拒绝，否则名册会被自评/注入污染。
