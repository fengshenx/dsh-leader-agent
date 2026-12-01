/**
 * 项目图标选择浮层：紧凑的 12 列图标库。
 *
 * 入口在项目行「更多」菜单的「更改图标」。浮层只做两件事：从宿主字形里挑一个
 * 内置图标，或输入/选择一个 emoji。选择只改本地草稿，点「保存」才写回项目记录。
 *
 * 外观是宿主设计系统的紧凑变体：标题与分段切换同一行，图标是 32px 的灰色方格，
 * 选中态只留一块浅灰底（不加大按钮、不做大预览），颜色与圆角全部取 `--dsw-*`。
 *
 * @module dsh-leader-agent/client/project-icon-picker
 */

import { createElement, useLayoutEffect, useState } from 'react'
import { ModalShell } from './modal-shell.js'
import { productIcon } from './icons.js'
import { PROJECT_ICON_LABEL_KEYS } from './project-icon-labels.js'
import { projectRemoteErrorText } from './project-remote.js'
import { ensureStyleSheet } from './style-sheet.js'
import {
  DEFAULT_PROJECT_ICON,
  DEFAULT_PROJECT_ICON_GLYPH,
  MAX_PROJECT_ICON_EMOJI_LENGTH,
  PROJECT_ICON_GLYPHS,
  normalizeProjectIcon,
  readProjectIcon,
} from '../shared/project-icons.js'

/** 样式表 id；已存在时按内容刷新，见 `style-sheet.js`。 */
const STYLE_ID = 'dsh-leader-agent-project-icon-picker'

/** 常用 emoji；12 列 5 行共 60 个，和输入框一起占与图标库相同的高度，输入框仍接受任意单个 emoji。 */
const EMOJI_OPTIONS = Object.freeze([
  '🚀', '📁', '🧪', '🎨', '⚙️', '📊', '🤖', '🌱', '💡', '🔧', '🧭', '🛠️',
  '📦', '🌐', '🎯', '🧩', '🪄', '📝', '🔍', '🧠', '⚡️', '🛰️', '🧱', '🏗️',
  '🔭', '🧬', '🧮', '🗂️', '🗓️', '📌', '🧵', '🧰', '🪛', '🧲', '🫧', '🪐',
  '🛸', '🧿', '🎛️', '🗺️', '🧑‍💻', '🐛', '📚', '🔒', '💬', '☁️', '📈', '🧹',
  '🛒', '🏷️', '📎', '🖇️', '📋', '📄', '📑', '🗃️', '🗄️', '🔖', '🎫', '🧾',
])

const STYLE_TEXT = `
.dsh-leader-agent-icon-picker {
  display: flex;
  flex-direction: column;
  width: 100%;
  min-width: 0;
}

.dsh-leader-agent-icon-picker-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}

.dsh-leader-agent-icon-picker-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 10px 8px 14px;
}

.dsh-leader-agent-icon-picker-head-left {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.dsh-leader-agent-icon-picker-title {
  color: var(--dsw-alias-label-primary);
  font-size: 12.5px;
  font-weight: 600;
  line-height: 20px;
  white-space: nowrap;
}

.dsh-leader-agent-icon-picker-tabs {
  display: inline-flex;
  gap: 1px;
  padding: 2px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-interactive-bg-hover);
}

.dsh-leader-agent-icon-picker-tab {
  height: 26px;
  padding: 0 11px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
  font-weight: 500;
  line-height: 26px;
  cursor: pointer;
}

.dsh-leader-agent-icon-picker-tab[aria-selected='true'] {
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08), 0 0 0 0.5px var(--dsw-alias-border-l1);
}

.dsh-leader-agent-icon-picker-close {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-caption);
  cursor: pointer;
}

.dsh-leader-agent-icon-picker-close:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.dsh-leader-agent-icon-picker-body {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  height: 212px;
  min-height: 212px;
}

.dsh-leader-agent-icon-picker-grid {
  display: grid;
  flex: 1;
  min-height: 0;
  grid-template-columns: repeat(12, 32px);
  gap: 4px;
  justify-content: center;
  margin: 0;
  padding: 0 12px;
  overflow: auto;
  scrollbar-width: none;
}

.dsh-leader-agent-icon-picker-grid::-webkit-scrollbar {
  display: none;
}

.dsh-leader-agent-icon-picker-emoji-panel {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}

.dsh-leader-agent-icon-picker-emoji-grid {
  display: grid;
  flex: 1;
  min-height: 0;
  grid-template-columns: repeat(12, 32px);
  gap: 4px;
  justify-content: center;
  margin: 0;
  padding: 0 12px;
  overflow: auto;
  scrollbar-width: none;
}

.dsh-leader-agent-icon-picker-emoji-grid::-webkit-scrollbar {
  display: none;
}

.dsh-leader-agent-icon-picker-tile,
.dsh-leader-agent-icon-picker-emoji {
  width: 32px;
  height: 32px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}

.dsh-leader-agent-icon-picker-tile:hover,
.dsh-leader-agent-icon-picker-emoji:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.dsh-leader-agent-icon-picker-tile[data-selected='true'],
.dsh-leader-agent-icon-picker-emoji[data-selected='true'] {
  background: color-mix(in srgb, var(--dsw-alias-interactive-bg-hover) 70%, var(--dsw-alias-border-l3));
  color: var(--dsw-alias-label-primary);
}

.dsh-leader-agent-icon-picker-tile:focus-visible,
.dsh-leader-agent-icon-picker-emoji:focus-visible,
.dsh-leader-agent-icon-picker-tab:focus-visible,
.dsh-leader-agent-icon-picker-close:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: -1px;
}

.dsh-leader-agent-icon-picker-emoji {
  width: 32px;
  font-size: 18px;
  line-height: 1;
}

.dsh-leader-agent-icon-picker-input-row {
  display: flex;
  align-items: center;
  height: 32px;
  margin: 0 12px 4px;
  padding: 0 9px;
  border: 1px solid transparent;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-interactive-bg-hover);
}

.dsh-leader-agent-icon-picker-input-row:focus-within {
  border-color: var(--dsw-alias-state-business-primary);
  background: var(--dsw-alias-bg-layer-1);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent);
}

.dsh-leader-agent-icon-picker-input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12.5px;
  line-height: 20px;
}

.dsh-leader-agent-icon-picker-input::placeholder {
  color: var(--dsw-alias-label-caption);
}

.dsh-leader-agent-icon-picker-error {
  margin: -3px 14px 7px;
  color: var(--dsw-alias-state-error-primary);
  font-size: 11px;
  line-height: 16px;
}

.dsh-leader-agent-icon-picker-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 6px;
  padding: 8px 10px 10px 14px;
  border-top: 0.5px solid var(--dsw-alias-border-l2);
}

.dsh-leader-agent-icon-picker-reset {
  padding: 5px 2px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
  cursor: pointer;
}

.dsh-leader-agent-icon-picker-reset:hover {
  color: var(--dsw-alias-label-primary);
}

.dsh-leader-agent-icon-picker-actions {
  display: flex;
  gap: 6px;
}

.dsh-leader-agent-icon-picker-button {
  height: 30px;
  padding: 0 13px;
  border: 1px solid transparent;
  border-radius: var(--dsw-radius-sm);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.dsh-leader-agent-icon-picker-button-outline {
  background: transparent;
  border-color: var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-secondary);
}

.dsh-leader-agent-icon-picker-button-outline:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.dsh-leader-agent-icon-picker-button-primary {
  background: var(--dsw-alias-state-business-primary);
  color: var(--dsw-alias-label-on-color);
  box-shadow: 0 1px 2px color-mix(in srgb, var(--dsw-alias-state-business-primary) 26%, transparent);
}

.dsh-leader-agent-icon-picker-button-primary:hover:not(:disabled) {
  filter: brightness(0.96);
}

.dsh-leader-agent-icon-picker-button:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

@media (max-width: 500px) {
  .dsh-leader-agent-icon-picker-grid,
  .dsh-leader-agent-icon-picker-emoji-grid {
    grid-template-columns: repeat(8, 32px);
  }
}

@media (max-width: 360px) {
  .dsh-leader-agent-icon-picker-grid,
  .dsh-leader-agent-icon-picker-emoji-grid {
    grid-template-columns: repeat(7, 32px);
  }
}

@media (prefers-reduced-motion: reduce) {
  .dsh-leader-agent-icon-picker-button-primary {
    filter: none;
  }
}
`

/**
 * 注入样式表；已存在时刷新为新版本内容（HMR 换插件不刷新页面）。
 * @returns {void}
 */
function ensureStyles() {
  ensureStyleSheet(STYLE_ID, STYLE_TEXT)
}

/**
 * 单个内置字形。
 *
 * @param {object} props - 属性
 * @param {string} props.glyph - 字形名
 * @param {boolean} props.selected - 是否选中
 * @param {boolean} props.autoFocus - 是否作为初始焦点
 * @param {(glyph: string) => void} props.onSelect - 选择
 * @param {(key: string, params?: Record<string, unknown>) => string} props.t - 翻译函数
 * @returns {object} React 元素
 */
function GlyphTile({ glyph, selected, autoFocus, onSelect, t }) {
  const label = t(PROJECT_ICON_LABEL_KEYS[glyph])
  return createElement(
    'button',
    {
      type: 'button',
      className: 'dsh-leader-agent-icon-picker-tile',
      'data-icon-glyph': glyph,
      'data-selected': selected ? 'true' : 'false',
      'data-modal-autofocus': autoFocus ? '' : undefined,
      role: 'option',
      'aria-selected': selected ? 'true' : 'false',
      'aria-label': label,
      title: label,
      onClick: () => onSelect(glyph),
    },
    productIcon(glyph, { size: 17, strokeWidth: 1.25 }),
  )
}

/**
 * 单个 emoji。
 *
 * @param {object} props - 属性
 * @param {string} props.emoji - emoji
 * @param {boolean} props.selected - 是否选中
 * @param {(emoji: string) => void} props.onSelect - 选择
 * @returns {object} React 元素
 */
function EmojiTile({ emoji, selected, onSelect }) {
  return createElement(
    'button',
    {
      type: 'button',
      className: 'dsh-leader-agent-icon-picker-emoji',
      'data-icon-emoji': emoji,
      'data-selected': selected ? 'true' : 'false',
      role: 'option',
      'aria-selected': selected ? 'true' : 'false',
      'aria-label': emoji,
      title: emoji,
      onClick: () => onSelect(emoji),
    },
    emoji,
  )
}

/**
 * 项目图标选择浮层。组件只在打开时挂载，关闭即卸载，草稿从项目当前图标重新开始。
 *
 * @param {object} props - 组件属性
 * @param {object} props.project - 要改图标的项目
 * @param {(kind: 'glyph' | 'emoji' | 'default', value: string) => Promise<void>} props.onSave - 保存；失败时抛出
 * @param {() => void} props.onClose - 关闭浮层
 * @param {(key: string, params?: Record<string, unknown>) => string} props.t - 当前语言的翻译函数
 * @returns {object} React 元素
 */
export function ProjectIconPicker({ project, onSave, onClose, t }) {
  const initial = readProjectIcon(project?.icon) ?? DEFAULT_PROJECT_ICON
  const [draft, setDraft] = useState(initial)
  const [mode, setMode] = useState(initial.kind === 'emoji' ? 'emoji' : 'icon')
  const [emojiText, setEmojiText] = useState('')
  const [saving, setSaving] = useState(false)
  const [validationError, setValidationError] = useState('')
  const [saveError, setSaveError] = useState('')
  // 布局期注入：浮层是点击后才出现的，等 effect 注入会闪一帧无样式。
  useLayoutEffect(() => { ensureStyles() }, [])
  const error = validationError || saveError
  const selectedGlyph = draft.kind === 'glyph' ? draft.value : undefined
  const selectedEmoji = draft.kind === 'emoji' ? draft.value : undefined

  /**
   * 切图标 / Emoji 页；不清掉已选中的草稿。
   * @param {'icon' | 'emoji'} next - 目标页
   * @returns {void}
   */
  const switchMode = (next) => {
    if (next === mode) return
    setMode(next)
    setValidationError('')
    setSaveError('')
    if (next !== 'emoji') return
    const text = emojiText.trim()
    if (text === '') return
    const parsed = normalizeProjectIcon('emoji', text)
    if (!parsed.ok) {
      setValidationError(t('project.icon.error.emoji'))
      return
    }
    setDraft({ kind: 'emoji', value: text })
  }

  /**
   * 选一个内置字形。
   * @param {string} glyph - 字形名
   * @returns {void}
   */
  const chooseGlyph = (glyph) => {
    setDraft({ kind: 'glyph', value: glyph })
    setEmojiText('')
    setValidationError('')
    setSaveError('')
  }

  /**
   * 选一个 emoji。
   * @param {string} emoji - emoji
   * @returns {void}
   */
  const chooseEmoji = (emoji) => {
    setDraft({ kind: 'emoji', value: emoji })
    // 快捷项是独立选择，不回填输入框；清掉手动输入，避免两个来源打架。
    setEmojiText('')
    setValidationError('')
    setSaveError('')
  }

  /**
   * 输入框里的 emoji：合法就更新草稿，不合法只报错、不写草稿。
   * @param {string} value - 输入框当前值
   * @returns {void}
   */
  const changeEmoji = (value) => {
    setEmojiText(value)
    setSaveError('')
    const text = value.trim()
    if (text === '') {
      setValidationError('')
      setDraft(initial)
      return
    }
    const parsed = normalizeProjectIcon('emoji', text)
    if (!parsed.ok) {
      setValidationError(t('project.icon.error.emoji'))
      return
    }
    setValidationError('')
    setDraft({ kind: 'emoji', value: text })
  }

  /**
   * 保存草稿。
   * @returns {Promise<void>} 完成
   */
  const submit = async () => {
    if (saving || validationError !== '') return
    const parsed = normalizeProjectIcon(draft.kind, draft.value)
    if (!parsed.ok || parsed.icon === undefined) {
      setValidationError(t('project.icon.error.empty'))
      return
    }
    const icon = parsed.icon
    const isDefault = icon.kind === 'glyph' && icon.value === DEFAULT_PROJECT_ICON_GLYPH
    setSaving(true)
    setSaveError('')
    try {
      await onSave(isDefault ? 'default' : icon.kind, isDefault ? '' : icon.value)
      setSaving(false)
      onClose()
    } catch (errorValue) {
      setSaving(false)
      setSaveError(projectRemoteErrorText(errorValue, 'project.icon.error.save'))
    }
  }

  /**
   * 回到默认图标。
   * @returns {void}
   */
  const reset = () => {
    setDraft(DEFAULT_PROJECT_ICON)
    setMode('icon')
    setEmojiText('')
    setValidationError('')
    setSaveError('')
  }

  const tabs = createElement(
    'div',
    { className: 'dsh-leader-agent-icon-picker-tabs', role: 'tablist', 'aria-label': t('project.icon.title') },
    createElement(
      'button',
      {
        type: 'button',
        className: 'dsh-leader-agent-icon-picker-tab',
        'data-icon-tab': 'icon',
        role: 'tab',
        'aria-selected': mode === 'icon' ? 'true' : 'false',
        onClick: () => switchMode('icon'),
      },
      t('project.icon.tab.icon'),
    ),
    createElement(
      'button',
      {
        type: 'button',
        className: 'dsh-leader-agent-icon-picker-tab',
        'data-icon-tab': 'emoji',
        role: 'tab',
        'aria-selected': mode === 'emoji' ? 'true' : 'false',
        onClick: () => switchMode('emoji'),
      },
      t('project.icon.tab.emoji'),
    ),
  )

  const header = createElement(
    'div',
    { className: 'dsh-leader-agent-icon-picker-head' },
    createElement(
      'div',
      { className: 'dsh-leader-agent-icon-picker-head-left' },
      createElement('span', { className: 'dsh-leader-agent-icon-picker-title' }, t('project.icon.title')),
      tabs,
    ),
    createElement(
      'button',
      {
        type: 'button',
        className: 'dsh-leader-agent-icon-picker-close',
        'aria-label': t('common.close'),
        onClick: onClose,
      },
      productIcon('close-outline', { size: 14 }),
    ),
  )

  const glyphGrid = createElement(
    'div',
    {
      className: 'dsh-leader-agent-icon-picker-grid',
      role: 'listbox',
      'aria-label': t('project.icon.builtin'),
    },
    ...PROJECT_ICON_GLYPHS.map((glyph, index) => createElement(GlyphTile, {
      key: glyph,
      glyph,
      selected: selectedGlyph === glyph,
      autoFocus: selectedGlyph === glyph || (selectedGlyph === undefined && index === 0),
      onSelect: chooseGlyph,
      t,
    })),
  )

  const emojiInput = createElement('input', {
    type: 'text',
    className: 'dsh-leader-agent-icon-picker-input',
    value: emojiText,
    maxLength: MAX_PROJECT_ICON_EMOJI_LENGTH,
    placeholder: t('project.icon.placeholder'),
    'aria-label': t('project.icon.placeholder'),
    'data-modal-autofocus': '',
    spellCheck: false,
    autoComplete: 'off',
    onChange: (event) => changeEmoji(event.target.value),
    onKeyDown: (event) => {
      if (event.key === 'Enter' && event.isComposing !== true) {
        event.preventDefault()
        void submit()
      }
    },
  })

  const emojiPanel = createElement(
    'div',
    { className: 'dsh-leader-agent-icon-picker-emoji-panel' },
    createElement(
      'div',
      { className: 'dsh-leader-agent-icon-picker-input-row' },
      emojiInput,
    ),
    createElement(
      'div',
      {
        className: 'dsh-leader-agent-icon-picker-emoji-grid',
        role: 'listbox',
        'aria-label': t('project.icon.emoji'),
      },
      ...EMOJI_OPTIONS.map((emoji) => createElement(EmojiTile, {
        key: emoji,
        emoji,
        selected: selectedEmoji === emoji,
        onSelect: chooseEmoji,
      })),
    ),
  )

  const footer = createElement(
    'div',
    { className: 'dsh-leader-agent-icon-picker-foot' },
    createElement(
      'button',
      {
        type: 'button',
        className: 'dsh-leader-agent-icon-picker-reset',
        onClick: reset,
      },
      t('project.icon.reset'),
    ),
    createElement(
      'div',
      { className: 'dsh-leader-agent-icon-picker-actions' },
      createElement(
        'button',
        {
          type: 'button',
          className: 'dsh-leader-agent-icon-picker-button dsh-leader-agent-icon-picker-button-outline',
          onClick: onClose,
        },
        t('common.cancel'),
      ),
      createElement(
        'button',
        {
          type: 'button',
          className: 'dsh-leader-agent-icon-picker-button dsh-leader-agent-icon-picker-button-primary dsh-leader-agent-icon-picker-save',
          disabled: saving || validationError !== '',
          onClick: () => { void submit() },
        },
        t('project.icon.save'),
      ),
    ),
  )

  return createElement(ModalShell, {
    open: true,
    onClose,
    headless: true,
    compact: true,
    width: 452,
    title: t('project.icon.title'),
    closeLabel: t('common.close'),
    children: createElement(
      'div',
      {
        className: 'dsh-leader-agent-icon-picker',
        'aria-busy': saving ? 'true' : undefined,
      },
      createElement(
        'p',
        { className: 'dsh-leader-agent-icon-picker-sr-only' },
        t('project.icon.description', { name: project?.name ?? '' }),
      ),
      header,
      createElement(
        'div',
        { className: 'dsh-leader-agent-icon-picker-body' },
        mode === 'emoji' ? emojiPanel : glyphGrid,
      ),
      error === ''
        ? null
        : createElement(
            'div',
            { className: 'dsh-leader-agent-icon-picker-error', role: 'alert' },
            error,
          ),
      footer,
    ),
  })
}
