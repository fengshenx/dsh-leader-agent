# Agent Note: 单测等待异步链改用条件轮询

Status: implemented

## Problem

`tests/slot-retain.test.js` 用固定 25ms 等「未知会话重试三次」的定时器链。正常约 2ms 跑完，但整套测试并发、机器被压满时，`setTimeout` 会被推迟，25ms 内只跑到第二次，断言拿到 `['s1','s1']` 而不是 `['s1','s1','s1']`。这不是产品回归，却让 `npm run check` 看起来随机失败，和 #196 的 e2e 固定等待、#236 的负载敏感预算属于同一类问题。

## Decision

- 正向等待改成轮询到条件成立（`until`，秒级上限）；轮询只保证「至少到了」，随后仍断言精确次数（或 `timers.size` 归零），这样「多跑一次」不会被条件本身掩盖。
- 只改「等某个异步事件发生」的等待。取消/销毁后的反证窗口没有「不会再发生」的可观察事件，仍按时间观察；但先等 `retention.timers` 归零，再等 200ms（`retryDelayMs=1` 的 200 倍）。这样取消逻辑若丢失，定时器会在窗口内跑完整条重试链；若慢到 2s 都没跑，`until` 超时红，不会假绿。
- 顺带把同类的正向前置等待改掉：`e2e-mock-stop` 等 TCP 连接改为轮询 socket 状态；win32 worktree 用例等子进程固定 cwd 改为子进程 `ready` 握手。e2e 的防抖窗口、dispatch 的重试节拍、假件里的假延迟都保留。

## Alternatives considered

- **只把 25ms 调大而不等 `timers` 归零**：仍可能把「定时器被推迟」当成「已经取消」；先等归零再观察 200ms，能把还没跑和已经跑完分开。
- **每个用例手写 while 循环**：重复且容易漏掉超时；统一 `until` 让超时行为一致。
- **给所有等待换 fake timers**：会把真实定时器链换成受控时钟，改动面大，且反证窗口仍需要真实时间语义。
- **把 e2e 的防抖等待也一并改成条件**：防抖测的就是「窗口内不写」，没有可替代的事件；改成轮询会失去被测行为。

## Consequences

- check 不再因定时器被调度器推迟而红；失败会明确报「等待条件超时」或精确次数断言。
- 反证窗口各占 200ms，但它们本来就是时间行为；窗口前的 `timers` 归零检查让「取消逻辑丢失」仍能被抓住。
- 保留的固定等待有明确理由：dispatch 的 500ms 节拍/重试上限、leader-wiring 的「不该写卡」反证、worker-stall 的 dispose 后不再扫描、worker-sessions 的并发假延迟、e2e settings 的 600ms 防抖、e2e-harness 的迟到拒绝；0ms 的 `flush` 是让出事件循环，不是等一个时长。

## Testing

- `tests/slot-retain.test.js` 20/20；`until` 条件改成立即返回后，重试三条正向用例变红（`['s1']` vs 三连）。
- 删掉 `sync()` 的 cancel 循环后：旧 25ms 反证红（27.3ms，`['s1','s1','s1','s1']` vs `['s1']`），新 200ms 反证也红（210.0ms）；恢复后 20/20。旧窗口这次只是碰巧够长，不因此保留。
- `node --test tests/e2e-mock-stop.test.js` 2/2。
- win32 ready 等待有 10s 上限；超时/早退错误带 stdout/stderr 片段，样例：`等待 cwd holder ready 超时（0ms）；stdout="部分输出" stderr="启动失败"`。
- `npm run check` 高负载（10 核，load 174.70→298.52，另加 24 个 CPU burner）连续 3 次 exit 0（1578 pass / 17 skip）。
- `grep -n "setTimeout(resolve" tests/` 的保留项按用途分组：反证窗口、重试/轮询节拍、假件延迟、0ms 让出事件循环、e2e 防抖；详见 PR 说明。
