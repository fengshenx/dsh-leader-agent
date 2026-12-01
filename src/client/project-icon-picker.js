/**
 * 项目图标选择浮层。
 *
 * 入口在项目行「更多」菜单的「更改图标」。浮层给两类选择：九宫格内置字形，和
 * 任意单个 emoji。选择只改本地草稿，点「保存」才写回项目记录——挑图标时不应该
 * 每点一下就落盘一次。
 *
 * 外观照宿主的设计变量：材质、圆角、选中色都取 `--dsw-*`，外壳复用
 * `modal-shell.js`（与宿主 Modal 同源的遮罩、Escape、焦点循环与关闭回焦）。
 *
 * @module dsh-leader-agent/client/project-icon-picker
 */

import { createElement, useLayoutEffect, useState } from 'react'
import { ModalShell } from './modal-shell.js'
import { productIcon } from './icons.js'
import { projectIconElement } from './project-icon.js'
import { projectRemoteErrorText } from './project-remote.js'
import { ensureStyleSheet } from './style-sheet.js'
import {
  DEFAULT_PROJECT_ICON,
  DEFAULT_PROJECT_ICON_GLYPH,
  MAX_PROJECT_ICON_EMOJI_LENGTH,
  normalizeProjectIcon,
  readProjectIcon,
} from '../shared/project-icons.js'

const STYLE_ID = 'dsh-leader-agent-project-icon-picker'

/** 字形名 → 无障碍名与 `title` 的 locale key。 */
const GLYPH_LABEL_KEYS = Object.freeze({
  'apps-add-outline': 'project.icon.glyph.default',
  'code-outline': 'project.icon.glyph.code',
  'checklist-outline': 'project.icon.glyph.checklist',
  'goal-outline': 'project.icon.glyph.goal',
  'gauge-outline': 'project.icon.glyph.gauge',
  'database-outline': 'project.icon.glyph.database',
  'light-outline': 'project.icon.glyph.light',
  'sparkle': 'project.icon.glyph.sparkle',
  'users-outline': 'project.icon.glyph.users',
})

/** emoji 快捷入口；输入框仍接受任意单个 emoji。 */
const EMOJI_OPTIONS = Object.freeze(['📁', '🚀', '🧪', '🎨', '⚙️', '📊', '🤖', '🌱'])

const STYLE_TEXT = `
.dsh-leader-agent-project-emoji {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 1;
}
.dsh-leader-agent-icon-picker {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.dsh-leader-agent-icon-picker-preview {
  display: flex;
  align-items: center;
  gap: 12px;
}
.dsh-leader-agent-icon-picker-preview-tile {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-primary);
}
.dsh-leader-agent-icon-picker-preview-tile[data-invalid='true'] {
  opacity: 0.35;
}
.dsh-leader-agent-icon-picker-preview-label {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-caption, var(--dsw-alias-label-tertiary));
}
.dsh-leader-agent-icon-picker-section-title {
  margin-bottom: 8px;
  font-size: 12px;
  line-height: 18px;
  font-weight: 400;
  color: var(--dsw-alias-label-caption, var(--dsw-alias-label-tertiary));
}
.dsh-leader-agent-icon-picker-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}
.dsh-leader-agent-icon-picker-tile,
.dsh-leader-agent-icon-picker-emoji {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: none;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  transition: background-color 120ms var(--ds-ease-in-out, ease), box-shadow 120ms var(--ds-ease-in-out, ease), color 120ms var(--ds-ease-in-out, ease);
}
.dsh-leader-agent-icon-picker-tile {
  height: 48px;
}
.dsh-leader-agent-icon-picker-emoji {
  height: 32px;
  font-size: 18px;
  line-height: 1;
}
@media (hover: hover) {
  .dsh-leader-agent-icon-picker-tile:hover,
  .dsh-leader-agent-icon-picker-emoji:hover {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-primary);
  }
}
.dsh-leader-agent-icon-picker-tile[data-selected='true'],
.dsh-leader-agent-icon-picker-emoji[data-selected='true'] {
  background: var(--dsw-alias-interactive-bg-hover);
  box-shadow: inset 0 0 0 1px var(--dsw-alias-state-business-primary);
  color: var(--dsw-alias-state-business-primary);
}
.dsh-leader-agent-icon-picker-tile:focus-visible,
.dsh-leader-agent-icon-picker-emoji:focus-visible,
.dsh-leader-agent-icon-picker-input:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 2px;
}
.dsh-leader-agent-icon-picker-emoji-row {
  display: grid;
  grid-template-columns: repeat(8, minmax(0, 1fr));
  gap: 4px;
}
.dsh-leader-agent-icon-picker-input {
  box-sizing: border-box;
  width: 100%;
  height: 36px;
  margin-top: 8px;
  padding: 0 10px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 14px;
  line-height: 22px;
}
.dsh-leader-agent-icon-picker-input::placeholder {
  color: var(--dsw-alias-label-caption, var(--dsw-alias-label-tertiary));
}
.dsh-leader-agent-icon-picker-error {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-state-error-primary);
}
@media (prefers-reduced-motion: reduce) {
  .dsh-leader-agent-icon-picker-tile,
  .dsh-leader-agent-icon-picker-emoji {
    transition: none;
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
 * 图标选择浮层。组件只在打开时挂载，关闭即卸载，草稿从项目当前图标重新开始。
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
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  // 布局期注入：浮层是点击后才出现的，等 effect 注入会闪一帧无样式。
  useLayoutEffect(() => { ensureStyles() }, [])
  const customEmoji = draft.kind === 'emoji'
  const parsed = normalizeProjectIcon(draft.kind, draft.value)
  const previewIcon = parsed.ok && parsed.icon !== undefined ? parsed.icon : DEFAULT_PROJECT_ICON

  /**
   * 保存草稿。
   * @returns {Promise<void>} 完成
   */
  const submit = async () => {
    if (saving) return
    const check = normalizeProjectIcon(draft.kind, draft.value)
    if (!check.ok) {
      setError(check.reason === 'empty' ? t('project.icon.error.empty') : t('project.icon.error.emoji'))
      return
    }
    const icon = check.icon
    const isDefault = icon !== undefined
      && icon.kind === 'glyph'
      && icon.value === DEFAULT_PROJECT_ICON_GLYPH
    setSaving(true)
    setError('')
    try {
      await onSave(isDefault ? 'default' : icon.kind, isDefault ? '' : icon.value)
      onClose()
    } catch (reason) {
      setError(projectRemoteErrorText(reason, t, 'project.icon.error.save'))
      setSaving(false)
    }
  }

  const glyphTiles = Object.entries(GLYPH_LABEL_KEYS).map(([glyph, labelKey]) => {
    const selected = draft.kind === 'glyph' && draft.value === glyph
    const label = t(labelKey)
    return createElement(
      'button',
      {
        key: glyph,
        type: 'button',
        className: 'dsh-leader-agent-icon-picker-tile',
        'data-icon-glyph': glyph,
        'data-selected': selected ? 'true' : undefined,
        'aria-pressed': selected,
        'aria-label': label,
        title: label,
        'data-modal-autofocus': selected && !customEmoji ? '' : undefined,
        onClick: () => {
          setDraft({ kind: 'glyph', value: glyph })
          setError('')
        },
      },
      productIcon(glyph, { size: 20 }),
    )
  })

  const emojiTiles = EMOJI_OPTIONS.map((emoji) => {
    const selected = draft.kind === 'emoji' && draft.value === emoji
    return createElement(
      'button',
      {
        key: emoji,
        type: 'button',
        className: 'dsh-leader-agent-icon-picker-emoji',
        'data-icon-emoji': emoji,
        'data-selected': selected ? 'true' : undefined,
        'aria-pressed': selected,
        'aria-label': emoji,
        title: emoji,
        onClick: () => {
          setDraft({ kind: 'emoji', value: emoji })
          setError('')
        },
      },
      emoji,
    )
  })

  return createElement(ModalShell, {
    open: true,
    onClose,
    title: t('project.icon.title'),
    closeLabel: t('common.cancel'),
    description: t('project.icon.description', { name: project?.name ?? '' }),
    children: createElement(
      'div',
      { className: 'dsh-leader-agent-icon-picker' },
      createElement(
        'div',
        { className: 'dsh-leader-agent-icon-picker-preview' },
        createElement(
          'span',
          {
            className: 'dsh-leader-agent-icon-picker-preview-tile',
            'data-invalid': parsed.ok ? undefined : 'true',
          },
          projectIconElement(previewIcon, { size: 26 }),
        ),
        createElement(
          'span',
          { className: 'dsh-leader-agent-icon-picker-preview-label' },
          t('project.icon.preview'),
        ),
      ),
      createElement(
        'div',
        null,
        createElement(
          'div',
          { className: 'dsh-leader-agent-icon-picker-section-title' },
          t('project.icon.builtin'),
        ),
        createElement(
          'div',
          {
            className: 'dsh-leader-agent-icon-picker-grid',
            role: 'group',
            'aria-label': t('project.icon.builtin'),
          },
          glyphTiles,
        ),
      ),
      createElement(
        'div',
        null,
        createElement(
          'div',
          { className: 'dsh-leader-agent-icon-picker-section-title' },
          t('project.icon.emoji'),
        ),
        createElement(
          'div',
          {
            className: 'dsh-leader-agent-icon-picker-emoji-row',
            role: 'group',
            'aria-label': t('project.icon.emoji'),
          },
          emojiTiles,
        ),
        createElement('input', {
          type: 'text',
          className: 'dsh-leader-agent-icon-picker-input',
          value: customEmoji ? draft.value : '',
          maxLength: MAX_PROJECT_ICON_EMOJI_LENGTH,
          placeholder: t('project.icon.placeholder'),
          'aria-label': t('project.icon.placeholder'),
          'data-modal-autofocus': customEmoji ? '' : undefined,
          spellCheck: false,
          autoComplete: 'off',
          onChange: (event) => {
            setDraft({ kind: 'emoji', value: event.target.value })
            setError('')
          },
          onKeyDown: (event) => {
            if (event.key === 'Enter' && event.isComposing !== true) {
              event.preventDefault()
              void submit()
            }
          },
        }),
      ),
      error === ''
        ? null
        : createElement(
            'div',
            { className: 'dsh-leader-agent-icon-picker-error', role: 'alert' },
            error,
          ),
    ),
    footer: [
      createElement('button', {
        key: 'cancel',
        type: 'button',
        className: 'dsh-leader-agent-modal-button dsh-leader-agent-modal-button-outline',
        disabled: saving,
        onClick: onClose,
      }, t('common.cancel')),
      createElement('button', {
        key: 'save',
        type: 'button',
        className: 'dsh-leader-agent-modal-button dsh-leader-agent-modal-button-outline dsh-leader-agent-icon-picker-save',
        disabled: saving,
        onClick: () => { void submit() },
      }, t('project.icon.save')),
    ],
  })
}
