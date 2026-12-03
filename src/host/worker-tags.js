/**
 * worker 标签的规范化与裁剪。
 *
 * 标签有两类：自动标签 `card#<卡号>:<槽位> <标题>` 与 leader 手写的能力标签。
 * 这里只放纯函数，供登记表（落盘）、派工器（名册）与卡片工具（关卡打标）共用，
 * 避免每个入口各写一套长度/去重规则。
 *
 * 自动标签的标题是关卡时的快照，之后改卡标题不回写；卡号+槽位前缀是稳定身份。
 *
 * @module dsh-leader-agent/host/worker-tags
 */

/** 整个标签数组的字符预算。 */
export const TAG_TOTAL_MAX_CHARS = 200
/** 整个标签数组的 UTF-8 字节兜底；中文标题按字节可能先于字符触顶。 */
export const TAG_TOTAL_MAX_BYTES = 600
/** 单条 card 标签（前缀 + 标题）的字符上限。 */
export const CARD_TAG_MAX_CHARS = 50
/** 自动 card 标签最多保留几条。 */
export const CARD_TAG_MAX_COUNT = 3
/** 单条手写标签的字符上限。 */
export const MANUAL_TAG_MAX_CHARS = 30
/** 手写标签合计的字符预算；card 标签最多 150，二者相加 ≤200。 */
export const MANUAL_TAG_TOTAL_CHARS = 50
/** card 标题正文的字符上限。 */
export const TITLE_MAX_CHARS = 30

/** `card#<卡号>:<槽位>`，槽位沿用 SLOT_NAME_PATTERN 的字符集与 32 字符上限。 */
const CARD_TAG = /^card#(\d+):([a-z0-9_-]{1,32})(?: (.*))?$/i

/**
 * 清洗一段标签文本：控制字符折空格、连续空白压成一个、首尾去空格。
 *
 * @param {unknown} value - 原始文本
 * @returns {string} 清洗后的文本；非字符串返回空串
 */
export function sanitizeTag(value) {
  if (typeof value !== 'string') return ''
  const plain = [...value]
    .map((char) => {
      const code = char.codePointAt(0)
      return code < 0x20 || code === 0x7f ? ' ' : char
    })
    .join('')
  return plain.replace(/\s+/g, ' ').trim()
}

/**
 * 按 Unicode 码点计数，避免把代理对切成两半。
 *
 * @param {string} text - 文本
 * @returns {number} 码点数
 */
export function charLength(text) {
  return [...text].length
}

/**
 * 按 UTF-8 字节计数。
 *
 * @param {string} text - 文本
 * @returns {number} 字节数
 */
export function byteLength(text) {
  return Buffer.byteLength(text, 'utf8')
}

/** 按字形簇切分文本；缺 `Intl.Segmenter` 的旧运行时回落到码点。 */
const GRAPHEME_SEGMENTER = typeof Intl !== 'undefined'
  && typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : undefined

/**
 * 截断到最多 `max` 个字形簇，超出时补一个 `…`。
 *
 * 用 `Intl.Segmenter` 而不是码点：家庭 emoji 这类 ZWJ 序列按码点切会留下
 * 悬空 ZWJ，显示成半个字形。旧运行时没有 Segmenter 时退回码点，保持原有边界。
 *
 * @param {string} text - 文本
 * @param {number} max - 正文最多多少字形簇；`…` 另算
 * @returns {string} 截断后的文本
 */
export function truncateChars(text, max) {
  if (max <= 0) return ''
  const segments = GRAPHEME_SEGMENTER === undefined
    ? [...text]
    : Array.from(GRAPHEME_SEGMENTER.segment(text), (part) => part.segment)
  if (segments.length <= max) return text
  return `${segments.slice(0, max).join('')}…`
}

/**
 * 判断一个标签是否属于自动 card 命名空间。
 *
 * @param {string} tag - 标签
 * @returns {boolean} 是否匹配 `card#<n>:<slot>` 前缀
 */
export function isCardTag(tag) {
  return typeof tag === 'string' && CARD_TAG.test(tag)
}

/**
 * 取 card 标签的稳定身份（不含标题，大小写归一）。
 *
 * @param {string} tag - 标签
 * @returns {string | undefined} `card#<n>:<slot>`；不是 card 标签时 undefined
 */
export function cardTagKey(tag) {
  if (typeof tag !== 'string') return undefined
  const matched = CARD_TAG.exec(tag)
  if (matched === null) return undefined
  return `card#${matched[1]}:${matched[2].toLowerCase()}`
}

/**
 * 生成一条 card 标签。
 *
 * 单条标签上限 50 字符；标题正文预算 = `min(30, 50 - 前缀长度 - 2)`，`-2` 给空格与
 * 截断后的 `…` 留位。前缀本身超过 50（极端卡号/槽位）时返回 `ok: false`，由调用方
 * 跳过并 warning，绝不产生超预算的标签。
 *
 * @param {{ number: number | string, slot: string, title?: string }} input - 卡号、槽位与标题
 * @returns {{ ok: true, tag: string } | { ok: false, reason: string }} 生成的标签或失败原因
 */
export function formatCardTag({ number, slot, title }) {
  const slotText = typeof slot === 'string' ? slot : ''
  if (!/^[a-z0-9_-]{1,32}$/.test(slotText) || !/^\d+$/.test(String(number))) {
    return { ok: false, reason: '卡号或槽位不合法' }
  }
  const prefix = `card#${number}:${slotText}`
  if (prefix.length > CARD_TAG_MAX_CHARS) {
    return { ok: false, reason: `card 前缀 ${prefix.length} 字符，超过单条 ${CARD_TAG_MAX_CHARS} 字符上限` }
  }
  const clean = sanitizeTag(title)
  const budget = Math.min(TITLE_MAX_CHARS, CARD_TAG_MAX_CHARS - prefix.length - 2)
  const text = budget > 0 ? truncateChars(clean, budget) : ''
  return { ok: true, tag: text === '' ? prefix : `${prefix} ${text}` }
}

/**
 * 列出数组里的 card 标签。
 *
 * @param {string[]} tags - 标签数组
 * @returns {string[]} card 标签
 */
export function cardTags(tags) {
  return Array.isArray(tags) ? tags.filter(isCardTag) : []
}

/**
 * 列出数组里的手写标签（非 `card#` 命名空间）。
 *
 * @param {string[]} tags - 标签数组
 * @returns {string[]} 手写标签
 */
export function manualTags(tags) {
  return Array.isArray(tags) ? tags.filter((tag) => !isCardTag(tag)) : []
}

/**
 * 取最近一条 card 标签（数组顺序即最近使用顺序，新的在尾部）。
 *
 * @param {string[]} tags - 标签数组
 * @returns {string | undefined} 最近一条 card 标签
 */
export function latestCardTag(tags) {
  const cards = cardTags(tags)
  return cards.at(-1)
}

/**
 * 写入一条 card 标签：同身份替换标题并移到末尾，card 标签最多保留 3 条。
 *
 * 身份按 `card#<n>:<slot>` 比较，不按整串；否则重开关卡改标题会变成两条，吃掉
 * 3 条上限。手写标签原样保留，不占 card 条数。
 *
 * @param {string[]} tags - 现有标签
 * @param {string} cardTag - 新的 card 标签
 * @returns {{ tags: string[], dropped: string[] }} 新数组与被挤掉的 card 标签
 */
export function applyCardTag(tags, cardTag) {
  const key = cardTagKey(cardTag)
  if (key === undefined) throw new Error(`不是合法的 card 标签：${cardTag}`)
  const next = (Array.isArray(tags) ? tags : []).filter((tag) => cardTagKey(tag) !== key)
  next.push(cardTag)
  const dropped = []
  while (cardTags(next).length > CARD_TAG_MAX_COUNT) {
    const oldest = cardTags(next)[0]
    const index = next.indexOf(oldest)
    next.splice(index, 1)
    dropped.push(oldest)
  }
  return { tags: next, dropped }
}

/**
 * 增删手写标签。
 *
 * 规则与 note 一致：`card#` 命名空间只能由关卡自动写，手写 add 拒绝；单条 ≤30
 * 字符、手写合计 ≤50 字符；加上 card 标签后总字符 ≤200、UTF-8 ≤600 字节。超限
 * 直接抛错，不静默丢能力标签；`add`/`remove` 在同一次调用里先删后加、整体生效。
 *
 * @param {string[]} tags - 现有标签
 * @param {{ add?: string[], remove?: string[] }} change - 要加/要删的标签
 * @returns {{ tags: string[] }} 新数组
 */
export function applyManualTags(tags, { add = [], remove = [] } = {}) {
  const current = Array.isArray(tags) ? tags : []
  const removed = new Set(
    (Array.isArray(remove) ? remove : [])
      .map((tag) => sanitizeTag(tag).toLowerCase())
      .filter((tag) => tag !== ''),
  )
  const next = current.filter((tag) => !removed.has(String(tag).toLowerCase()))
  for (const raw of Array.isArray(add) ? add : []) {
    const tag = sanitizeTag(raw)
    if (tag === '') throw new Error('标签不能为空')
    if (/^card#/i.test(tag)) throw new Error('card# 标签由关卡自动维护，不能手写')
    if (charLength(tag) > MANUAL_TAG_MAX_CHARS) {
      throw new Error(`手写标签「${tag}」超过 ${MANUAL_TAG_MAX_CHARS} 字符`)
    }
    const existing = next.findIndex((item) => String(item).toLowerCase() === tag.toLowerCase())
    // 重复添加等于 touch：先摘掉旧位置，再放到末尾，保住这条标签不被优先淘汰。
    if (existing !== -1) next.splice(existing, 1)
    next.push(tag)
  }
  const manual = manualTags(next)
  const manualChars = manual.reduce((sum, tag) => sum + charLength(tag), 0)
  if (manualChars > MANUAL_TAG_TOTAL_CHARS) {
    throw new Error(`手写标签合计 ${manualChars} 字符，超过 ${MANUAL_TAG_TOTAL_CHARS} 字符预算；先 remove 再 add`)
  }
  const totalChars = next.reduce((sum, tag) => sum + charLength(tag), 0)
  const totalBytes = next.reduce((sum, tag) => sum + byteLength(tag), 0)
  if (totalChars > TAG_TOTAL_MAX_CHARS || totalBytes > TAG_TOTAL_MAX_BYTES) {
    throw new Error(`标签合计 ${totalChars} 字符 / ${totalBytes} 字节，超过 ${TAG_TOTAL_MAX_CHARS} 字符 / ${TAG_TOTAL_MAX_BYTES} 字节预算`)
  }
  return { tags: next }
}

/**
 * 读旧记录时把 `tags` 归一成字符串数组。
 *
 * @param {unknown} value - 记录里的 tags 字段
 * @returns {string[]} 字符串数组
 */
export function asTags(value) {
  return Array.isArray(value) ? value.filter((tag) => typeof tag === 'string') : []
}
