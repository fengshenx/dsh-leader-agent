# 宿主设计系统

宿主（DeepSeek Harness）Web GUI 的查表手册：令牌分层、色板与语义别名、排版阶梯、圆角与曲线、高度与阴影、焦点与滚动条，以及写本仓 client 样式时的规矩。本文只管「长什么样」；插件契约与工具面见[架构](architecture.md)，宿主做不到什么见[能力边界](capability-gaps.md)。

数值摘自装机版源码，不是推测：**`@deepseek-ai/dsh` 0.2.2-rc.5**（本机 `DSH_PROFILE=desktop`）。桌面版在 `app.asar` 里，路径前缀是 `<安装根>/node_modules/@deepseek-ai/`，原生 `ls` / `grep` 打不开，复核方法见[文末](#复核)。

## 权威来源

| 层 | 文件 | 内容 |
|---|---|---|
| 令牌总表 | `dsh-client-ui-theme/src/styles/design-platform.css` | 静态色阶、语义别名、组件专用、菜单材质、macOS 玻璃 |
| 排版与阴影 | `dsh-client-ui-theme/src/styles/gradient-shadow-text.css` | 字体阶梯、代码字号、阴影、elevation、模糊 |
| 基础 | `dsh-client-ui-theme/src/styles/base.css` | 字体栈、圆角尺度、动效、设置卡材质 |
| 局部 | 同目录 `focus.css` / `corner-shape.css` / `scrollbar.css` / `shiki.css` / `onboarding.css` | 焦点环、超级椭圆、滚动条、语法高亮、引导页 |
| 应用者 | `dsh-client-ui-layout/src/client/theme-presenter.ts` | 把主题快照写到 `html` / `body` |
| 服务与设置 | `dsh-client-ui-theme/src/client/index.ts`、`src/theme-settings.ts` | `ctx.theme`、偏好落盘、字号范围 |
| 设计意图 | `dsh-client-ui-theme/README.md`（中文 `README.zh.md`） | 为什么这么切、已知限制 |

## 分层与命名

| 层 | 前缀 | 例子 | 谁定义 |
|---|---|---|---|
| 静态色阶 | `--dsw-static-<色相>-<档位>` | `--dsw-static-blue-500` | 主题表；**明暗同值** |
| 语义别名 | `--dsw-alias-<类别>-<角色>` | `--dsw-alias-label-secondary` | 主题表；`body` 一套、`body[data-ds-dark-theme]` 一套 |
| 组件专用 | `--dsw-specific-<组件>` | `--dsw-specific-bubble` | 主题表；同样是双份 |
| 标尺类 | `--dsw-radius-*`、`--dsw-font-*`、`--dsw-elevation-*`、`--dsw-shadow-lv*` | `--dsw-radius-xl` | 主题表 |
| 运行态开关 | `--dsh-*` | `--dsh-content-font-size`、`--dsh-hairline-width`、`--dsh-scrollbar-width` | 主题在运行时写，含用户设置 |

几条要点：

- **静态色阶在两套主题下同值**——明暗差异只存在于别名层。所以「颜色写死成字面量」等于「不跟随主题」，而「引用哪个静态档」是设计决策，不是排版细节。
- 静态色阶里 `-a08` / `-a12` 这类后缀是预先算好的 alpha 版本，供 diff 底色一类的半透明填充用。
- **主题不提供间距尺度**：`--dsw-*` 里没有 spacing 档位，间距属于各组件自己的布局约定。别自造 `--dsw-space-*` 这类看着像宿主令牌、其实没人解析的名字。
- `--dsh-*` 只读不写：写它等于和用户设置或主题 presenter 抢所有权（`--dsh-hairline-width` 由主题按 DPR 发布，`--dsh-content-font-size` 一类的字号由设置落盘回写）。

## 主题与明暗

- 偏好三档：`light` / `dark` / `system`，`system` 由 `prefers-color-scheme` 解析后才落到文档，落到文档的只有解析结果。
- 三处 DOM 契约，全部由 `theme-presenter` 写：`html` 的**内联** `color-scheme`（原生滚动条、表单控件跟随）、`body[data-ds-dark-theme]` 属性（暗色令牌生效）、`html[data-ds-theme-source]`（桌面端把 `light` / `dark` / `system` 镜像给原生外观）。
- 因为 `color-scheme` 在 `html` 上，**`light-dark(亮, 暗)` 可用**，是写「同一属性的明暗差异」的首选；只有图片、canvas、第三方库主题这类非 CSS 渲染才在 JS 里分支。
- JS 侧的唯一正解是读快照：apply 层用 `ctx.theme.getTheme()` 加 `theme/change` 事件，组件层用基线的 `useTheme`；分支只判 `active.colorScheme`（`'light'` / `'dark'`），不判 `preference`（可能是 `system`），也不判主题 id。
- 快照是冻结对象：`preference`、`fontSizes`、`fontFamilies`、`active`（含 `colorScheme` 与 `tokens` 覆盖层）、`themes`、`revision`。第三方只能通过 `ctx.theme.register(definition)` 注册整套主题、`overrideTokens(source, tokens)` 叠覆盖层，覆盖值必须**同时给 light 与 dark**。
- **禁止**功能代码读写 `body[data-ds-dark-theme]` 与 `html[data-ds-theme-source]`：宿主自己的 hygiene 门禁会拒（本仓没有这道门禁，但理由相同）；它们归 presenter，抢写会让用户切主题后界面卡在旧形态。要局部换皮就重绑别名（见[在本仓怎么用](#在本仓怎么用)）。

## 颜色

### 语义别名（`--dsw-alias-*`，明 / 暗）

| 令牌 | 亮色 | 暗色 |
|---|---|---|
| `bg-base` | `rgb(255,255,255)` | `rgb(21,21,23)` |
| `bg-layer-1` / `-2` / `-3` | 三档同为 `rgb(255,255,255)` | `rgb(35,35,36)` / `rgb(44,44,46)` / `rgb(53,54,56)` |
| `bg-overlay` | `rgb(233,236,242)` | `rgb(97,102,107)` |
| `bg-mask-1` / `-2` / `-3` | 黑 24% / 12% / 48% | 黑 50% / 20% / 48% |
| `label-primary` | `rgb(15,17,21)` | `rgb(249,250,251)` |
| `label-secondary` | `rgb(97,102,107)` | `rgb(207,211,214)` |
| `label-tertiary` | `rgb(129,133,140)` | `rgb(173,178,184)` |
| `label-caption` | `rgb(173,178,184)` | `rgb(129,133,140)` |
| `label-dimmed` | `rgb(225,229,238)` | `rgb(67,69,74)` |
| `label-on-color` | 白 | 白 |
| `border-l1` / `-l2` / `-l3` / `-l4` | 黑 4% / 10% / 12% / 16% | 白 6% / 12% / 16% / 20% |
| `interactive-bg-hover` / `-active` | `rgb(38,49,72)` 6% / 10% | 白 8% / 14% |
| `state-business-primary` | `rgb(65,118,230)` | `rgb(122,170,255)` |
| `state-error-primary` | `rgb(236,19,19)` | `rgb(242,90,90)` |
| `state-warn-primary` | `rgb(245,158,11)` | `rgb(245,158,11)` |
| `state-success-primary` | `rgb(34,197,94)` | `rgb(34,197,94)` |
| `state-done-primary` | `rgb(124,58,237)` | `rgb(167,139,250)` |
| `state-idle-primary` | `rgb(212,212,212)` | `rgb(84,85,87)` |
| `link` | `rgb(65,118,230)` | `rgb(122,170,255)` |
| `card-fill` / `-hover` | `rgb(250,250,250)` / `rgb(245,245,245)` | `rgb(33,33,35)` / `rgb(41,41,41)` |
| `markdown-code-block` / `markdown-inline-code` | `rgb(249,250,251)` / `rgb(250,250,250)` | `rgb(27,27,28)` / `rgb(41,41,41)` |
| `scrollbar-bg-l1` | `rgb(229,229,229)` | `rgb(60,60,61)` |
| `toast-bg` / `tooltip-bg` | `rgb(53,54,56)` / `rgb(44,44,46)` | `rgb(67,69,74)` / `rgb(67,69,74)` |

读法：

- 亮色的 `bg-layer-1..3` 与底同白——亮色下层次靠**投影**，暗色下靠**填充**。所以别在亮色主题里只加深底色来造层次。
- **`brand-primary` 不是蓝色**：它是主按钮的墨色填充（亮色近黑 `rgb(15,17,21)`、暗色近白 `rgb(249,250,251)`）。要蓝色强调用 `state-business-primary`（与 `link` 同值）；超链接文字用 `link`。
- `state-warn-primary` 与 `state-success-primary` 明暗同值（共用静态档）；要在浅底上写字，用 `state-warn-label`（琥珀 600），别把 500 档当文字色。
- 状态语义固定：完成 / 已合并用 violet（`state-done-primary`），运行中用 warn 档，失败用 error 档，空闲用 idle 档。
- `-secondary` / `-tertiary` 变体（如 `state-warn-secondary`、`state-success-tertiary`）是浅底容器色，配 `-primary` 前景用。

### 组件专用与材质

| 令牌 | 亮色 | 暗色 | 用途 |
|---|---|---|---|
| `--dsw-specific-sidebar-fill` | `rgb(249,250,251)` | `rgb(27,27,28)` | 侧栏列与标题行 |
| `--dsw-specific-bubble` / `-highlight` | `rgb(237,243,254)` / `rgb(211,226,255)` | `rgb(44,44,46)` / `rgb(67,69,74)` | 用户消息气泡与其高亮 |
| `--dsw-menu-surface-fill` | `rgba(252,253,254,0.7)` | `rgba(48,49,54,0.64)` | 菜单材质底层，配 `backdrop-filter: var(--dsw-menu-backdrop-filter)` |
| `--dsw-specific-menu`（macOS） | `rgba(248,249,250,0.94)` | `rgba(48,49,54,0.94)` | 无 MenuSurface 底衬的浮层 |
| `--dsw-specific-menu`（非 macOS） | `rgba(252,253,254,0.7)` | `rgba(48,49,54,0.64)` | 同上 |
| `--dsw-alias-menu-group-header-fill` | `rgba(248,249,250,0.94)` | `rgba(48,49,54,0.94)` | 粘性菜单分组标题 |

菜单材质只有一条路：菜单都走基线 `Menu` / `MenuSurface`，材质由 `--dsw-menu-surface-fill` 与 `--dsw-menu-backdrop-filter`（`blur(40px) saturate(150%)`）组成，功能 CSS **不得覆盖这两个值**。macOS 的 vibrancy 例外由主题用 `html[data-platform='darwin']` 自己处理，别在组件里写平台分支去凑。

## 字体与排版

字体栈在 `base.css`：正文 `-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', …`；代码 `'SF Mono', 'JetBrains Mono', 'Fira Code', Consolas, 'Liberation Mono', Menlo, Courier, 'PingFang SC', 'Microsoft YaHei'`（故意不带裸 `monospace`，否则 Windows 的中文回落到 SimSun）。品牌字 `--dsw-font-family-brand` 是本地打包的 Montserrat（300/400/500），只给品牌文案，普通界面不用。

合成变量只有两个：`--dsw-font-family`（正文栈）、`--ds-font-family-code`（代码栈，注意**没有** `dsw-` 前缀）。用户设置的字体列表排在各自内置栈之前。

### 用户字号（三个角色）

| 角色 | `body` 变量 | 范围 | 默认 | 影响 |
|---|---|---|---|---|
| 正文 | `--dsh-content-font-size` | 10–22 | 14 | 对话正文与标题、输入框草稿、卡片标题正文 |
| 代码 | `--dsh-code-font-size` | 10–16 | 11 | 代码块；行内代码比它大 1px |
| 终端 | `--dsh-terminal-font-size` | 10–20 | 13 | 侧栏终端格子 |

派生量（`gradient-shadow-text.css` 自己算，消费方直接用）：

- `--dsh-content-font-delta` = 设置值 − 14px；自定义固定字号要按同一增量平移，写 `calc(<基准> + var(--dsh-content-font-delta))`。
- `--dsh-content-font-size-secondary`：设置值 −1（≤14 时）或 −2（>14 时），默认 13px；表格与流程行的次级字号跟着它走。
- `--dsh-code-font-delta` = 代码设置值 − 11px。

### 排版阶梯（默认字号下的实际值）

| 令牌 | 大小 / 行高 | 字重 | 说明 |
|---|---|---|---|
| `--dsw-font-markdown-h1` | 21 / 30 | 700 | 标题按 `--dsh-content-font-delta` 整体平移 |
| `--dsw-font-markdown-h2` | 19 / 28 | 700 | |
| `--dsw-font-markdown-h3` | 18 / 26 | 700 | |
| `--dsw-font-markdown-h4` | 14 / 24 | 600 | H4 起与正文同大小 |
| `--dsw-font-markdown-base` | 14 / 24 | 400 | 正文（`-strong` 600，`-italic` 斜体） |
| `--dsw-font-markdown-table` / `-head` | 13 / 22 | 400 / 500 | 表格吃 secondary 档 |
| `--dsw-font-markdown-small` | 12 / 20 | 400 | 固定大小，不跟随设置 |
| `--dsw-font-markdown-code` | 12 / 19 | 400 | 行内代码 |
| `--dsw-font-markdown-code-block` / `-small` | 11 / 19、11 / 16 | 400 | 代码块与工具行小号 |
| `--dsw-font-xl-24` | 24 / 32 | 600 | 以下为固定界面档，不跟随用户字号 |
| `--dsw-font-l-20` | 20 / 28 | 500 | |
| `--dsw-font-m-18` | **16 / 28** | 500 | 名字里的 18 不是字号 |
| `--dsw-font-base-16` / `--dsw-font-base-strong-16` | 16 / 24 | 400 / 500 | |
| `--dsw-font-s-14` / `--dsw-font-s-strong-14` | 14 / 22 | 400 / 500 | |
| `--dsw-font-xs-13` / `--dsw-font-xs-strong-13` | 13 / 20 | 400 / 500 | |
| `--dsw-font-xxs-12` / `--dsw-font-xxs-strong-12` | 12 / 18 | 400 / 500 | |
| `--dsw-font-xxxs-11` / `--dsw-font-xxxs-strong-11` | 11 / 14 | 400 / 500 | 最小档，只给密度极高的标签 |

strong 档的完整名是 `<scale>-strong-<size>`，不是把 `-strong` 接在 `<scale>-<size>` 后面；上表第二项可直接复制。

每个字体角色都导出六件套：简写 + `-font-family` / `-font-weight` / `-line-height` / `-font-size` / `-font-style`。组件 CSS 用简写，需要单独覆盖某一项时拆件取；**字号必须与行高配对使用**，不要只改其中一个。

## 圆角与曲线

### 令牌值（`base.css`，可机械核对）

| 令牌 | 值 |
|---|---|
| `--dsw-radius-xs` | 4px |
| `--dsw-radius-sm` | 8px |
| `--dsw-radius-md` | 12px |
| `--dsw-radius-lg` | 16px |
| `--dsw-radius-xl` | 20px |
| `--dsw-radius-panel` | 28px |

### 呈现约定（宿主样式规范，人工核对）

H 指含边框的外部高度（CSS px）。

| 档 | 高度 H / 典型用途 |
|---|---|
| `xs`（4px） | H<20 的小细节：键帽、行内代码、微型控件 |
| `sm`（8px） | H20–28 的紧凑控件：小按钮、紧凑图标按钮、紧凑菜单项 |
| `md`（12px） | H32–40 的标准控件与单行 cell：按钮、输入框、选择器、导航行 |
| `lg`（16px） | 大控件与分组内容：大按钮、多行 cell、代码块、diff 与预览卡、嵌套表单组 |
| `xl`（20px） | 独立内容卡片：设置卡、消息气泡、引导入口卡 |
| `panel`（28px） | 主容器：对话输入框、对话框、主面板、悬浮面板 |

- 曲线是**超级椭圆**：`@supports (corner-shape: superellipse(1.5))` 下全局给所有元素及 `::before` / `::after` 设 `--dsw-corner-shape`，圆角比圆弧更「方」一点；不支持的引擎回落到普通圆弧。`corner-shape` 不继承，所以主题用通配选择器铺。
- **全圆必须配对**：`border-radius: 50%`、`100%` 或胶囊半径要同时写 `corner-shape: round`，否则超级椭圆把圆压成方、把胶囊两端削平。滚动条拇指就是 `999px` + `round` 的标准写法。
- **呈现约定示例（人工核对）**：嵌套内缩遵循同心圆弧，内层 R = max(0, 外层 R − 内缩距离)（外层 16、内缩 4 → 内层 12）。菜单外层 R16 + 4px 内边距 + R12 菜单项；分段控件同样外层 R12/R16、内缩 4、分段 R8/R12。
- **呈现约定示例（人工核对）**：设置卡材质是一组固定三件：`border-radius: var(--dsw-radius-xl)`、`border: 0.5px solid var(--dsw-alias-settings-card-stroke)`（解析为 `border-l4`）、`background: var(--dsw-alias-settings-card-fill)`（解析为 `bg-layer-2`）。别给设置卡额外加阴影，那会和浮层材质打架。

## 高度、发丝线与阴影

- 级联表面带 `border: 0` 加一层 elevation，**不要**再叠 `--dsw-alias-border-*` 边框——elevation 的第一层投影就是 0.5px 发丝描边，叠起来会变双线。
- 中性实线一律 `0.5px`（按钮、输入框、卡片、行分割线、菜单分隔、`hr`、竖向轨道都共用），Chromium 会把它画成一个设备像素。虚线标记与状态色边框保持 1px。
- 主题在 `documentElement` 上发布 `--dsh-hairline-width`：0.5px 按 DPR 向下取整到整设备像素、最少一个设备像素；要按设备像素精确落线的场合读它。宿主组件样式普遍直接写 `0.5px`。

| 令牌 | 值 | 用途 |
|---|---|---|
| `--dsw-elevation-stroke-color` | 默认 `border-l4`；暗色菜单面重绑 `border-l3` | 描边色，可在表面上重绑或设 `transparent` |
| `--dsw-elevation-panel` | 描边 + `0 3px 8px rgba(0,0,0,.03)` + `0 0 16px rgba(0,0,0,.02)` | 面板、菜单、对话框 |
| `--dsw-elevation-prominent` | 描边 + `0 3px 8px rgba(0,0,0,.04)` + `0 0 20px rgba(0,0,0,.05)` | 更突出的浮层 |
| `--dsw-elevation-soft` | 描边 + `0 4px 16px rgba(0,0,0,.03)` + `0 0 24px rgba(0,0,0,.03)` | 输入框专用的更大模糊、更低透明度 |
| `--dsw-shadow-lv1` / `lv2` / `lv3` | `0 2px 4px rgba(0,0,0,.05)` / 双层淡影 / 三层（第三层 `0 12px 32px rgba(0,0,0,.08)`） | 旧阴影档，仍被卡片与浮钮使用 |

`--dsw-elevation-*` 被逐元素重新声明（`body, body *`），所以表面重绑 `--dsw-elevation-stroke-color` 会生效；继承下来的是已在父级替换完的值，改不动。重绑描边色的场景：菜单面取最浅的 l1、输入框取 l2、输入框的 workspace-trigger 态设 `transparent` 只留柔光。

模态遮罩保持黑色半透明、**不模糊背景**（`--dsw-mask-blur: none`），只有菜单材质带模糊。

## 焦点、滚动条与动效

### 焦点环

- 宽 `--dsw-focus-ring-width`（`2px`，密集表格与工具栏可保留 1px），颜色读 `var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary))`——亮色 `#4176E6`、暗色 `#7AAAFF`。偏移由组件自己定。
- 指针模态下 `html[data-input-modality='pointer'] body :focus-visible:not(:read-write)` 把环色置透明：鼠标点按钮不亮环，键盘操作才亮。可编辑控件保留点击反馈。样式只清环的绘制，不清 elevation 与选中边框。

### 输入框的 focus-in

按钮、链接、卡片用 `outline` 画环；**输入框不画外环**，焦点由表面自己表达。宿主有两条现成形态：

| 控件 | 焦点形态 | 宿主样例 |
|---|---|---|
| 文本输入框 | 描边换 `state-business-primary`，再叠 `box-shadow: inset 0 0 0 0.5px` 同色：0.5px 描边瞬时读成 1px；`outline: none` | 插件管理的安装框、自定义 registry 框 |
| 选择类触发（下拉、权限） | `outline: none` + `box-shadow: 0 0 0 2px var(--dsw-focus-ring-color)` | 模型选择、权限预设 |

本仓设置行的数字输入框取中间态：描边换 `--dsw-focus-ring-color`，外加 `0 0 0 2px` 的 18% 同色柔光（`color-mix`）。两件事必须一起做到：**柔光只包输入框**（单位「次」放在框外，不放进带阴影的盒子）；**focus 规则要压过全局兜底的权重**——兜底给所有 `:focus-visible` 套 2px 外环，靠两张样式表的插入先后压制不可靠（顺序取决于挂载与 HMR 时机），并在规则里重申 `outline: none`。

### 滚动条与动效

- 滚动条：轨道透明，拇指 `5px` 宽、`999px` 圆角 + `corner-shape: round`，底色默认 l1 对（`--dsh-scrollbar-thumb` / `-hover`），浮层表面在自己的容器上重绑到 l2 对。WebKit 走 `::-webkit-scrollbar*` 伪元素，Firefox 走 `@supports not selector(::-webkit-scrollbar)` 的标准 `scrollbar-width: thin` + `scrollbar-color`；两条路径互斥，别同时声明（同时声明会让 hover 伪元素彻底失效）。
- 动效：`--ds-ease-in-out: cubic-bezier(0.4, 0, 0.2, 1)`，时长 `--ds-transition-duration` 0.2s / `-fast` 0.1s / `-slow` 0.3s。动效要尊重 `prefers-reduced-motion`。

## 组件规则

写功能样式（含本仓 client）时的硬约束，宿主自己的 spec 就是这么卡的：

1. **颜色只走令牌**：优先 `--dsw-alias-*`；别名缺位时才退到 `--dsw-static-*`，并在注释里写明为什么这个语义没有别名。十六进制与 `rgb()` 字面量等于放弃跟随主题。
2. 明暗差异写成 `light-dark(亮, 暗)`（`color-scheme` 在 `html` 上），不在 CSS 里判断主题属性。
3. hover 样式放进 `@media (hover: hover)`，不靠视口宽度判断；选中、展开、按下、键盘焦点留在条件外。触屏下操作要保持可见或另有入口。
4. 弹出层、抽屉、对话框、悬浮按钮用 elevation 三件套 + `border: 0`，不叠中性边框。
5. 菜单、上下文菜单、子菜单、选择菜单优先走 `Menu` / `MenuSurface`；自绘菜单要复刻其材质与内外圆角（本仓的自绘菜单即如此，理由见 `src/client/project-section.js`）。
6. 字号与行高成对出现，用主题排版变量；不要单独设 `font-size` 再让行高随继承。
7. 源码文本、终端输出、diff 行不换行（列结构是约定），滚动条用共享皮肤，不写组件专用选择器。
8. 呈现规则写在 CSS 里；React 内联样式只传组件局部自定义属性值，不编码主题分支。
9. 正圆与胶囊声明必须配对 `corner-shape: round`。
10. 链接：`--dsw-alias-link` 着色、`font-weight: 500`、默认无下划线，hover / focus 改用点状下划线（`text-underline-offset` 2–3px）。
11. 可点击元素必须有可见的键盘焦点；`outline: none` 只在有等价替代时使用。
12. 用户可见文案走 `locale/*.json`（本仓规矩，见 [AGENTS.md](../AGENTS.md)），不硬编码在样式或组件里。

## 在本仓怎么用

- 本仓 client 产物通过 `ensureStyleSheet(id, text)` 注入**一份自己的** `<style>`，和主题注入的 8 张表共存；令牌是只读的全局输入，不复制数值。
- 组件优先用基线 `@deepseek-ai/dsh-client-ui-primitives`（`Button`、`StateDot`、`MarkdownText` 等，见 `PLATFORM_MODULES`）。它的外观归宿主，本仓不重写；只有基线还没有的组件（受 `engines.dsh` 下限约束）才按令牌复刻形态，并在模块头注释里写明为什么不能直接 import（范例：`src/client/worker-task-styles.js`）。
- **局部换皮 = 在子树重绑别名**，不改全局。看板的线路图模式就是这么做的：一层容器上重绑 `--dsw-alias-label-*` / `--dsw-alias-bg-layer-*` / `--dsw-alias-border-*`，子树内的组件继续读同名令牌，自动跟着变（`src/client/board-styles.js` 的 cinema 皮肤）。
- 本仓自有变量用 `--dsh-leader-agent-*` 前缀（如 `--dsh-leader-agent-board-signal-tone`），避免和宿主的 `--dsh-*` / `--dsw-*` 命名空间撞车。
- 图标不从宿主 sprite 拿：web 产物里 sprite 不存在，宿主自己的图标是内联 path（[能力边界](capability-gaps.md)），本仓 `icons.js` 因此内联需要的字形。
- 样式表不需要在主题切换时重写：令牌是运行时值，明暗变化由 CSS 变量自己传导。

## 复核

换宿主版本后按顺序核对，别凭印象：

`DSH_NODE_EXECUTABLE` 是 Electron 主程序，`DSH_INSTALL_DIR` 是 CLI 包根。`ELECTRON_RUN_AS_NODE=1` 让它以 Node 模式启动，`fs` 才能读 `app.asar` 内文件；两者由 DSH 启动器注入，会话里 `env | grep '^DSH_'` 查看。

1. 确认版本：用步骤 2 的 `ELECTRON_RUN_AS_NODE=1 … readFileSync` 命令读 `"$DSH_INSTALL_DIR/package.json"` 与 `"$DSH_INSTALL_DIR/../dsh-client-ui-theme/package.json"` 的 `version`。
2. 读令牌表：用 `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" -e 'console.log(require("node:fs").readFileSync(process.argv[1],"utf8"))' "$DSH_INSTALL_DIR/../dsh-client-ui-theme/src/styles/design-platform.css"`；原生 `ls`/`grep`/`cat` 对 `app.asar` 无效，别拿解包副本当依据。
3. 把本文表格与 `src/client/*-styles.js` 的令牌名对一遍；改名/删掉不会报错，只静默回落。
4. 视觉用真机看：`npm run dev` 起实例，明暗各看；跑 `npm run e2e` 确认断言没被样式带偏（e2e 不测样式）。
