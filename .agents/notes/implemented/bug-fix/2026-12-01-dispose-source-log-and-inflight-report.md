# Agent Note: dispose 带来源日志与回合中断回报

Status: implemented

## Problem

worker 回合中途被销毁时，leader 只看到 `turn/end` 的「失败：被取消：disposed」。原来的三处 dispose 调用都只传会话 id：归档（`detachSession`）、插件卸载（`disposeAll`）、派工绑卡回滚，日志里分不出是谁销毁的；宿主自己的 `agent/disposed` 也只摘卡片槽位，没有留下来源。回合在飞时被销毁，`settleTurn` 永远等不到下一次 `turn/end`，任务因此静默消失。

## Decision

- 所有销毁都经过 `workerSessions`：`disposeOne` 接收来源并先打一条 `来源：<detach|unload|rollback|host|unknown>`、会话 id、`in-flight` 的日志，再执行原有 dispose。归档仍立即销毁，不改变语义。
- 来源由入口显式传入：远程摘除传 `detach`，卸载传 `unload`，绑卡回滚传 `rollback`。宿主销毁事件没有原因字段，只能记 `host` 与「宿主未提供」。
- 在飞判据用派工器的 `inflight` 记录，且要求 `summary` 尚未冻结。它是唯一直接对应「leader 派出的这一轮」的信号；`workerSessions` 的活表不表示正在跑，`turn/start` 也分不清 leader 与用户回合，stall watch 只是基于同一记录加时间阈值，不适合做即时判据。
- 在飞时，dispose 前调用 `dispatcher.notifyDisposed`：把「会话被销毁，任务中断（来源：…）」作为失败回报落盘并投给 leader，然后清掉这条在飞记录。回报落盘失败时回滚冻结字段，让后续 `turn/end` 仍能按正常路径结算；落盘成功但投递失败时留在队列补投。
- 宿主 `agent/disposed` 对仍被认作 worker 的会话记一条 `host` 日志，并在有在飞回合时走同一条中断回报。自己发起的 dispose 会先摘掉 worker 身份，避免把内部销毁重复记成宿主销毁。

## Alternatives considered

- **只给 `turn/end` 的失败文案补一句来源**：拿不到来源，且回合被销毁时根本没有 `turn/end`，解决不了「任务凭空消失」。
- **推迟到回合结束再销毁**：归档语义要求立即停掉会话与日志写入；宿主侧销毁更没有可等待的取消/延迟契约，代价不可控。本次先保证失败可见，推迟不做。
- **用 stall watch 判断在飞**：它按时间阈值告警，刚开跑的回合会被漏掉；用 `turn/start` 又会把用户自己发起的回合算进来。
- **从 `agent/disposed` 读销毁原因**：rc.2 的事件载荷只有 `agent`，没有 reason；只能标出来源为宿主、原因未知。

## Consequences

- 归档、卸载、回滚与宿主销毁都会留下可归因的日志；在飞的派工会收到一条失败回报，不再只剩「被取消：disposed」。
- 卸载 handler 返回并 await `disposeAll('unload')`；宿主若按生命周期等待异步卸载，写盘与回报能在退出前完成。宿主不能等待时仍是 best-effort：强杀 / SIGINT 的强制退出可能来不及落盘。dispatcher 在卸载时已关闭，所以中断回报会落盘等待下次启动补投。
- **残余边界**：`turn/end` 已同步冻结 `summary`、但 `emitNotification` 落盘失败后再 dispose，`hasInflight` 为 false，不会补发中断回报，只留下结算失败日志；如果会话尚未被销毁，后续 `turn/end` 仍可按原冻结内容重试，已销毁时这条记录只留在内存。
- 派工绑定回滚发生时还没有在飞记录，只记来源日志，不产生回报；宿主销毁外部会话若发生在没有派工 `inflight` 记录的用户回合里，只能记 `in-flight=false`，无法补发任务中断；宿主未提供原因时也不猜测。
- 收益：销毁来源可查，回合中的派工中断不再无声；归档仍立即停掉会话。

## Testing

- `tests/worker-sessions.test.js` 覆盖来源/在飞日志、回报早于宿主 dispose、回报失败仍继续销毁。
- `tests/projects-remote.test.js` 钉住 `detachSession` 传 `detach`；`tests/dispatch.test.js` 钉住绑卡回滚来源、在飞中断回报、双向并发只发一条、卸载落盘后重启补投、结算落盘失败窗口。
- `tests/leader-wiring.test.js` 覆盖宿主 `agent/disposed` 的 `host` 日志、在飞时投出中断回报，以及卸载 handler 等待 live worker 的 `dispose()` 完成。撤掉来源传参、in-flight 回报分支或 `record.disposed` 短路时对应用例变红。
