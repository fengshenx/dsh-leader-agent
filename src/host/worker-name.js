/**
 * worker 显示名的唯一规范化入口。
 *
 * 名字会进名册单行、完成通知、巡查提醒与关卡 warning；不在这里挡住换行/控制
 * 字符，调用方拼出的多行文本会破坏这些格式。40 字形簇与标签预算同口径，避免
 * 名册截 80 而回执带全名。
 *
 * @module dsh-leader-agent/host/worker-name
 */

import { charLength } from './worker-tags.js'

/** worker 名字上限（字形簇）。 */
export const WORKER_NAME_MAX_CHARS = 40

/** 明确的空间类：ASCII 空格、tab、NBSP、U+2000–U+200A、U+202F、U+205F、U+3000。 */
const EXPLICIT_SPACES = /[\u0020\u00A0\u2000-\u200A\u202F\u205F\u3000]+/gu

/**
 * 是否含 C0/C1 控制字符或 Unicode 行/段分隔符。
 *
 * tab 是显式空间类，在折叠阶段处理；换行、回车及其余 C0/C1 一律拒绝。
 *
 * @param {string} text - 文本
 * @returns {boolean} 含不允许的单行分隔/控制字符
 */
function hasControlChars(text) {
  for (const char of text) {
    const code = char.codePointAt(0)
    if (code === 0x09) continue
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) return true
  }
  return false
}

/**
 * 规范化 worker 显示名。
 *
 * - trim 首尾空白；
 * - 拒绝 C0/C1 控制字符与 U+2028/U+2029；
 * - 内部连续空白（ASCII 空格、tab、NBSP、U+2000–U+200A、U+202F、U+205F、U+3000）折叠为一个空格；
 * - 空名字与超过 40 字形簇的名字拒绝。
 *
 * @param {unknown} value - 原始名字
 * @returns {string} 规范化后的单行名字
 */
export function normalizeWorkerName(value) {
  if (typeof value !== 'string') throw new Error('worker 名字必须是字符串')
  // 先查原文再 trim：trim 会移除首尾的换行/回车/行段分隔符，先 trim 会把它们
  // 静默吃掉，与「一律拒绝」的规则矛盾。tab 在 hasControlChars 里跳过。
  if (hasControlChars(value)) throw new Error('worker 名字不能包含控制字符、换行或行/段分隔符')
  const trimmed = value.trim()
  if (trimmed === '') throw new Error('worker 名字不能为空')
  const collapsed = trimmed.replaceAll('\t', ' ').replace(EXPLICIT_SPACES, ' ')
  if (collapsed === '') throw new Error('worker 名字不能为空')
  const length = charLength(collapsed)
  if (length > WORKER_NAME_MAX_CHARS) {
    throw new Error(`worker 名字不能超过 ${WORKER_NAME_MAX_CHARS} 字形簇（当前 ${length}）`)
  }
  return collapsed
}
