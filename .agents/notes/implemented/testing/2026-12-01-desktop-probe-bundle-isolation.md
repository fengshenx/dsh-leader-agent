# Agent Note: 假 .app 每次用唯一 bundle id 隔离 LaunchServices

Status: implemented

## Problem

`desktop-remove.integration.test.js` 的假 `.app` 固定用 `local.dsh.probe-start`。LaunchServices 按 bundle id 识别应用：**残留登记、未退实例、并发检查都可能共用同一个应用身份**；`open --env` 于是可能返回 `was already running` 并丢掉 `DSH_HOME`，`desktop.mjs` 按 fail-loud 退出 1。失败与被测的数据根逻辑无关，只在同机资源竞争时偶发。

本机 `lsregister -dump` 能看到同一 id 的多条失效临时路径，但旧用例单跑仍可绿：残留登记不是「必然变红」的已证实条件，不能把它写成唯一主因；隔离的目标是去掉共享身份，不依赖具体触发顺序。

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

- 每个实际启动的假 app 用唯一 id；用例清理阶段 best-effort 注销自己的 bundle 路径，失败只告警，不改变测试结论。
- 只清本次造的那份，历史/并发/其它测试的 LaunchServices 登记不碰；系统数据库里已有的旧 fixed id 登记不会被本测试清理。
- 每次启动多造一个很小的 `.app`；macOS 集成用例多几毫秒，探针/启动预算不变。
- Windows 路径未改；生产 `desktop.mjs` 行为未改。
- 注销是 best-effort：应用仍在运行或 LaunchServices 拒绝时记录诊断后放弃，不为此让测试变红。

收益：测试不再因固定 bundle id 把另一份探针误认成「已在运行」，并发 `check` 和上次残留不再打断真实启动断言。

## Testing

`tests/desktop-remove.integration.test.js` 的假 app 用例与 unique-id 回归用例；本机三组「`npm run check` + 单跑该文件」并发连续 3 轮全绿。对照旧固定 id：`lsregister` 里多条失效临时路径，`open` 明确报 `Application … was already running and so the additional environment variables could not be set.`；唯一 id 后同场景通过。清理前后 `lsregister -dump` 的 `local.dsh.probe-start` 计数 811 → 811，未再线性增长。
