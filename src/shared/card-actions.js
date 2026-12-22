/**
 * 卡片上的合并与清理操作记录。
 *
 * 两项都是需要用户明确同意的受控操作：leader 只能提出申请；用户在交付看板
 * 批准后，当前 leader 收到通知，实际执行并回填结果。插件不代为执行 Git 合并
 * 或清理工作区，只保存申请、决定和结果，供工具、通知与看板共用。
 *
 * @module dsh-leader-agent/shared/card-actions
 */

import { boundSummary } from './worker-report.js'

export const CARD_ACTION_TYPES = Object.freeze(['merge', 'cleanup'])
export const CARD_ACTION_STATUSES = Object.freeze(['requested', 'approved', 'rejected', 'completed', 'failed'])
export const CARD_ACTION_DECISIONS = Object.freeze(['approve', 'reject'])

export const CARD_ACTION_LABELS = Object.freeze({ merge: '合并', cleanup: '清理' })

export const CARD_ACTION_STATUS_LABELS = Object.freeze({
  requested: '等待用户批准',
  approved: '用户已批准，等待 leader 执行并回填',
  rejected: '用户已拒绝',
  completed: '已完成',
  failed: '执行失败',
})

export const CARD_ACTION_SOURCE_KIND = 'dsh-leader-agent/card-action'

/**
 * 读一张卡上某项操作的受控记录；没有记录或形状不认识时返回 undefined。
 *
 * @param {object | undefined} card - 卡片
 * @param {'merge' | 'cleanup'} action - 操作种类
 * @returns {object | undefined} 操作记录
 */
export function cardActionRecord(card, action) {
  if (!CARD_ACTION_TYPES.includes(action)) return undefined
  const record = card?.[action]
  if (record === null || typeof record !== 'object' || Array.isArray(record)) return undefined
  if (!CARD_ACTION_STATUSES.includes(record.status)) return undefined
  return record
}

/**
 * 用户作出决定后唤醒当前 leader 的通知正文。
 *
 * @param {{ id: string, number: number, title: string }} card - 卡片身份
 * @param {'merge' | 'cleanup'} action - 操作种类
 * @param {'approve' | 'reject'} decision - 用户决定
 * @returns {{ summary: string, text: string }} 一行摘要与完整正文
 */
export function cardActionNotification(card, action, decision) {
  const label = CARD_ACTION_LABELS[action]
  const identity = `#${card.number}「${card.title}」`
  if (decision === 'reject') {
    return {
      summary: boundSummary(`用户拒绝了卡片 ${identity}的${label}申请`),
      text: `【卡片操作：用户拒绝】用户拒绝对卡片 ${identity}执行${label}。不要执行${label}，也不要把这张卡回填为${label}完成。`,
    }
  }
  return {
    summary: boundSummary(`用户批准了卡片 ${identity}的${label}申请`),
    text: [
      `【卡片操作：用户批准】用户已批准对卡片 ${identity}执行${label}。`,
      `请现在执行实际的${label}操作；插件不会代为执行。`,
      `完成后调用 update_card_action：id=${JSON.stringify(card.id)}，action=${JSON.stringify(action)}，transition="complete"，并在 summary 写明实际结果与验证证据。`,
      `执行失败则把 transition 设为 "fail"，在 summary 写明原因。用户批准不等于已完成，未回填前不要宣称${label}完成。`,
    ].join('\n'),
  }
}

/**
 * 构造卡片操作决定的 source。
 *
 * 审批通知是用户决定的投递，不属于 worker 完成回报，也不属于例行巡查。
 * `form: 'notice'` 让宿主用通用通知行呈现，摘要与机器事实可回看。
 *
 * @param {string} cardId - 卡片 id
 * @param {number} cardNumber - 卡片编号
 * @param {'merge' | 'cleanup'} action - 操作种类
 * @param {'approve' | 'reject'} decision - 用户决定
 * @param {string} summary - 一行摘要
 * @returns {object} source
 */
export function cardActionSource(cardId, cardNumber, action, decision, summary) {
  return {
    kind: CARD_ACTION_SOURCE_KIND,
    form: 'notice',
    summary: boundSummary(summary),
    cardAction: { cardId, cardNumber, action, decision },
  }
}
