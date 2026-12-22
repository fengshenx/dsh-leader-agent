/**
 * 合并与清理动作的只读投影与文案映射。
 *
 * 动作状态以宿主卡片上的独立字段为准；这里只做白名单归一与展示选择。
 * 卡面常显合并与清理，以动作名或带动作归属的状态文案区分未申请、待确认和执行结果。
 *
 * @module dsh-leader-agent/client/card-actions-view
 */

const ACTIONS = Object.freeze(['merge', 'cleanup'])
const STATUSES = new Set(['requested', 'approved', 'rejected', 'completed', 'failed'])

/** 动作到各自文案键的映射；保留字面量，locale 门禁才能静态看到所有 key。 */
const ACTION_COPY = Object.freeze({
  merge: Object.freeze({
    label: 'card.action.merge',
    completed: 'card.action.completed.merge',
    pending: 'card.action.pending.merge',
    approve: 'card.action.approve.merge',
    reject: 'card.action.reject.merge',
    approveDescription: 'card.action.confirm.approve.merge',
    rejectDescription: 'card.action.confirm.reject.merge',
  }),
  cleanup: Object.freeze({
    label: 'card.action.cleanup',
    completed: 'card.action.completed.cleanup',
    pending: 'card.action.pending.cleanup',
    approve: 'card.action.approve.cleanup',
    reject: 'card.action.reject.cleanup',
    approveDescription: 'card.action.confirm.approve.cleanup',
    rejectDescription: 'card.action.confirm.reject.cleanup',
  }),
})

const STATUS_COPY = Object.freeze({
  none: 'card.action.status.none',
  requested: 'card.action.status.requested',
  approved: 'card.action.status.approved',
  rejected: 'card.action.status.rejected',
  failed: 'card.action.status.failed',
})

/**
 * 把卡片上的 merge 与 cleanup 归一成固定顺序的两个视图。
 *
 * 字段缺失或状态不认识时退回未申请；说明为空白时不显示说明。
 *
 * @param {object | null | undefined} card - 卡片
 * @returns {{ action: 'merge' | 'cleanup', status: string, summary: string | null }[]} 两个动作视图
 */
export function cardActionViews(card) {
  return ACTIONS.map((action) => {
    const raw = card?.[action]
    const valid = raw !== null && typeof raw === 'object'
    const status = valid && STATUSES.has(raw.status) ? raw.status : 'none'
    const text = valid && typeof raw.summary === 'string' ? raw.summary.trim() : ''
    return {
      action,
      status,
      summary: status !== 'none' && text !== '' ? text : null,
    }
  })
}

/**
 * 是否可由当前用户对这张卡的这个动作作出批准或拒绝。
 *
 * @param {object | null | undefined} card - 卡片
 * @param {'merge' | 'cleanup'} action - 动作
 * @returns {boolean} 是否显示决定入口
 */
export function canDecideCardAction(card, action) {
  if (typeof card?.id !== 'string' || card.id === '') return false
  if (!Object.hasOwn(ACTION_COPY, action)) return false
  return card[action]?.status === 'requested'
}

/**
 * 动作名。
 *
 * @param {'merge' | 'cleanup'} action - 动作
 * @param {(key: string, params?: Record<string, unknown>) => string} t - 翻译函数
 * @returns {string} 动作名
 */
export function cardActionLabel(action, t) {
  return t(ACTION_COPY[action].label)
}

/**
 * 动作状态。completed 按动作给出「已合并 / 已清理」，其他状态用通用文案。
 *
 * @param {'merge' | 'cleanup'} action - 动作
 * @param {string} status - 归一后的状态
 * @param {(key: string, params?: Record<string, unknown>) => string} t - 翻译函数
 * @returns {string} 状态文案
 */
export function cardActionStatusLabel(action, status, t) {
  if (status === 'completed') return t(ACTION_COPY[action].completed)
  return t(STATUS_COPY[status] ?? STATUS_COPY.none)
}

/**
 * 批准或拒绝按钮上的明确动作文案。
 *
 * @param {'merge' | 'cleanup'} action - 动作
 * @param {'approve' | 'reject'} decision - 决定
 * @param {(key: string, params?: Record<string, unknown>) => string} t - 翻译函数
 * @returns {string} 按钮文案
 */
export function cardActionDecisionLabel(action, decision, t) {
  const copy = ACTION_COPY[action]
  return t(decision === 'approve' ? copy.approve : copy.reject)
}

/**
 * 二次确认框的说明：点明卡片与动作，并区分批准和实际完成。
 *
 * @param {object} card - 卡片
 * @param {'merge' | 'cleanup'} action - 动作
 * @param {'approve' | 'reject'} decision - 决定
 * @param {(key: string, params?: Record<string, unknown>) => string} t - 翻译函数
 * @returns {string} 确认说明
 */
export function describeCardActionDecision(card, action, decision, t) {
  const copy = ACTION_COPY[action]
  return t(decision === 'approve' ? copy.approveDescription : copy.rejectDescription, {
    number: card?.number ?? '?',
    title: card?.title ?? '',
  })
}

/**
 * 卡面只读标记：两项动作始终各有一个状态，未申请用动作名，其余状态用带动作归属的短文案。
 *
 * @param {object | null | undefined} card - 卡片
 * @param {(key: string, params?: Record<string, unknown>) => string} t - 翻译函数
 * @returns {{ action: 'merge' | 'cleanup', status: 'none' | 'requested' | 'approved' | 'rejected' | 'completed' | 'failed', label: string }[]} 卡面标记
 */
export function cardActionMarks(card, t) {
  return cardActionViews(card).map((view) => {
    const actionLabel = t(ACTION_COPY[view.action].label)
    let label = actionLabel
    if (view.status === 'requested') label = t(ACTION_COPY[view.action].pending)
    else if (view.status === 'completed') label = t(ACTION_COPY[view.action].completed)
    else if (view.status !== 'none') label = actionLabel + ' · ' + cardActionStatusLabel(view.action, view.status, t)
    return { action: view.action, status: view.status, label }
  })
}
