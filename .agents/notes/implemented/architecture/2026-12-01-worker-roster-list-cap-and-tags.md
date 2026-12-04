# Agent Note: worker 名册：输出上限、工作标签与安全线

Status: implemented

## Problem

worker 是常驻根会话，派工登记表按项目记录续聊与归属。原来的规则是每个项目未归档 worker 上限 50，到顶时 `spawn_worker` 拒绝并劝复用，传 `force` 可绕过。这与实际工作方式冲突：

- 新工作一般该用干净上下文的新 worker，只有与已有工作相关时才唤醒旧 worker；软上限把“新建”当异常。
- 工作单元与 worker 的关联在关卡时丢失：`卡 → slots → sessionId` 在卡标 done/archived 时清空，PR 合并后恰好查不到“谁做的”。
- 没人想真的归档：归档会从项目树/官方列表摘掉会话，按最久未用自动归档还会淘汰下次想唤醒的 worker。

同时，活性只记派工与回报，不记用户下钻；登记表 500 条上限按登记时间静默裁记录，可能裁掉挂着 active 卡的 worker。

## Decision

- **50 降级为 `list_workers` 的输出上限**：默认 20、最大 50；`spawn_worker` 不再按数量拦截，`force` 删除。worker 可以超过 50 个。
- **登记表安全线**：`maxWorkers` 提到 5000，是全局安全裁剪目标，不是产品上限。裁剪由 dispatcher 计算 `protectedIds`（挂 active 卡 ∪ 有活 agent ∪ 有 open turn（含用户下钻） ∪ 有 `retiredAt`），登记时再把本次新 `childId` 补进保护集，避免新记录成为唯一候选被自己裁掉；卡绑定走 `cardBindingsResolver`，只提供 `listCardBindings` 的装配同样受保护。保护集合任一来源读失败时 `skipTrim`（fail closed），不把空集当「没有保护对象」；只裁最久未活跃且不受保护的记录并打日志，全受保护时宁可不裁并告警。
- **标签是 leader 的字段**：登记表记录 `tags: string[]`。自动标签最多保留 3 条工作记录（预算不足更少），格式 `card#<卡号>:<槽位> <标题>`；标题正文按 `min(30, 50 - 前缀 - 2)` 截断并补 `…`，长槽位标题自动变短；前缀本身 >50 的极端卡号跳过并 warning。同身份按 `card#<n>:<slot>` 替换标题，不按整串比较。
- **不做自动 `kind:` / `ref:`**：`kind` 是卡片属性，复制到 worker 会重复、会过期；PR/issue 用可读的 `PR#150`/`issue#7` 手写，或先按卡号查卡。领域检索依赖 `list_cards({ kind })`（依赖项，不在本实现里）。
- **手写标签**：`spawn_worker({ tags })` 与 `update_worker({ name, add, remove })` 走同一套 normalize/validate（名字只改登记表与 live 标题，不为改名唤醒冷 worker）；`card#` 的 add 拒绝（用 sanitize 前的原始文本做 NFKC + 去 Cf 判定，避免 FEFF/word joiner 绕过；合法 `release#3`/全角版本保留原文）、remove 允许；单条 ≤30 字符、手写合计 ≤50；超限报错并保留原标签。`update_worker` 是 leader-only、不唤醒 worker，并校验 `parentSessionId` 归属。
- **预算与截断同口径**：整个标签数组 ≤200 字形簇、UTF-8 ≤600 字节；单条 card ≤50、手写单条 ≤30、手写合计 ≤50 都按字形簇计。`charLength` 与 `truncateChars` 共用 `Intl.Segmenter`，缺 Segmenter 时两者一起回落到码点——同一段家庭 emoji 在支持与不支持 Segmenter 的运行时占用的预算不同（前者 1 个字形簇，后者按码点算），这是回落口径的已知差异；字节上限始终按 UTF-8 兜底。`formatCardTag` 的前缀长度、标题预算与截断都按同一字素簇口径计算，并按 UTF-8 600 字节再裁标题；`applyCardTag` 对自动路径同样检查总量，超出时先挤旧 card 标签，连新标签都放不下则抛错，由 `tagClosedCard` 转成 warning；`addCardTag` 不再是绕过口。写 tag 同时 touch `lastActiveAt`，避免刚写的映射被安全线优先裁掉。
- **名字规范化**：`normalizeWorkerName` 是唯一入口，`spawn_worker` / `message_worker.rename` / `update_worker` 三处共用。规则：先对原文拒绝换行/回车及其余 C0/C1、U+2028/U+2029（trim 会吃掉首尾这类字符，必须先查），再 trim；tab 与 ASCII 空格、NBSP、U+2000–U+200A、U+202F、U+205F、U+3000 统一折叠成单个 ASCII 空格；空名拒绝；最长 40 字形簇。40 与标签预算同口径，理由是全名会进名册单行、完成通知、巡查与关卡 warning；不在这里挡住控制字符，多行名字会破坏这些格式。超长选择拒绝而不是截断，避免回执/日志里的名字与登记表不一致。
- **只改名不动生命周期**：`updateWorker` 只有 add/remove 非空才 touch `lastActiveAt`、才清 `retiredAt`；`rename` 本来只改名字。`message_worker.rename` 的改名步骤也走 `rename`，它随消息带来的活性由正常的 `markUsed` 负责，不额外制造改名副作用。巡查提醒按 sessionId 读登记表当前名字，取不到才回落 spawn 时的旧名；`owners` 兜底记录同步改名。
- **重名**：不禁止重名；`tagClosedCard` 的 warning 写成「名字（sessionId）」，同名 worker 也能定位。旧 `tag_worker` 已删除并由工具表用例锁住，不会静默落到 `update_worker`。
- **关卡自动打标**：`update_card` 关闭卡（done/archived）时，用更新前的 `slots` 与最终标题给每个绑定槽位写 card 标签；只给登记表里、且 `parentSessionId` 属于该卡项目 leader 的 worker 打标。非 worker/别项目 session 跳过并 warning；写失败只记 `update_card` 的 `warnings`，不阻断关卡。`detachSession` 归档路径不触发关卡打标。
- **名册与翻页**：`list_workers` 支持 `tag`/`tagPrefix`/`sessionId`/`sort`/`cursor`/`includeRetired`；每行紧凑单行，受 12k 上限约束；每行显示完整标签数组（最新在前），不再按行内字符预算截断。`sort=registered` 用 keyset cursor 承诺连续两页不重不漏；`sort=recent` 不重复但可能跳过移动项。renderer 返回 `{ text, shown, nextCursor }`，不再改写传入的 roster；12k 截断按实际 `shown` 重算 `nextCursor`，不能沿用整页 limit 的位置。
- **活性与冷恢复**：`lastActiveAt` 在内存累计、按会话最多每 5 秒 flush，旧记录回落到 `lastUsedAt`/`registeredAt`；排序仍用 `max(lastUsedAt, lastActiveAt)`，但名册行只显示 `lastActiveAt`（不显示 `lastUsedAt` 与模型来源），并显示 `cold`；名册尾部不再附「在跑」口径。任何恢复/活 agent 出现都清 `retiredAt`。
- **派工失败回滚**：出生标签在建会话前校验；登记失败按反向顺序清卡槽、撤销/推迟 present、dispose、清 owners/workerIds，不能让 spawn 回执成功却没有登记。
- **GC 边界**：退休而非删除，`includeRetired` 找回；退休记录由 GC 的保留期清理，不由安全线裁。

## Alternatives considered

- **硬上限 50 + 自动归档最久未用**：会淘汰下次想唤醒的 worker；归档是用户可见的持久状态；还要排除在跑/挂卡/用户正在聊的 worker。否决。
- **加一个归档工具**：同上；用户明确不需要。
- **把 PR 当主键（`PR#150:dev`）**：只覆盖 GitHub 代码工作流；研究、视频、运维、数据没有 PR，会被漏掉。改为卡+槽位+标题。否决。
- **标题只做展示、不进 tag**：更规范，但 leader 要看懂还得再调一次工具；标题在关卡时写入、改动概率低，快照可接受。否决。
- **自动打 `ref:pr:150` / `kind:dev`**：内容抽象、PR 中心、会重复；自动标签只留可读的 card 标题。否决。
- **不做 `update_worker`，只靠出生标签**：标签成为只写字段，leader 不能修正过期标题或补能力标签。否决。
- **让 worker 自己打标签**：等于让执行者自评/自荐，prompt injection 也能污染名册。否决。
- **继续保留软上限 + `force`**：与“允许超过 50”冲突，且“到顶劝复用”与“新工作默认新建”相反。否决。

## Consequences

- **50 不再保护资源**：worker 可以持续增长；GC 落地前登记表只受 5000 安全线约束，全受保护时文件会变大。
- **标签是短窗口**：最多留 3 张卡（预算不足更少）；第 4 张起旧标题丢失，卡库里还能用 `list_cards`/`read_card` 找回。标题是关卡快照，改名不回写，card 号+槽位前缀仍然对。
- **200 字符约 600 字节**：5000 个 worker 最多多约 3MB 登记表；本机解析多几毫秒，慢盘/多实例共享 home 时更明显。
- **不自动打 PR/issue 索引**：按 PR 找人要手写 `PR#150` 或先按卡 links 找卡。
- **无卡的临时活覆盖不到**：`spawn_worker` 可以不带卡，这类工作只能靠手写标签。
- **`lastActiveAt` 节流丢几秒**：崩溃/强杀时最后几秒不落盘，只影响排序与 GC 判据。
- **手动归档仍会删记录与标签**：归档路径移除登记记录，`detachSession` 清 `slots` 时也不触发关卡打标。
- **`update_worker` 是新的 leader 工具**：工具面多一件；名字/标签都是 leader 的属性，worker 不能自改。
- 收益：新工作可以放心新建，相关工作时能按卡/标签找回旧 worker；名册输出有上限，关卡的映射不再在卡关闭时无声消失。

## Testing

`tests/worker-name.test.js` 覆盖名字规范化规则（含 NBSP/全角空格/tab 折叠与 dev-login 原样），`tests/worker-name-entries.test.js` 锁住三个入口共用；`tests/worker-tags.test.js` 覆盖规范化/标题公式/身份去重/预算、ZWJ 字素簇截断、家庭 emoji/旗帜/肤色的 `charLength`/`formatCardTag` 上限、单条/三条字节预算、FEFF/U+2060 变体与 Segmenter 缺失回落；`tests/worker-registry.test.js` 覆盖 tags、`lastActiveAt`、只改名不动生命周期、卡标签预算上限、安全线 protectedIds；`tests/dispatch.test.js` 覆盖 50 以上继续新建、spawn/update_worker 同规则、tag/prefix/sessionId/cursor、登记失败回滚、用户下钻活性、新记录不裁、保护集合 fail closed、只给 listCardBindings 的卡保护与 12k 页边界；`tests/list-workers.test.js` 覆盖紧凑渲染、12k 截断（含 50 行 × 6 长标签 shown=37/cursor）、退休行内标记、在跑口径与 `{ text, shown, nextCursor }` 返回结构；`tests/dispatch.test.js` 另走真实 `dispatcher.listWorkers → list_workers` 验证 `includeRetired` 行内「已退休」与默认路径不列退休行；`tests/cards-tools.test.js` 覆盖关卡打标、最终标题、非 worker/别项目跳过、`tagClosedCard` 字节预算写入失败 warning；`tests/worker-registry.test.js` 覆盖 `addCardTag` 直接路径的字节拒绝；`tests/update-worker-tool.test.js` 覆盖工具契约。关键读数：`maxWorkers:2` 加两条受保护旧记录时新 worker 仍在登记表；保护集合读失败时不裁任何记录；60 条 / limit 50 / 长卡标题下本页最后 `worker-49`、下一页第一条 `worker-48`；60 条 / limit 15 翻 4 页共 60 unique；`formatCardTag` 的家庭 emoji/旗帜/肤色标签 `charLength` 均 ≤50。
