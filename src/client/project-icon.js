/**
 * 项目图标的渲染。
 *
 * 内置字形走 `icons.js` 的内联路径；emoji 交给系统字体，不能塞进 SVG。记录里的
 * 图标先经共享的 `resolveProjectIcon` 归一——未知字形或坏形状退回默认字形，不让
 * 一条旧记录把整个项目区块渲染崩掉。
 *
 * @module dsh-leader-agent/client/project-icon
 */

import { createElement } from 'react'
import { productIcon } from './icons.js'
import { resolveProjectIcon } from '../shared/project-icons.js'

/**
 * 造一个项目图标元素。
 *
 * @param {unknown} icon - 项目记录里的 `icon` 字段
 * @param {object} [options] - 选项
 * @param {number} [options.size] - 边长（emoji 同时是字号）
 * @returns {object} React 元素
 */
export function projectIconElement(icon, { size = 16 } = {}) {
  const resolved = resolveProjectIcon(icon)
  if (resolved.kind === 'emoji') {
    return createElement(
      'span',
      {
        className: 'dsh-leader-agent-project-emoji',
        style: { fontSize: `${size}px` },
        'aria-hidden': 'true',
      },
      resolved.value,
    )
  }
  return productIcon(resolved.value, { size })
}
