# Agent Note: 看板保留失败状态条的组件验证

Status: implemented

## Problem

PR #245 给看板加了「槽位保留失败」状态条（`role="status"` + `data-retain-errors`），但只有 `SlotRetention` / `filterRetainErrors` 的数据流单测，真实组件从未渲染验证；多条失败会逐条铺开，读屏器逐个播报；状态条把原始技术错误直接当可见文案，且出口只有 `console.error` + 状态条。

## Decision

- **选 e2e，不选人工取证。** 失败注入不需要产品钩子：把 e2e 种子完成卡的两个槽位绑到宿主不认识的会话 id，`SlotRetention` 重试三次耗尽后自然进入 `onError`；断言真实看板里状态条出现、`role="status"`、计数摘要、展开后的原因、撤槽后消失。人工截图/几何只能证明某一帧，不能长期防回归；状态条沿用既有 `.dsh-leader-agent-board-empty-hint` 样式，这次没有新增视觉层，不需要再走人工取证。
- `watchProblems` 增加可选的 `expectedConsoleErrors`：只放行本场景自己制造的、按完整前缀与会话 id 锚定的 `看板无法保留会话 … unknown session …` console.error；pageerror 仍一律失败，其它 console.error 仍失败。
- **多条失败折叠**：状态条改成 `<details>` + 计数摘要（本地化 `board.retainErrors.summary`），原因仍在展开内容里逐条列出；`data-retain-errors` 属性保留完整原因，供测试/诊断。
- **错误文案保持原始技术错误**：状态条是排障面，宿主错误原文与会话 id 是定位所需；只把新增的计数摘要走 locale，不把每条原因套本地化模板。`onError(message, sessionId)` 签名不变。
- **不接宿主 logger（判断是收益低，不是成本高）**：`onError` 的出口仍是 console.error + 状态条。客户端 `ctx.logger` 只是浏览器侧 logger，追加 prop 会改变看板 slot 的注入面，却不增加用户可见信息，也没有可持久化的宿主日志收益；不为完整性改架构。
- **`role="status"` 留在容器上**：live region 需要覆盖整条状态；闭合时 AX 树只暴露 `<summary>` 摘要，展开后才出现原因。把 role 放到 `<summary>` 上会覆盖 disclosure 的控件语义，因此保持容器角色；e2e 断言的就是容器上的 `role="status"`。

## Alternatives considered

- **人工截图 + `getBoundingClientRect()`**：成本低，但只是一次性证据，改坏渲染不会红；本次核心诉求正是「组件从来没验证过」，因此不选。
- **只显示第一条错误**：实现更短，但会把同时失败的其它槽位藏起来；计数摘要 + 展开保留全部原因。
- **逐条错误套 locale 模板**：会让宿主原文与会话 id 被模板包住，排障时还要拼回原文；保留原始 technical message，只本地化摘要。
- **把 `console.error` 接到 `ctx.logger`**：需要新增注入与组件 prop，且浏览器 logger 不能替代 DevTools 的即时可见性；收益不足。

## Consequences

- 状态条在真实宿主里有了永久回归守卫；撤掉渲染、去掉计数摘要或撤槽后不清错误，e2e 会红。
- 多失败时读屏默认只播报计数摘要，展开后才读各条原因；完整原因仍可由 `data-retain-errors` 与展开内容取得。
- `expectedConsoleErrors` 是场景级窄放行：宿主改文案或换错误形态时，放行失配会让 e2e 变红，先看这条并判断是否要更新匹配，不要放宽成整类。
- e2e 的未知槽位放在完成卡上，不改变进行中卡的 rail 槽位/路径计数；它验证的是看板保留数据流，不引入产品测试钩子。
- 仍不测样式几何（颜色、间距、折叠三角位置）；这些沿用既有样式，按本仓规则走人工视觉检查。

## Testing

- 选 A：`tests/e2e/board-cinema.e2e.js` 用两个未知槽位触发真实保留失败，断言状态条、计数摘要、`details > div` 行数 = 2、展开原因、撤槽消失；临时撤掉状态条渲染 → 场景红（实测）。
- `tests/slot-retain.test.js` 补多条失败各自过滤的数据流用例。
- `tests/e2e-problems.test.js` 单测 `watchProblems`：命中 expected 的 console.error 不进、非命中仍进、pageerror 永不进；把过滤改成「有 expected 就全放行」→ 第一条单测红（实测）。
- `npm run build:client`；`npm run check`。
