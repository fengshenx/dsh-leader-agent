/**
 * 卡片详情浮层（点卡面打开）。
 *
 * 卡面是窄栏，只放得下标题、链接与槽位；spec 全文进详情。人工写操作有
 * **链接**、**删除**与**合并 / 清理决定**：链接经项目通道的 `updateCardLinks`
 * 整体替换；删除经 `deleteCard` 硬删；合并 / 清理经 `decideCardAction` 记录
 * 用户的批准或拒绝，实际执行与完成状态由当前 leader 回填。三项都先经看板
 * 的二次确认。完成、置顶、重命名仍归 leader 的卡片工具，界面不越权写。
 *
 * 浮层外壳（遮罩、Escape、焦点循环、关闭回焦）由 `modal-shell.js` 提供；这里用
 * `headless` 模式自带头部——标题就是卡片标题本身，「卡片详情」这种无信息标题
 * 不放。
 *
 * @module dsh-leader-agent/client/card-detail
 */

import { createElement, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ModalShell } from './modal-shell.js'
import {
  canDeleteCard,
  canEditCardLinks,
  detailSections,
  statusLabel,
} from './card-detail-view.js'
import { CardLinksEditor } from './card-links-editor.js'
import { cardKind } from './board-projection.js'
import { isJumpableLink, linkRowKey } from './link-row.js'
import { Markdown } from './markdown.js'
import { productIcon } from './icons.js'
import { ensureBoardStyles } from './board-styles.js'
import {
  canDecideCardAction,
  cardActionDecisionLabel,
  cardActionLabel,
  cardActionStatusLabel,
  cardActionViews,
} from './card-actions-view.js'

/**
 * 合并与清理的决定区：两种状态始终可见，只有等待用户决定且未在编辑链接时
 * 才出现批准 / 拒绝。批准表示允许 leader 执行，完成状态由宿主回填。
 *
 * @param {object} props - 组件属性
 * @param {object} props.card - 卡片
 * @param {object[]} props.views - cardActionViews 的结果
 * @param {boolean} props.editing - 是否正在编辑链接
 * @param {((action: 'merge' | 'cleanup', decision: 'approve' | 'reject') => void) | undefined} props.onDecide - 请求决定
 * @param {(key: string, params?: Record<string, unknown>) => string} props.t - 翻译函数
 * @returns {object} React 元素
 */
function CardActionsSection({ card, views, editing, onDecide, t }) {
  const decidable = !editing && typeof onDecide === 'function'
  return createElement(
    'section',
    { className: 'dsh-leader-agent-card-detail-section dsh-leader-agent-card-action-section' },
    createElement('div', { className: 'dsh-leader-agent-card-detail-section-title' }, t('card.action.section')),
    createElement(
      'div',
      { className: 'dsh-leader-agent-card-action-list' },
      views.map((view) => {
        const allowed = decidable && canDecideCardAction(card, view.action)
        return createElement(
          'div',
          {
            key: view.action,
            className: 'dsh-leader-agent-card-action',
            'data-card-action': view.action,
            'data-card-action-status': view.status,
          },
          createElement(
            'div',
            { className: 'dsh-leader-agent-card-action-head' },
            createElement('span', { className: 'dsh-leader-agent-card-action-name' }, cardActionLabel(view.action, t)),
            createElement(
              'span',
              { className: `dsh-leader-agent-card-action-status dsh-leader-agent-card-action-status-${view.status}` },
              cardActionStatusLabel(view.action, view.status, t),
            ),
          ),
          view.summary === null
            ? null
            : createElement('p', { className: 'dsh-leader-agent-card-action-summary' }, view.summary),
          allowed
            ? createElement(
                'div',
                { className: 'dsh-leader-agent-card-action-buttons' },
                ['approve', 'reject'].map((decision) => createElement(
                  'button',
                  {
                    key: decision,
                    type: 'button',
                    className: `dsh-leader-agent-card-action-button dsh-leader-agent-card-action-button-${decision}`,
                    'data-card-action-decision': decision,
                    onClick: () => { onDecide(view.action, decision) },
                  },
                  cardActionDecisionLabel(view.action, decision, t),
                )),
              )
            : null,
        )
      }),
    ),
  )
}

/**
 * 卡片详情浮层。
 *
 * @param {object} props - 组件属性
 * @param {object} props.card - 目标卡片
 * @param {() => void} props.onClose - 关闭
 * @param {(method: string, args: unknown[]) => Promise<unknown>} props.callRemote - 项目通道调用
 * @param {(card: object) => void} [props.onUpdated] - 链接保存成功后的新卡片
 * @param {() => void} [props.onDelete] - 请求删除当前卡片（由看板弹二次确认）
 * @param {(action: 'merge' | 'cleanup', decision: 'approve' | 'reject') => void} [props.onDecide] - 请求批准或拒绝合并 / 清理
 * @param {HTMLElement | null} [props.restoreFocus] - 关闭后焦点落点
 * @param {(key: string, params?: Record<string, unknown>) => string} props.t - 当前语言的翻译函数
 * @returns {object} React 元素
 */
export function CardDetail({ card, onClose, callRemote, onUpdated, onDelete, onDecide, restoreFocus = null, t }) {
  const [editing, setEditing] = useState(false)
  const editButton = useRef(null)
  const wasEditing = useRef(false)
  useEffect(() => {
    ensureBoardStyles()
  }, [])

  // 编辑态会把「编辑链接」按钮换成编辑器；取消或保存后要把焦点还给它，否则
  // 焦点落到 body，下一次 Tab 会被浮层焦点陷阱收边到「关闭」。
  useLayoutEffect(() => {
    if (editing) {
      wasEditing.current = true
      return
    }
    if (!wasEditing.current) return
    wasEditing.current = false
    editButton.current?.focus({ preventScroll: true })
  }, [editing])
  const sections = detailSections(card)
  const done = card?.status === 'done'
  const kind = cardKind(card)
  const editable = canEditCardLinks(card)
  const deletable = canDeleteCard(card)
  const actionViews = cardActionViews(card)

  /**
   * 保存链接。
   *
   * 失败直接抛给编辑态：它把原因挂在输入框下面，用户能照着改，不用关了
   * 重开浮层。
   *
   * @param {object[]} links - 规范化后的链接条目
   * @returns {Promise<void>} 保存完成
   */
  const saveLinks = useCallback(async (links) => {
    const updated = await callRemote('updateCardLinks', [card.id, links])
    onUpdated?.(updated)
    setEditing(false)
  }, [callRemote, card.id, onUpdated])

  return createElement(ModalShell, {
    open: true,
    onClose,
    title: card?.title ?? '',
    closeLabel: t('common.close'),
    headless: true,
    wide: true,
    restoreFocus,
    children: createElement(
      'div',
      { className: 'dsh-leader-agent-card-detail' },
      createElement(
        'div',
        { className: 'dsh-leader-agent-card-detail-header' },
        createElement('h2', { className: 'dsh-leader-agent-card-detail-title' }, card?.title ?? ''),
        createElement(
          'button',
          {
            type: 'button',
            className: 'dsh-leader-agent-card-detail-close',
            'aria-label': t('common.close'),
            onClick: onClose,
          },
          productIcon('close-outline', { size: 16 }),
        ),
      ),
      createElement(
        'div',
        { className: 'dsh-leader-agent-card-detail-meta' },
        createElement(
          'span',
          { className: 'dsh-leader-agent-card-detail-number' },
          `#${card?.number ?? '?'}`,
        ),
        kind === null
          ? null
          : createElement(
              'span',
              { className: 'dsh-leader-agent-card-detail-kind' },
              createElement('span', { className: 'dsh-leader-agent-card-detail-kind-separator' }, '/'),
              kind,
            ),
        createElement(
          'span',
          {
            className: `dsh-leader-agent-card-detail-status${done ? ' dsh-leader-agent-card-detail-status-done' : ''}`,
          },
          statusLabel(card?.status, t),
        ),
      ),
      createElement(
        'div',
        { className: 'dsh-leader-agent-card-detail-body' },
        createElement(CardActionsSection, { card, views: actionViews, editing, onDecide, t }),
        sections.spec !== null
          ? createElement(
              'section',
              { className: 'dsh-leader-agent-card-detail-section' },
              createElement('div', { className: 'dsh-leader-agent-card-detail-section-title' }, t('card.detail.spec')),
              createElement(
                'div',
                { className: 'dsh-leader-agent-card-detail-text' },
                createElement(Markdown, { source: sections.spec, t }),
              ),
            )
          : createElement('div', { className: 'dsh-leader-agent-card-detail-muted' }, t('card.detail.empty')),
        sections.links.length > 0 || editable
          ? createElement(
              'section',
              { className: 'dsh-leader-agent-card-detail-section' },
              createElement(
                'div',
                { className: 'dsh-leader-agent-card-detail-section-head' },
                createElement('div', { className: 'dsh-leader-agent-card-detail-section-title' }, t('card.detail.links')),
                editable && !editing
                  ? createElement(
                      'button',
                      {
                        ref: editButton,
                        type: 'button',
                        className: 'dsh-leader-agent-card-detail-section-action',
                        onClick: () => { setEditing(true) },
                      },
                      t('card.detail.editLinks'),
                    )
                  : null,
              ),
              editing
                ? createElement(CardLinksEditor, {
                    card,
                    onSave: saveLinks,
                    onCancel: () => { setEditing(false) },
                    t,
                  })
                : createElement(
                    'div',
                    { className: 'dsh-leader-agent-card-detail-links' },
                    sections.links.map((link, index) => {
                      const row = createElement(
                        'span',
                        { className: 'dsh-leader-agent-board-link-body' },
                        productIcon('link-outline', { size: 12 }),
                        createElement(
                          'span',
                          { className: 'dsh-leader-agent-board-link-label' },
                          link.label ?? '',
                        ),
                        link.purpose
                          ? createElement(
                              'span',
                              { className: 'dsh-leader-agent-card-detail-link-purpose' },
                              link.purpose,
                            )
                          : null,
                      )
                      return isJumpableLink(link)
                        ? createElement(
                            'a',
                            {
                              key: linkRowKey(link, index),
                              className: 'dsh-leader-agent-card-detail-link',
                              href: link.url,
                              target: '_blank',
                              rel: 'noreferrer',
                            },
                            row,
                          )
                        : createElement(
                            'div',
                            { key: linkRowKey(link, index), className: 'dsh-leader-agent-card-detail-link' },
                            row,
                          )
                    }),
                  ),
            )
          : null,
      ),
      deletable && !editing && typeof onDelete === 'function'
        ? createElement(
            'div',
            { className: 'dsh-leader-agent-card-detail-footer' },
            createElement(
              'button',
              {
                type: 'button',
                className: 'dsh-leader-agent-card-detail-delete',
                onClick: onDelete,
              },
              productIcon('trash-outline', { size: 14 }),
              t('card.detail.delete'),
            ),
          )
        : null,
    ),
  })
}
