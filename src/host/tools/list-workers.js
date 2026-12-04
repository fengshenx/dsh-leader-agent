/**
 * `list_workers` 工具：列本项目可用的 worker 会话，以及模型、状态、标签与挂卡。
 *
 * 输出是给 leader 读的**紧凑单行名册**：50 行要能塞进 12k 字符上限，所以不再
 * 逐字段多行展开。每行按预算显示尽可能多的标签（最新在前），超出 160 字符时
 * 用 `+N` 标出剩余条数；完整标签用 `list_workers({ sessionId })` 查。
 *
 * 只读：不唤醒 worker、不产生模型调用，也不改任何落盘状态。
 *
 * @module dsh-leader-agent/host/tools/list-workers
 */

import { clipText, truncationMarker } from '../../shared/truncate.js'
import { charLength } from '../worker-tags.js'

/** 默认列出多少个 worker：覆盖常见项目，又不至于把名册撑满 leader 上下文。 */
const DEFAULT_LIMIT = 20
/** `limit` 上限：输出上限，不是生命周期上限。 */
const MAX_LIMIT = 50
/** 名字与卡标题是 leader 自造输入（只校验非空），渲染时按上限截断。 */
const NAME_LIMIT = 80
const CARD_TITLE_LIMIT = 80
/** 每行标签的显示预算（字符）；超出时显示最新几条 + `+N`。 */
const TAG_LIMIT = 160
/** 整张名册的硬上限：50 行紧凑单行 + 尾部提示要能塞进去。 */
const OUTPUT_LIMIT = 12_000
/** 「在跑」口径是固定尾部提示：整块丢 worker 条目时不能被切掉。 */
const RUNNING_NOTE = '（「在跑」只统计你派出的轮次；人下钻跟 worker 聊的那一轮不算，别据此判断能否立刻续聊。）'

/**
 * 把模型来源写成给 leader 看的一段话。
 *
 * @param {string | undefined} source - `spawn` / `slot` / `leader` / `live`
 * @returns {string | undefined} 来源描述；未知来源不编
 */
function describeSource(source) {
  if (source === 'spawn') return '派工参数'
  if (source === 'slot') return '槽位默认'
  if (source === 'leader') return 'leader 当前模型'
  if (source === 'live') return '当前会话'
  return undefined
}


/**
 * 渲染一行的标签：最新在前，按字符预算尽量多显示，剩余条数用 `+N` 标出。
 *
 * 只显示最近一条 card 标签会把能力标签藏起来；但全部展开又可能撑爆 12k。这里
 * 按 TAG_LIMIT 选整条标签，不切半条；`sessionId` 单查时显示全部。
 *
 * @param {string[]} tags - 标签数组（旧→新）
 * @param {object} [options] - 选项
 * @param {boolean} [options.fullTags] - 是否显示全部
 * @returns {string} 标签文本
 */
function renderTags(tags, { fullTags = false } = {}) {
  if (fullTags) return tags.join('、')
  const ordered = [...tags].reverse()
  const shown = []
  let used = 0
  for (const tag of ordered) {
    const next = shown.length === 0 ? charLength(tag) : used + 1 + charLength(tag)
    if (shown.length > 0 && next > TAG_LIMIT) break
    shown.push(tag)
    used = next
  }
  const suffix = shown.length < tags.length ? ` +${tags.length - shown.length}` : ''
  return `${shown.join('、')}${suffix}`
}

/**
 * 渲染一个 worker 的紧凑单行。
 *
 * @param {object} worker - 名册条目
 * @param {object} [options] - 选项
 * @param {boolean} [options.fullTags] - 是否显示全部标签（按 sessionId 单查时）
 * @returns {string} 一行文本
 */
function renderWorker(worker, { fullTags = false } = {}) {
  const name = clipText(worker.name, NAME_LIMIT, '；名字在派工时设置')
  const parts = [`- worker「${name}」 会话 ${worker.sessionId}`]
  const model = worker.model === undefined
    ? '模型：（未记录）'
    : `模型 ${worker.model}${worker.effort === undefined ? '' : `（effort ${worker.effort}）`}${
      (() => {
        const source = describeSource(worker.modelSource)
        return source === undefined ? '' : `（来自${source}）`
      })()
    }`
  parts.push(model)
  const status = worker.running === true
    ? `在跑${typeof worker.runningSince === 'number' ? `（自 ${new Date(worker.runningSince).toISOString()} 起）` : ''}`
    : '空闲'
  parts.push(`状态 ${status}${worker.cold === true ? '（冷）' : ''}`)
  const active = typeof worker.lastActiveAt === 'number'
    ? new Date(worker.lastActiveAt).toISOString()
    : '未知'
  const used = typeof worker.lastUsedAt === 'number'
    ? new Date(worker.lastUsedAt).toISOString()
    : '未知'
  parts.push(active === used ? `活跃 ${active}` : `活跃 ${active}；最后使用 ${used}`)
  const tags = Array.isArray(worker.tags) ? worker.tags : []
  if (tags.length > 0) {
    parts.push(`标签 ${renderTags(tags, { fullTags })}`)
  }
  if (worker.cards.length > 0) {
    parts.push(`挂卡 ${worker.cards.map((card) => (
      `#${card.number} ${clipText(card.title, CARD_TITLE_LIMIT, '；完整标题请查卡')}（${card.slot}）`
    )).join('、')}`)
  }
  return parts.join(' | ')
}

/**
 * 把名册渲染成给模型看的文本。
 *
 * 返回值带实际渲染条数与截断后的 `nextCursor`；调用方自己组装，renderer 不再
 * 改写传入的 roster（共享/冻结对象也安全）。
 *
 * @param {object} roster - 名册
 * @param {{ workers: object[], total?: number, archivedKnown: boolean, nextCursor?: string, cursorFor?: (shown: number) => string | undefined, includeRetired?: boolean, sort?: string }} roster.data - 字段
 * @param {object} [options] - 选项
 * @param {boolean} [options.fullTags] - 是否显示全部标签
 * @returns {{ text: string, shown: number, nextCursor: string | undefined }} 文本、实际条数与下一页游标
 */
export function renderWorkerList(roster, { fullTags = false } = {}) {
  const {
    workers,
    total = workers.length,
    archivedKnown,
    nextCursor,
    cursorFor,
    includeRetired = false,
    sort = 'recent',
  } = roster
  if (workers.length === 0) {
    return { text: '本项目目前没有可用的 worker（未归档）。用 spawn_worker 派第一个工，或确认它们是否已经被归档。', shown: 0, nextCursor: undefined }
  }
  const order = sort === 'registered' ? '按登记顺序' : '最近活跃在前'
  const scope = includeRetired ? '含退休记录' : '未归档'
  const headerFor = (shown) => total > shown
    ? `本项目可用的 worker 共 ${total} 个（${scope}，${order}），这里列出 ${shown} 个：`
    : `本项目可用的 worker 共 ${total} 个（${scope}，${order}）：`
  const tailFor = (shown) => {
    const cursor = typeof cursorFor === 'function' ? cursorFor(shown) : nextCursor
    return [
      total > shown
        ? `（还有 ${total - shown} 个未列出；${cursor === undefined ? '用 tag 过滤' : `用 nextCursor 继续：\`${cursor}\``}。）`
        : undefined,
      archivedKnown ? undefined : '（当前组合读不到归档集合，列表可能包含已归档会话）',
      RUNNING_NOTE,
    ].filter((line) => line !== undefined)
  }
  const blocks = workers.map((worker) => renderWorker(worker, { fullTags }))
  const full = [headerFor(workers.length), ...blocks, ...tailFor(workers.length)].join('\n')
  if (full.length <= OUTPUT_LIMIT) {
    return { text: full, shown: workers.length, nextCursor }
  }
  const marker = truncationMarker(full.length, '；用 tag 过滤或 nextCursor 聚焦更少的 worker')
  // 尾部先占位；超限时从最久未用的条目整块丢，不切半条。至少留一条：单条
  // worker 自己就超过 12k 时，把这一条压短并明确标注，而不是渲染空名册。
  let shown = workers.length
  let text = full
  while (text.length > OUTPUT_LIMIT && shown > 1) {
    shown -= 1
    text = [headerFor(shown), ...blocks.slice(0, shown), marker, ...tailFor(shown)].join('\n')
  }
  if (text.length > OUTPUT_LIMIT) {
    const tail = [marker, ...tailFor(1)].join('\n')
    const prefix = headerFor(1)
    const budget = OUTPUT_LIMIT - prefix.length - tail.length - 2
    const block = clipText(blocks[0], Math.max(0, budget), '；单条 worker 过长，已截断——用 sessionId 单查')
    text = [prefix, block, tail].join('\n')
  }
  const resolvedNext = shown < workers.length
    ? (typeof cursorFor === 'function' ? cursorFor(shown) : nextCursor)
    : nextCursor
  return { text, shown, nextCursor: resolvedNext }
}

/**
 * 创建 `list_workers` 工具定义。
 *
 * @param {object} options - 工具选项
 * @param {{ listWorkers: (input: object) => Promise<object> }} options.dispatcher - 派工器
 * @returns {object} dsh 工具定义
 */
export function createListWorkersTool({ dispatcher }) {
  return {
    name: 'list_workers',
    description:
      '列出本项目里由你派出的 worker 会话：会话 id、名字、当前模型与 effort、运行状态、最后活跃、标签与挂着的卡。按最近活跃排序；标签按行内预算显示最新几条，可用 tag/tagPrefix 过滤，sessionId 单查完整标签，sort=registered + cursor 稳定翻页。只读，不唤醒 worker、不产生模型调用。「在跑」只统计你派出的轮次，人下钻聊的那一轮不算。',
    parameters: {
      type: 'object',
      properties: {
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: MAX_LIMIT,
          description: `最多列出多少个 worker（默认 ${DEFAULT_LIMIT}，最大 ${MAX_LIMIT}）`,
        },
        tag: {
          type: 'string',
          description: '可选：精确匹配一个标签（大小写不敏感）。例如手写能力标签 video，或 ref 标签。',
        },
        tagPrefix: {
          type: 'string',
          description: '可选：按标签前缀匹配（大小写不敏感）。查某张卡的标签用 card#42:（带冒号，避免命中 card#420）。',
        },
        sessionId: {
          type: 'string',
          description: '可选：只列这一条，并显示完整标签（不受每行 +N 截断）。',
        },
        sort: {
          type: 'string',
          enum: ['recent', 'registered'],
          description: '可选：recent（默认，按最后活跃降序）或 registered（按登记时间降序，配 cursor 翻页）。',
        },
        cursor: {
          type: 'string',
          description: '可选：上一页返回的 nextCursor；必须与 sort 一致。不要用 offset 模拟翻页。',
        },
        includeRetired: {
          type: 'boolean',
          description: '可选：是否包含退休记录（默认不列）。用 tag 找回退休 worker 时传 true。',
        },
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const parent = exec?.agent
      if (parent === undefined) {
        throw new Error('list_workers: 需要调用方 agent 才能列 worker')
      }
      const limit = args?.limit ?? DEFAULT_LIMIT
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
        throw new Error(`list_workers: limit 必须是 1–${MAX_LIMIT} 的整数`)
      }
      for (const field of ['tag', 'tagPrefix', 'sessionId', 'cursor']) {
        if (args?.[field] !== undefined && typeof args[field] !== 'string') {
          throw new Error(`list_workers: ${field} 必须是字符串`)
        }
      }
      const sort = args?.sort ?? 'recent'
      if (sort !== 'recent' && sort !== 'registered') {
        throw new Error('list_workers: sort 必须是 recent 或 registered')
      }
      const result = await dispatcher.listWorkers({
        parent,
        limit,
        ...args?.tag === undefined ? {} : { tag: args.tag },
        ...args?.tagPrefix === undefined ? {} : { tagPrefix: args.tagPrefix },
        ...args?.sessionId === undefined ? {} : { sessionId: args.sessionId },
        ...args?.cursor === undefined ? {} : { cursor: args.cursor },
        ...args?.includeRetired === undefined ? {} : { includeRetired: args.includeRetired === true },
        sort,
      })
      return renderWorkerList(result, { fullTags: args?.sessionId !== undefined }).text
    },
  }
}
