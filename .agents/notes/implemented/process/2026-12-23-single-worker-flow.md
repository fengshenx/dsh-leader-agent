# Agent Note: 默认流程改为一张卡一个 worker

Status: implemented

## Problem

默认槽位与模板把一张卡拆成 `dev` 与 `review` 两个 worker：实现者交付后还要另派审查者，看板与自动派工因此常驻两个执行者。用户明确要求「所有流程一个 worker 即可」：实现、自查、修复与 PR 由同一个 worker 走完，视频卡同样由一个 `video` 串完全部阶段并按 `qa.md` 自查。双角色默认带来交接与重复启动成本，而审查判据本身仍应保留。

## Decision

- `DEFAULT_SLOT_NAMES` 改为 `['dev']`，无 `SLOTS.md` 或没有合法槽位时只回落一个角色；任意自定义槽位能力不变。初始化模板的 `SLOTS.md` 只声明 `dev`，`dev` 正文补自查职责：读完整 diff、跑测试与检查、至少一条对抗探针、同步文档、双向验证、证据写进回报、发现问题自行修复并重跑。
- 看板槽位条只反映卡片真实声明的槽位与绑定：`slotStripViews` 不再为绑定的 `dev` 补空 `review` 占位、不再为 `video` 补空 `video-review` 占位，并去掉随之无用的 `labels` 参数与调用实参。槽位条不按角色推断第二个执行者。
- 根 `LEADER.md` / `SLOTS.md` 与 `init-leader-agent`、`leader-mode` 模板改为单 worker 默认流程：研发卡一个 `dev` 完成实现→自查→修复→PR，视频卡一个 `video` 串完脚本、分镜、成片、封面、发布包并按 `qa.md` 自查；leader 读真实产物验收。
- 独立审核保留为可选路径：`review` 与 `video-review` 仍是合法角色（根 `SLOTS.md` frontmatter 保留四个槽位定义），仅当用户明确要求独立审核且项目自行声明对应槽位时才另派；默认流程不派，也不默认补槽位或占位。
- 合并与清理机制不变：仍由 leader 申请看板 `update_card_action` 批准后执行。`docs/`、`README.md` 与 `README_EN.md` 同步为单 worker 口径；`scripts/doc-budgets.json` 的 `LEADER.md` 4300 与 `SLOTS.md` 6100 对齐主 checkout 未提交的初始化改动（根手册纳入了其新增的「工作目录与工作记录」与自查职责），其余文档未抬天花板。
- 相关旧笔记加部分取代指针：[初始化引导卡](../feature/2026-11-03-project-initialization-onboarding.md)的默认槽位结论、[视频任务路由与审核角色](2026-11-16-video-task-routing-and-review-slots.md)的默认双角色编制、[工作目录与工作记录](2026-12-23-init-leader-worklogs.md)的审核轮次表述。

## Alternatives considered

- **保持 `dev` + `review` 双角色默认**：审查者与实现者分离，独立性最强，但每张卡固定多一个 worker、交接与重复上下文，且用户明确要求一张卡一个 worker；独立审核仍可按需声明，故否决默认双角色。
- **默认单 worker 但保留看板 `review` 占位**：看板仍显示第二个审核位，暗示默认会另派审查者，与单 worker 流程矛盾，也保留「按角色推断槽位」的特殊逻辑；否决。
- **删除 `review` / `video-review` 槽位定义与翻译**：能彻底收窄，但项目无法再自行声明独立审核角色，且自定义槽位能力本来就在；只改为可选角色，保留能力。

## Consequences

- 默认流程没有独立审查者：同一 worker 按原审查判据自查，属于自述而非独立验证，漏检由 worker 自查质量与 leader 读产物验收承担；需要独立复核时由用户明确要求并让项目声明槽位。
- 槽位条不再出现未声明的占位，已有显式声明 `review` / `video-review` 的项目与卡片不受影响；依赖占位的 UI 断言与 e2e 需同步更新。
- 模板与文档改动面较广，但均为提示词与文档，不改运行时派工、合并与清理工具行为；`lib/client.js` 不入库，改 `src/client` 后需重新构建。

收益：一张卡默认只有一个 worker 走完全流程，看板与自动派工不再常驻第二个执行者，独立审核仍在项目显式声明且用户要求时可用。

## Testing

`tests/slots.test.js` 断言 `DEFAULT_SLOT_NAMES` 为 `['dev']`；`tests/board-projection.test.js` 断言 `slotStripViews` 不为 `dev` 补 `review`、不为 `video` 补 `video-review`；`tests/skills.test.js` 断言模板 `SLOTS.md` 只声明 `dev` 且含自查职责。双向验证：临时把默认值改回 `['dev', 'review']`、恢复补占位逻辑，对应新断言变红；还原后全绿。
