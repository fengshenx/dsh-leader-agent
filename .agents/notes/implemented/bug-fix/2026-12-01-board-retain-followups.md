# Agent Note: 看板槽位保留失败可见与无 createdBy 用例

Status: implemented

## Problem

`SlotRetention` 在 #238 里改成单条槽位失败不抛进 React，但 `board.js` 创建实例时没有传 `onError`，默认只剩 `console.warn`。生产路径上保留失败只表现为空心圈和「状态未知」，原因既不进面板，也无法从看板状态查出。另有两个收尾：没有 board 级用例覆盖「无 `createdBy` + 根会话」；升级后宿主内存里的旧子代理地址仍需重启才能清掉，用户文档没有说明。

## Decision

- **失败出口放在看板自身**：`BoardPanel` 把 `SlotRetention` 的 `onError` 接到两处——`console.error` 和看板内的 `retainErrors` 状态。状态条以 `role="status"` 显示原始原因，同时写到根节点的 `data-retain-errors`，便于人工/自动化查；`onError` 仍不抛，单槽位失败不卸载整块看板。槽位重新读到状态或被撤掉时清掉旧错误，避免错误条长期停留在已恢复的槽位上。
- **`onError` 补 sessionId**：回调签名变成 `(message, sessionId)`，看板才能按槽位去重和清理；原调用方只取 message，兼容。
- **看板取会话 id 提成纯函数**：`neededSlotSessionIds(cards)` 只读 `slotBindingsOf` 的裸 `sessionId`，不读 `createdBy`；`board.js` 用它生成保留集合。新增 `tests/board-retain-followups.test.js`，造一张没有 `createdBy` 的卡，走保留、`mergeSessionState` 与 `slotViewsForCard`，钉住槽位仍是 running。
- **升级文档**：在 `docs/limitations.md` 的客户端耦合段补一条「热更不清宿主内存的旧子代理地址，升级后仍需重启一次 App/dsh；重启前旧槽位可能仍报 `subagent/unauthorized`，之后不再产生新地址」。同段压缩了九条冗余表述，文件从 2322 增至 2323 / 2440（余量 5.04%），没有抬天花板。

## Alternatives considered

- **从 `index.js` 注入宿主 logger**：最贴近现有 client logger 的出口，但要改 `src/client/index.js`，超出本卡「只动 slot-retain / board / 测试 / limitations」的边界；而且浏览器 logger 不保证有 exporter，单靠它仍不可见。
- **只把默认 `console.warn` 改成 `console.error`**：仍只在 DevTools，用户看不到，不满足「可见且可查」。
- **把原因塞进 `BoardCard` 的槽位提示**：需要改 `board-card.js` 或 locale，超出本卡范围；放看板级状态条能在不碰卡组件的前提下给出原因。
- **把 `neededSlotSessionIds` 放进 `board-projection.js`**：更贴近看板投影层，但同样超出「只动 slot-retain / board」的边界；放在保留模块旁边，测试可直接 import 且不依赖 React。
- **为看板状态条加 locale 文案**：原因本身是宿主返回的技术错误，保留原文更利于排查；固定前缀没有新增，避免为一条错误路径扩 locale 面。

## Consequences

- 看板保留失败从「无出口」变成「console + 状态条 + `data-retain-errors`」；技术原因保留原文，不翻译。
- 看板多一个 `retainErrors` 状态，失败条只影响提示，不改变卡片的保留/释放账本。
- `slot-retain` 多了对 `board-projection.slotBindingsOf` 的纯函数依赖，模块边界向看板投影靠了一步。

## Testing

- `node --test tests/slot-retain.test.js tests/board-retain-followups.test.js`：16 pass。
- 双向验证：把 `neededSlotSessionIds` 临时改成只收有 `createdBy` 的卡，board 用例 red（`actual: []` / `expected: ['root-1']`）；还原后 green。
- `npm run check` exit 0；`npm run build:client` exit 0。
- 未跑 e2e：状态条是 React 组件内渲染，本卡没有可用的 jsdom；保留失败的不抛与原因传递由单测覆盖，状态条代码靠 review 与人工。
