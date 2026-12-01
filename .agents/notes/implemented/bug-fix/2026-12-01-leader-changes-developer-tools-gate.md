# Agent Note: leader-changes 卡片受宿主开发者工具开关控制

Status: implemented

## Problem

`leader-changes` 的全量 e2e 在 `tests/e2e/leader-changes.e2e.js:193` 等 `[data-changed-files]` 超时，页面读数 `count:0 / inDom:false`，但项目与看板都正常。宿主版本是 `dsh 0.2.2-rc.2`；`[data-changed-files]` 没有改名，选择器本身没坏。

根因是宿主给改动文件卡片加了一个偏好开关：`@deepseek-ai/dsh-client-ui-deliverables` 只有在 `ctx.configForms.developerTools.enabled` 为 true 时才渲染它；宿主 `dsh-client-ui-settings` 的说明是「Host-backed clients 在首个 accepted schema-resolved 值到达前保持开发者功能关闭；首次响应缺失或失败不会启用」。e2e 的源 profile 可能带 `ui-settings.enabled=false`（本次复现就是从源 profile 继承的偏好），空数据根本身不会产生这个值；场景没有显式打开开关，也没有等 settings 描述就绪，于是卡片从未进入 DOM。显式打开才是确定性前置，不能把「空数据根默认开启」当成前提。把 e2e 源 profile 的 `ui-settings.enabled` 临时设为 false 可以复现同一读数，确认是前置条件而不是点击竞态或 `sessions.retain`。

## Decision

在第二段实例打开项目之前，显式走一次宿主设置页：打开「账号菜单 → 设置」，找到「显示代码工作视图」开关；未开启就打开，并等 `aria-checked` 变为 true，关闭设置后再跑 leader 轮次。卡片断言保持原样：仍等 `[data-changed-files]` 以 `attached` 挂上，再断言 leader 隐藏、普通会话可见、主面板标记落点。

不更新选择器，也不改宿主；这是 e2e 场景的前置条件。

## Alternatives considered

- **只调大等待**：卡片由布尔开关控制，开关为 false 时等多久都不会渲染；会拖长失败时间并掩盖根因。
- **失败后重发一轮**：同样受开关控制，重发不能把卡片变出来。
- **直接跳过场景**：会丢掉「leader 隐藏改动卡片」的唯一 e2e 覆盖。
- **只靠宿主配置默认值**：宿主说明明确「首个 accepted 值到达前保持关闭」，默认值不是可依赖的渲染前置；显式打开才可重复。

## Consequences

- e2e 第二段多一次设置页开关操作；开关已开时只读并关闭，成本很小。
- 依赖宿主文案「显示代码工作视图」与 `role=switch`；宿主改文案会让场景失败并暴露耦合，而不是静默绿。
- 不改产品代码、`src/`、宿主或选择器；`data-changed-files` 的宿主实现细节仍是已知耦合。
- 收益：`leader-changes` 从「依赖宿主默认偏好」变成显式搭场景，恢复了稳定的 21/21 全量。

## Testing

- 修复前，用临时源 profile 设 `ui-settings.enabled=false`：`leader-changes` 在 50.7s 超时，`{"count":0,"inDom":false}`，与 issue 现场一致。
- 同一临时源 profile 加本修复后单跑：19.2s PASS。
- 默认源 profile 单跑：17.4s PASS；修复前默认全量 21/21 也通过，说明这是条件性前置，不是所有机器都必现。
- 全量 `npm run e2e:report`：21/21 PASS（当前 `tests/e2e` 有 21 个场景文件）。
