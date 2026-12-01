# Agent Note: 假 .app 每次用唯一 bundle id 隔离 LaunchServices

Status: implemented

## Problem

`desktop-remove.integration.test.js` 的假 `.app` 固定用 `local.dsh.probe-start`。LaunchServices 按 bundle id 识别应用：探针 app、真实启动、并发的另一份 `check`、以及临时目录已删后残留的注册，都会被认成同一个应用；`open --env` 于是返回 `was already running` 并丢掉 `DSH_HOME`，`desktop.mjs` 按 fail-loud 退出 1。失败与被测的数据根逻辑无关，只在同机资源竞争时偶发；`lsregister -dump` 可见同一 id 的多条失效临时路径。

## Decision

- 每次 `writeFakeApp()` 生成唯一 bundle id、唯一 `.app` 路径和唯一可执行文件名（UUID 后缀）；探针、dev、prod、再跑 dev 各自拿一份新 app。
- 不改 `scripts/desktop.mjs` 的 `openMacApp()`：stderr 非空继续 fail-loud，那是真实用户会遇到的错误形态。
- 不加重试、不加全局锁：唯一 id 已把「谁和谁撞」消掉；残留的旧 LaunchServices 登记只影响旧 id，不影响本次运行。

## Alternatives considered

- **只加全局互斥锁**：能挡住并发 `check`，挡不住同一用例内探针与真实 app、以及上次残留的注册；而且锁会让测试串行化。
- **检测到 already running 后清残留并重试**：重试会把资源竞争改成偶发；清理 LaunchServices 注册既慢又跨进程，仍需唯一 id 才不会误删别人的登记。
- **容忍 `open` 的 stderr**：会把真实用户「应用已在运行、`--env` 丢失」的 fail-loud 静默掉；不能用测试方便换生产行为。
- **只换 bundle 路径不换 id**：LaunchServices 仍按 id 识别，路径不同也会判成同一应用；必须 id 唯一。
- **只加长等待**：应用没收到正确 `DSH_HOME` 再等也不会写对数据，根因不是慢。

## Consequences

- 每个假 app 在 LaunchServices 留一条唯一登记；临时路径删除后旧登记可能还在，但不会再和新的唯一 id 碰撞。
- 每次启动多造一个很小的 `.app`；macOS 集成用例多几毫秒，探针/启动预算不变。
- Windows 路径未改；生产 `desktop.mjs` 行为未改。
- 代价是 LaunchServices 里会积累过期唯一登记，本测试不负责清理系统数据库；这比误撞生产/并发安全。

收益：测试不再因固定 bundle id 把另一份探针误认成「已在运行」，并发 `check` 和上次残留不再打断真实启动断言。

## Testing

`tests/desktop-remove.integration.test.js` 的假 app 用例与 unique-id 回归用例；本机三组「`npm run check` + 单跑该文件」并发连续 3 轮全绿，`check` 1583 pass / 17 skip。对照旧固定 id：`lsregister` 里多条失效临时路径，`open` 明确报 `Application … was already running and so the additional environment variables could not be set.`；唯一 id 后同场景通过。
