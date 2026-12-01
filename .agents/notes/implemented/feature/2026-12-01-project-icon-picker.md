# Agent Note: 项目行首图标可自定义

Status: implemented

## Problem

项目行首一直固定用宿主 `apps-add-outline`。项目一多，所有行首完全同形，只能靠项目名区分；用户想在左栏快速认出「哪个是哪个项目」时没有可用的视觉锚点。

## Decision

- **图标是项目记录的可选字段**：`icon: { kind: 'glyph' | 'emoji', value }`，缺省即默认字形。清掉自定义图标时把字段写成 `undefined`，落盘记录里不留冗余字段。
- **只支持两类形态**：宿主线稿字形，或单个 emoji。字形清单在 `src/shared/project-icons.js`，路径数据拆到 `src/client/project-icon-glyphs.js`，由单测比对；emoji 要求恰好一个字形簇（`Intl.Segmenter`），并且真的带图形表现，单个数字/字母不算。
- **校验两端共用一份**：`src/shared/project-icons.js` 的 `normalizeProjectIcon` 同时被宿主写通道与浏览器浮层调用。界面先拦一次只是即时反馈，写入边界仍在宿主侧。
- **入口在项目行「更多」菜单**：菜单项「更改图标」打开选择浮层；点选只改草稿，点「保存」才落盘，避免挑图标时每点一次写一次。
- **浮层是紧凑的 12 列图标库**：标题、图标 / Emoji 切换与关闭同一行，69 个 32px 方格，无搜索、无大预览；选中态只留一块浅灰底。Emoji 页保留 48 个快捷项和一个纯手动输入框：快捷项与图标库同为 12 列、铺满 4 行；输入框初始为空，选择快捷项不回填；输入框前不放预览。外壳复用 `modal-shell.js`（与宿主 Modal 同源），材质、圆角、选中色全走 `--dsw-*` 变量。
- **项目行与会话标签栏共用同一渲染**：标签栏的 leader 标签也读 `project.icon`，只改左栏会让两处显示不一致。
- **渲染前做读取归一**：未知字形、坏形状与旧版本写入都退回默认字形，不让一条坏记录把整个项目区块渲染失败；项目列表刷新比较里包含 `icon`，否则改完图标要等下一次轮询才生效。
- **不加图片上传**：图标以纯文本存进 `projects.json`，没有文件、没有额外路由，跨端同步就是项目记录本身。

## Alternatives considered

- **上传本地图片**：更自由，但要把图片存到哪里、怎么鉴权、怎么控制体积一并解决；项目注册表会被撑大，跨端一致性也变差。第一版只收文本，代价是做不到任意图形。
- **固定一组内置图标，不开放 emoji**：最可控，但用户说的「自定义」就只剩有限选择；emoji 输入不引入存储成本，覆盖面更大。
- **点选即保存，不设「保存」按钮**：少一步，但挑图标时会连续落盘，且误点后没有取消路径；草稿 + 保存更稳。
- **给每个项目自动生成一个字符/颜色**：不需要用户操作，但无法表达项目语义，也不满足「自己选」。
- **把图标写进 dsh 工作区或会话头**：宿主没有自由元数据槽，且项目不等于工作区；仍然落在项目记录里最直接。

## Consequences

- 内置字形与宿主 `ui-primitives` 的图标数据继续耦合；新增字形要同时补 `src/shared/project-icons.js`、`src/client/project-icon-glyphs.js`、名字表与 8 种语言的 locale，单测与 locale 门禁会拦住漏改。
- emoji 的显示形态随系统字体与平台，跨机器可能不同；这是不做图片上传的代价。
- 浮层与项目行都只多一个可选字段，项目注册表体积增长约为每个项目几十字节。
- 收益：每个项目终于有一个稳定的视觉标识，左栏项目多时不必只靠名字找。

## Testing

`tests/project-icons.test.js` 覆盖两类图标的归一、拒绝路径、路径数据与名字表 / locale 的一致性；`tests/projects-store.test.js` 覆盖写入与清除；`tests/projects-service.test.js`、`tests/projects-remote.test.js` 覆盖写通道；`tests/project-panel.test.js` 覆盖菜单入口、刷新比较与项目行/标签栏的渲染接线。浏览器行为由 `tests/e2e/project-icon.e2e.js` 覆盖：改 emoji → 内置字形 → 恢复默认，并读 `projects.json` 验证落盘。
