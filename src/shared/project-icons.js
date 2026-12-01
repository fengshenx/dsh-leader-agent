/**
 * 项目图标的共享契约：内置字形清单、默认值与校验。
 *
 * 宿主侧写入前要用同一份规则校验，浏览器侧渲染与选择面板也读同一份清单：内置
 * 字形只允许这里列出的名字，emoji 只允许一个字形簇——客户端校验只是即时反馈，
 * 写入边界在宿主侧。
 *
 * 图标以纯文本进项目注册表（`{ kind: 'glyph' | 'emoji', value }`），不落图片：
 * 注册表是 JSON，图片会把文件体积与同步成本一起放大；emoji 的渲染形态交给系统
 * 字体，跨机器也能读。
 *
 * @module dsh-leader-agent/shared/project-icons
 */

/**
 * 选择面板里的内置字形，顺序即 12 列图标库的显示顺序。
 *
 * 名字对应 `src/client/icons.js` 与 `src/client/project-icon-glyphs.js` 的内联路径；
 * 新增字形要同时补路径与名字表，否则渲染时会退回默认图标（单测会比对清单）。
 */
export const PROJECT_ICON_GLYPHS = Object.freeze([
  'layers-outline',
  'project-add-outline',
  'folder-open-outline',
  'folder-open',
  'folder-close',
  'workspace-tree-outline',
  'flat-list-outline',
  'tree-corner',
  'branch-outline',
  'archive-outline',
  'pin-outline',
  'compact-outline',
  'apps-add-outline',
  'code-outline',
  'api-outline',
  'cordis-plugin-outline',
  'plugin-pinwheel-outline',
  'skill-outline',
  'agent-preset-outline',
  'database-outline',
  'data-outline',
  'queue-outline',
  'checklist-outline',
  'list-pen-outline',
  'gauge-outline',
  'inspect-outline',
  'sliders-two-outline',
  'compare-split-outline',
  'wrap-lines-outline',
  'chevrons-up-down-outline',
  'drag-handle-outline',
  'users-outline',
  'user-outline',
  'send-outline',
  'paper-plane-outline',
  'share-outline',
  'like-outline',
  'browse-outline',
  'link-outline',
  'search-outline',
  'edit-outline',
  'enhance-outline',
  'personalization-outline',
  'microphone-outline',
  'paperclip-outline',
  'globe-outline',
  'sparkle',
  'goal-outline',
  'plan-outline',
  'light-outline',
  'dark-outline',
  'followsystem-outline',
  'shield-outline',
  'clock-outline',
  'alarm-clock-outline',
  'check-circle-outline',
  'warning-outline',
  'info-outline',
  'question-outline',
  'refresh-outline',
  'save-outline',
  'download-outline',
  'upload-outline',
  'play-outline',
  'pause-outline',
  'fullscreen-outline',
  'new-chat-outline',
  'copy-outline',
  'right-up-outline',
])

/** 没有自定义图标时的字形：项目行首的应用格子。 */
export const DEFAULT_PROJECT_ICON_GLYPH = 'apps-add-outline'

/** 默认图标的完整形状；与「记录里没有 icon 字段」等价。 */
export const DEFAULT_PROJECT_ICON = Object.freeze({
  kind: 'glyph',
  value: DEFAULT_PROJECT_ICON_GLYPH,
})

/**
 * emoji 的码元长度上限。
 *
 * 一个字形簇可能由多个码点组成（家庭 emoji、旗帜、肤色修饰），按字形簇数判
 * 「一个」、按码元长度挡超长输入：正常 emoji 不超过 32 个码元，超过的只可能是
 * 拼出来的怪序列。
 */
export const MAX_PROJECT_ICON_EMOJI_LENGTH = 32

/**
 * 允许的 emoji 字符：扩展象形、区域指示符（国旗）与数字/符号键帽。
 *
 * 只认 `\p{Emoji}` 会把单个数字与 `#` 也放进来；这里要求真正带图形表现的字符，
 * 键帽序列单独列出（它的基础字符没有 Extended_Pictographic 属性）。
 */
const EMOJI_PATTERN = /\p{Extended_Pictographic}|\p{Regional_Indicator}|[0-9#*]\ufe0f?\u20e3/u

/** 可复用的字形簇分段器；缺失时见 `graphemeCount` 的降级说明。 */
let segmenter

/**
 * 数一个字符串有几个字形簇。
 *
 * `Intl.Segmenter` 缺失时退回码点计数：ZWJ 家庭 emoji、旗帜、肤色修饰与键帽
 * 这类多码点 emoji 会被当成多个簇而拒绝保存；单码点 emoji 不受影响。
 *
 * @param {string} text - 待计数文本
 * @returns {number} 字形簇数
 */
function graphemeCount(text) {
  if (typeof Intl !== 'object' || typeof Intl.Segmenter !== 'function') {
    return [...text].length
  }
  segmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  return [...segmenter.segment(text)].length
}

/**
 * 是否是恰好一个 emoji。
 * @param {unknown} value - 待判断的值
 * @returns {boolean} 是单个 emoji 时 true
 */
function isEmojiIconValue(value) {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.length > MAX_PROJECT_ICON_EMOJI_LENGTH) return false
  if (!EMOJI_PATTERN.test(trimmed)) return false
  return graphemeCount(trimmed) === 1
}

/**
 * 校验一次图标写入。
 *
 * `default` 表示清掉自定义图标（等价于从未设置），其余两种分别对应内置字形与
 * emoji。返回值不用异常表达：浏览器侧要把失败翻成当前语言的提示，宿主侧再翻成
 * 中文错误，共享的是判定而不是文案。
 *
 * @param {unknown} kind - `glyph` / `emoji` / `default`
 * @param {unknown} value - 字形名或 emoji 文本
 * @returns {{ ok: true, icon: object | undefined } | { ok: false, reason: 'kind' | 'glyph' | 'empty' | 'length' | 'emoji' }} 校验结果
 */
export function normalizeProjectIcon(kind, value) {
  if (kind === 'default') return { ok: true, icon: undefined }
  if (kind === 'glyph') {
    if (typeof value !== 'string' || !PROJECT_ICON_GLYPHS.includes(value)) {
      return { ok: false, reason: 'glyph' }
    }
    return { ok: true, icon: { kind: 'glyph', value } }
  }
  if (kind === 'emoji') {
    if (typeof value !== 'string' || value.trim() === '') {
      return { ok: false, reason: 'empty' }
    }
    if (value.trim().length > MAX_PROJECT_ICON_EMOJI_LENGTH) {
      return { ok: false, reason: 'length' }
    }
    if (!isEmojiIconValue(value)) return { ok: false, reason: 'emoji' }
    return { ok: true, icon: { kind: 'emoji', value: value.trim() } }
  }
  return { ok: false, reason: 'kind' }
}

/**
 * 从已落盘的记录里读出合法图标。
 *
 * 记录可能来自更早/更晚的版本：未知字形与坏形状一律当作「没有自定义图标」，
 * 让项目行退回默认字形，而不是让整个项目区块渲染失败。
 *
 * @param {unknown} icon - 项目记录里的 `icon` 字段
 * @returns {{ kind: 'glyph' | 'emoji', value: string } | undefined} 合法图标
 */
export function readProjectIcon(icon) {
  if (icon === null || typeof icon !== 'object') return undefined
  const candidate = /** @type {{ kind?: unknown, value?: unknown }} */ (icon)
  if (candidate.kind === 'glyph'
    && typeof candidate.value === 'string'
    && PROJECT_ICON_GLYPHS.includes(candidate.value)) {
    return { kind: 'glyph', value: candidate.value }
  }
  if (candidate.kind === 'emoji' && isEmojiIconValue(candidate.value)) {
    return { kind: 'emoji', value: candidate.value.trim() }
  }
  return undefined
}

/**
 * 渲染前把记录里的图标归一成可画的东西：无效或缺失都退回默认字形。
 * @param {unknown} icon - 项目记录里的 `icon` 字段
 * @returns {{ kind: 'glyph' | 'emoji', value: string }} 可渲染图标
 */
export function resolveProjectIcon(icon) {
  return readProjectIcon(icon) ?? DEFAULT_PROJECT_ICON
}

/**
 * 两个图标是否指向同一结果；用于项目列表刷新时判断要不要重渲染。
 * @param {unknown} left - 旧图标
 * @param {unknown} right - 新图标
 * @returns {boolean} 等价时 true
 */
export function sameProjectIcon(left, right) {
  const before = readProjectIcon(left)
  const after = readProjectIcon(right)
  if (before === undefined || after === undefined) return before === after
  return before.kind === after.kind && before.value === after.value
}
