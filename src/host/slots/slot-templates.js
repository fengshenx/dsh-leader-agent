/**
 * 项目角色槽位的配置解析。
 *
 * 槽位配置放在项目目录下的 `SLOTS.md`：文件顶部用 YAML frontmatter 的
 * `slots:` 声明每个槽位的显示名，正文按 `## <槽位名>` 分节，是该槽位角色的
 * 方法与人设。leader 会话通过卡片把执行会话绑到某个槽位，被绑会话的每一轮
 * turn 都会注入对应槽位的正文。
 *
 * 槽位名是机器标识（小写 ASCII），显示名是给人看的：`label` 只进入界面，不进
 * 卡片 `slots` 的键、注入文本与反查索引。客户端经项目远程通道取这份显示名字典
 * （`src/host/projects/remote.js` 的 `projectSlots`）。
 *
 * 本模块**只读不写** `SLOTS.md`——用户与 leader 用常规的 Write/Edit 工具维护它。
 *
 * @module dsh-leader-agent/host/slots/slot-templates
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseFrontmatter } from '../../shared/frontmatter.js'

/** 槽位配置文件名，位于项目目录下。 */
export const SLOT_TEMPLATE_FILE = 'SLOTS.md'

/**
 * 槽位名的合法形态。
 *
 * 槽位名是**机器标识**：`SLOTS.md` 的分节名、卡片 `slots` 的 JSON 键、槽位
 * 注入的反查键都用它。界面上的显示名不在这一层——项目在 frontmatter 的
 * `slots:` 下声明，没声明时由 client 回落 locale 字典（`src/client/locales.js`）。
 * 限制为小写 ASCII，保证同一份配置在任何语言环境下都是同一个键。
 */
const SLOT_NAME_PATTERN = /^[a-z0-9_-]{1,32}$/

/** 显示名的长度上限。它只进界面，不需要容纳长句。 */
const MAX_SLOT_LABEL_LENGTH = 64

/** 槽位默认模型的长度上限。只防误把整段说明写进字段。 */
const MAX_SLOT_MODEL_LENGTH = 200

/** 槽位默认 effort 的长度上限。effort 是适配器定义的短标识。 */
const MAX_SLOT_EFFORT_LENGTH = 64

/**
 * 判断槽位名是否合法。
 *
 * 卡片工具与 `SLOTS.md` 解析共用这一条规则：两边对合法名的口径必须一致，
 * 否则卡片上绑了一个名字、解析器却整节忽略，注入静默变成空串。
 *
 * @param {unknown} name - 候选槽位名
 * @returns {boolean} 是否合法
 */
export function isValidSlotName(name) {
  return typeof name === 'string' && SLOT_NAME_PATTERN.test(name)
}

/**
 * 零合法槽位时回落的默认槽位名。
 *
 * 默认单角色 dev 由同一个 worker 完成实现、自查、修复与交付；独立审核只在项目
 * 自行声明 review 等槽位且用户明确要求时另派。需求讨论由 leader 在派工前自己完成，
 * 不占一个槽位。回落而非留空，是为了让没写 `SLOTS.md` 的项目仍有一份可用的槽位骨架。
 */
export const DEFAULT_SLOT_NAMES = Object.freeze(['dev'])

/**
 * 读一个槽位元数据字段。
 *
 * 空字符串按未声明处理（与 `label` 的口径一致）；形状不对或超长记进 `issues`，
 * 由调用方决定告警与派工时的拒绝。非法值一律不进入槽位配置。
 *
 * @param {Record<string, unknown>} entry - frontmatter 里的槽位条目
 * @param {string} field - 字段名
 * @param {number} maxLength - 长度上限
 * @param {string[]} issues - 本轮发现的问题
 * @returns {string | undefined} 合法值
 */
function readSlotField(entry, field, maxLength, issues) {
  const raw = entry[field]
  if (raw === undefined || raw === '') return undefined
  if (typeof raw !== 'string') {
    issues.push(`${field} 必须是字符串`)
    return undefined
  }
  const value = raw.trim()
  if (value === '') return undefined
  if (value.length > maxLength) {
    issues.push(`${field} 超过 ${maxLength} 字符`)
    return undefined
  }
  return value
}

/**
 * 从 frontmatter 的 `slots` 字段读显示名与默认模型。
 *
 * 只认一层嵌套（`slots.<槽位名>.<字段>`）。非法槽位名、非对象条目与空值都跳过
 * ——按未声明处理，界面回落 locale 字典或槽位名，模型回落 leader 当前模型。
 *
 * @param {unknown} slots - frontmatter 的 `slots` 值
 * @returns {Map<string, { label?: string, model?: string, effort?: string, issues: string[] }>} 槽位元数据
 */
function readSlotMetadata(slots) {
  const metadata = new Map()
  if (slots === null || typeof slots !== 'object' || Array.isArray(slots)) return metadata
  for (const [name, entry] of Object.entries(slots)) {
    if (!isValidSlotName(name)) continue
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue
    const issues = []
    const label = entry.label
    const validLabel = typeof label === 'string' && label !== '' && label.length <= MAX_SLOT_LABEL_LENGTH
      ? label
      : undefined
    const model = readSlotField(entry, 'model', MAX_SLOT_MODEL_LENGTH, issues)
    const effort = readSlotField(entry, 'effort', MAX_SLOT_EFFORT_LENGTH, issues)
    metadata.set(name, {
      ...validLabel === undefined ? {} : { label: validLabel },
      ...model === undefined ? {} : { model },
      ...effort === undefined ? {} : { effort },
      issues,
    })
  }
  return metadata
}

/**
 * 解析 `SLOTS.md` 内容。
 *
 * 显示名读 frontmatter 的 `slots.<槽位名>.label`；正文分节规则：行首
 * `## <名字>` 开启一个新槽位节，其后的行归属该节。同名槽位先见为准（后面的
 * 同名节整节忽略），非法名开启的节整节忽略。空正文是合法条目，`body` 为空串
 * ——「槽位存在但没写内容」与「槽位不存在」是两回事。frontmatter 里声明了但
 * 正文没有节的槽位不成立：正文才是槽位存在的依据。
 *
 * 非法分节名与 frontmatter 冲突不在这里报：本模块只解析，报不报、怎么报由
 * `loadSlotTemplates` 决定（那里有按目录去重的控制）。
 *
 * @param {string} content - 文件内容
 * @returns {{ slots: Map<string, { label?: string, model?: string, effort?: string, issues?: string[], body: string }>, invalidNames: string[], warnings: string[] }} 槽位配置、被忽略的非法节名与 frontmatter 冲突
 */
export function parseSlotTemplates(content) {
  const slots = new Map()
  /** @type {string[]} */
  const invalidNames = []
  if (typeof content !== 'string') return { slots, invalidNames, warnings: [] }
  const { data, body, warnings } = parseFrontmatter(content)
  const metadata = readSlotMetadata(data.slots)
  /** @type {{ name: string, lines: string[] }[]} 已开启的合法节 */
  const sections = []
  /** @type {{ name: string, lines: string[] } | undefined} 当前正在收集的节 */
  let current
  for (const line of body.split(/\r?\n/)) {
    const heading = /^##[ \t]+(.+?)[ \t]*$/.exec(line)
    if (heading !== null) {
      const name = heading[1].trim()
      if (!isValidSlotName(name)) {
        // 非法名：该节整体不属于任何槽位，正文不得归到上一节。
        if (!invalidNames.includes(name)) invalidNames.push(name)
        current = undefined
        continue
      }
      if (slots.has(name)) {
        current = undefined
        continue
      }
      current = { name, lines: [] }
      slots.set(name, { body: '' })
      sections.push(current)
      continue
    }
    if (current === undefined) continue
    current.lines.push(line)
  }
  for (const section of sections) {
    const entry = metadata.get(section.name)
    slots.set(section.name, {
      ...entry?.label === undefined ? {} : { label: entry.label },
      ...entry?.model === undefined ? {} : { model: entry.model },
      ...entry?.effort === undefined ? {} : { effort: entry.effort },
      ...entry === undefined || (entry.issues ?? []).length === 0 ? {} : { issues: entry.issues },
      body: section.lines.join('\n').trim(),
    })
  }
  return { slots, invalidNames, warnings }
}

/**
 * 目录 → 已告警的问题签名。
 *
 * 按签名而不是按目录去重：`loadSlotTemplates` 走两条热路径（每轮注入与看板每
 * 30 秒复核），同一问题不该反复刷日志；但按目录永久去重会让「修好又坏」和「后
 * 来新增的非法节」再也不报。没有问题时清掉该目录的记录，再坏时会重新报。
 */
const reportedIssues = new Map()

/**
 * 报一次每个新问题。
 * @param {string} directory - 项目目录
 * @param {{ signature: string, message: string }[]} issues - 本轮发现的问题
 */
function reportIssues(directory, issues) {
  if (issues.length === 0) {
    reportedIssues.delete(directory)
    return
  }
  let reported = reportedIssues.get(directory)
  if (reported === undefined) {
    reported = new Set()
    reportedIssues.set(directory, reported)
  }
  for (const issue of issues) {
    if (reported.has(issue.signature)) continue
    reported.add(issue.signature)
    console.warn(issue.message)
  }
}

/**
 * 读取项目目录下的槽位配置。
 *
 * 文件缺失、读失败或零合法条目时回落到默认槽位名（正文为空、无显示名）。回落是
 * 刻意的：槽位配置缺失是常态，不该让整个插件报错。但下面这些是配置错误，会让
 * 注入静默变空串或显示名静默丢失，必须留痕：
 *
 * - 非法分节名（中文、大写、超长）：整节忽略，列出全部非法名；
 * - frontmatter 里同一槽位给了两个不同的 `label`：合并时后者覆盖，报冲突；
 * - 槽位的 `model` / `effort` 形状不对或超长：该值忽略，派工时目标槽位会再报错；
 * - 文件在但一个合法节都没有：回落默认槽位。
 *
 * @param {string} directory - 项目目录绝对路径
 * @returns {Map<string, { label?: string, model?: string, effort?: string, issues?: string[], body: string }>} 槽位名到配置
 */
export function loadSlotTemplates(directory) {
  const fallback = new Map()
  for (const name of DEFAULT_SLOT_NAMES) fallback.set(name, { body: '' })
  if (typeof directory !== 'string' || directory === '') return fallback
  const file = join(directory, SLOT_TEMPLATE_FILE)
  let content
  try {
    content = readFileSync(file, 'utf8')
  } catch (error) {
    // 文件不存在是常态，不告警；其它读失败（权限、路径是目录）是异常。
    if (error.code === 'ENOENT') {
      // 文件删了就把告警记录清掉：重建后同样坏要重新报，而不是继承上一份文件的沉默。
      reportedIssues.delete(directory)
    } else {
      reportIssues(directory, [{
        signature: `read:${error.code ?? error.message}`,
        message: `dsh-leader-agent: 读取 ${file} 失败（${error.code ?? error.message}），已回落默认槽位。`,
      }])
    }
    return fallback
  }
  const { slots, invalidNames, warnings } = parseSlotTemplates(content)
  /** @type {{ signature: string, message: string }[]} */
  const issues = []
  if (invalidNames.length > 0) {
    issues.push({
      signature: `invalid:${invalidNames.join(',')}`,
      message: `dsh-leader-agent: ${file} 里这些分节名不合法、整节已忽略：${invalidNames.map((name) => `「${name}」`).join(' ')}。槽位名须为小写 ASCII（字母、数字、下划线、连字符，最长 32 字符）。`,
    })
  }
  for (const warning of warnings) {
    issues.push({
      signature: `frontmatter:${warning}`,
      message: `dsh-leader-agent: ${file} 的 frontmatter ${warning}。`,
    })
  }
  for (const [name, slot] of slots) {
    for (const issue of slot.issues ?? []) {
      issues.push({
        signature: `slot:${name}:${issue}`,
        message: `dsh-leader-agent: ${file} 的槽位「${name}」模型配置无效：${issue}，已忽略该值。`,
      })
    }
  }
  if (slots.size === 0) {
    issues.push({
      signature: 'zero',
      message: `dsh-leader-agent: ${file} 存在但没有合法的「## <槽位名>」分节，已回落默认槽位 ${DEFAULT_SLOT_NAMES.join(' / ')}。`,
    })
  }
  reportIssues(directory, issues)
  return slots.size === 0 ? fallback : slots
}
