/**
 * worker 登记表：leader 派过的工在这里留档。
 *
 * **为什么需要落盘**：给 worker 发消息（`message_worker`）必须知道会话 id 与它
 * 的父会话。进程内的活表随进程消失，进程重启更是全丢。登记表落盘，续聊与查工才
 * 跨得过去。
 *
 * **登记表不是派工真源**：派工真源是宿主的会话库（会话日志与它自己的元数据）——
 * 会话由本 bundle 用 `agents.create` 建、`agents.resume` 唤醒。这里存的是「这个
 * 会话是本 bundle 派出去的工」这一层归属，以及续聊需要的父会话 id；宿主那边不存
 * 这层，插件这边也不重复存会话内容。
 *
 * 落盘位置在 dsh home 下的自有目录，与通知队列同构（原子写 + 串行化读改写）。
 *
 * @module dsh-leader-agent/host/worker-registry
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { applyCardTag, applyManualTags, asTags } from './worker-tags.js'

const REGISTRY_VERSION = 1

/**
 * 登记表保留的最大条数。
 *
 * 这是**全局安全裁剪目标，不是产品上限**：裁剪必须跳过挂卡/在跑/活 agent/退休
 * 记录，宁可变大也不静默删。5000 条在本机约 3MB，单次读改写十几毫秒。
 */
const DEFAULT_MAX_WORKERS = 5000

/**
 * 读旧登记表时补出最后使用时刻。
 *
 * `lastUsedAt` 是后加的字段；旧文件里没有它时按 `registeredAt` 兜底，不能让
 * 老记录在 LRU 排序里落到 0。这里只在读快照上补值，下一次真实写盘时自然落盘。
 *
 * @param {object} worker - 登记记录
 * @returns {object} 带 lastUsedAt 的记录
 */
function withLastUsedAt(worker) {
  if (worker === null || typeof worker !== 'object' || Array.isArray(worker)) return worker
  if (typeof worker.lastUsedAt === 'number') return worker
  return {
    ...worker,
    lastUsedAt: typeof worker.registeredAt === 'number' ? worker.registeredAt : 0,
  }
}

/**
 * 读旧登记表时补出最后活跃时刻。
 *
 * `lastActiveAt` 是后加的字段；旧文件里没有它时按 `lastUsedAt`/`registeredAt`
 * 兜底，不能让老记录在活跃度排序与安全裁剪里落到 0。
 *
 * @param {object} worker - 登记记录
 * @returns {object} 带 lastActiveAt 与 tags 的记录
 */
function withDerivedFields(worker) {
  if (worker === null || typeof worker !== 'object' || Array.isArray(worker)) return worker
  const lastUsedAt = typeof worker.lastUsedAt === 'number' ? worker.lastUsedAt : 0
  const registeredAt = typeof worker.registeredAt === 'number' ? worker.registeredAt : 0
  return {
    ...worker,
    tags: asTags(worker.tags),
    lastActiveAt: typeof worker.lastActiveAt === 'number'
      ? worker.lastActiveAt
      : Math.max(lastUsedAt, registeredAt),
  }
}

/**
 * 一条记录的活跃度：最后活跃优先，其次最后使用，再退登记时间。
 *
 * @param {object} worker - 登记记录
 * @returns {number} 毫秒时刻
 */
function activityOf(worker) {
  return typeof worker.lastActiveAt === 'number' ? worker.lastActiveAt : 0
}

/**
 * 创建 worker 登记表。
 *
 * @param {object} options - 选项
 * @param {string} [options.home] - dsh home 目录
 * @param {number} [options.maxWorkers] - 保留的最大条数
 * @param {(message: string) => void} [options.logger] - 日志输出
 * @returns {object} 登记表接口
 */
export function createWorkerRegistry({
  home,
  maxWorkers = DEFAULT_MAX_WORKERS,
  logger = () => {},
} = {}) {
  const directory = join(home, 'dsh-leader-agent')
  const file = join(directory, 'workers.json')
  const temporary = join(directory, 'workers.json.tmp')

  /** 读改写串行链：多个 worker 同时登记或更新时不能互相覆盖。 */
  let tail = Promise.resolve()

  /**
   * 读取登记表；文件缺失或损坏返回空表。
   * @returns {Promise<{ version: number, workers: object[] }>} 登记表快照
   */
  async function read() {
    const raw = await readFile(file, 'utf8').catch(() => undefined)
    if (raw === undefined) return { version: REGISTRY_VERSION, workers: [] }
    try {
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.workers)) {
        throw new Error('worker 登记表结构非法：缺少 workers 数组')
      }
      return { version: REGISTRY_VERSION, workers: parsed.workers.map((worker) => withDerivedFields(withLastUsedAt(worker))) }
    } catch (error) {
      const backup = `${file}.corrupt-${Date.now()}`
      await rename(file, backup).catch(() => undefined)
      logger(`worker 登记表损坏，已备份到 ${backup}：${error instanceof Error ? error.message : String(error)}`)
      return { version: REGISTRY_VERSION, workers: [] }
    }
  }

  /**
   * 原子写回登记表。
   * @param {{ version: number, workers: object[] }} registry - 登记表快照
   * @returns {Promise<void>} 写盘完成
   */
  async function write(registry) {
    await mkdir(directory, { recursive: true })
    await writeFile(temporary, `${JSON.stringify(registry, null, 2)}\n`, 'utf8')
    await rename(temporary, file)
  }

  /**
   * 串行执行一次读改写。
   * @template T
   * @param {(registry: { version: number, workers: object[] }) => Promise<T> | T} mutate - 变更函数
   * @returns {Promise<T>} 变更结果
   */
  function serialize(mutate) {
    const result = tail.then(async () => {
      const registry = await read()
      const value = await mutate(registry)
      await write(registry)
      return value
    })
    tail = result.then(() => undefined, () => undefined)
    return result
  }

  /**
   * 串行执行一次读改写，写不写由变更函数自己决定。
   *
   * 没改到任何一条时跳过整表写盘：换 leader 会对每个退役 id 调一次改绑，退役列表
   * 只增不删，每次换人都是 N 次空读改写。`write` 传进来而不是让调用方自己写——
   * 同一条串行链上的写必须在这里发生，否则会与别的读改写抢同一个临时文件。
   * @template T
   * @param {(registry: { version: number, workers: object[] }, write: () => Promise<void>) => Promise<T> | T} mutate - 变更函数
   * @returns {Promise<T>} 变更结果
   */
  function serializeDeferredWrite(mutate) {
    const result = tail.then(async () => {
      const registry = await read()
      return await mutate(registry, () => write(registry))
    })
    tail = result.then(() => undefined, () => undefined)
    return result
  }

  /**
   * 超过安全线时裁掉最久未活跃且不受保护的记录。
   *
   * `protectedIds` 由派工器给出（挂卡 / 活 agent / open turn / 退休）；登记表是
   * 纯存储层，自己读不到这些事实。全受保护时不裁：宁可文件变大，也不静默删掉
   * 卡上还指着的执行者。
   *
   * @param {{ version: number, workers: object[] }} registry - 登记表快照
   * @param {Iterable<string>} [protectedIds] - 不能裁的会话 id
   * @returns {string[]} 被裁掉的会话 id
   */
  function trimOverflow(registry, protectedIds) {
    if (registry.workers.length <= maxWorkers) return []
    const keep = new Set(protectedIds ?? [])
    const candidates = registry.workers
      .filter((worker) => !keep.has(worker.childId))
      .sort((left, right) => activityOf(left) - activityOf(right)
        || (left.registeredAt ?? 0) - (right.registeredAt ?? 0)
        || String(left.childId).localeCompare(String(right.childId)))
    const removeCount = Math.min(candidates.length, registry.workers.length - maxWorkers)
    if (removeCount === 0) {
      logger(`worker 登记表 ${registry.workers.length} 条，超过安全线 ${maxWorkers}，但全部受保护，受保护记录已超上限，未裁`)
      return []
    }
    const removed = new Set(candidates.slice(0, removeCount).map((worker) => worker.childId))
    registry.workers = registry.workers.filter((worker) => !removed.has(worker.childId))
    logger(`worker 登记表超过安全线 ${maxWorkers}，裁掉 ${removed.size} 条最久未活跃且不受保护的记录：${[...removed].join('、')}`)
    return [...removed]
  }

  return {
    /**
     * 登记一个派出去的 worker。
     *
     * @param {object} worker - worker 记录
     * @param {string} worker.childId - 子会话 id
     * @param {string} worker.parentSessionId - 父会话 id
     * @param {string} worker.name - worker 显示名
     * @param {string[]} [worker.tags] - 出生标签（调用方已按 worker-tags 规则校验）
     * @param {number} [worker.lastUsedAt] - 最后使用时刻；省略时用登记时刻
     * @param {object} [options] - 选项
     * @param {Iterable<string>} [options.protectedIds] - 安全线不能裁的会话 id
     * @param {boolean} [options.skipTrim] - 保护集合不可读时跳过裁剪（fail closed）
     * @returns {Promise<object>} 登记后的记录
     */
    async register(worker, { protectedIds, skipTrim = false } = {}) {
      return serialize((registry) => {
        const existing = registry.workers.find((item) => item.childId === worker.childId)
        // 同一子会话重复登记时更新而非追加：续聊会再次登记，不更新就会出现两条
        // 同 id 的记录，查工时不知道该用哪条。
        if (existing !== undefined) {
          Object.assign(existing, worker, { tags: asTags(worker.tags ?? existing.tags) })
          return existing
        }
        const now = Date.now()
        const record = {
          ...worker,
          tags: asTags(worker.tags),
          registeredAt: now,
          lastUsedAt: typeof worker.lastUsedAt === 'number' ? worker.lastUsedAt : now,
          lastActiveAt: typeof worker.lastActiveAt === 'number' ? worker.lastActiveAt : now,
        }
        registry.workers.push(record)
        if (!skipTrim) trimOverflow(registry, protectedIds)
        return record
      })
    },

    /**
     * 取一个 worker 记录。
     *
     * @param {string} childId - 子会话 id
     * @returns {Promise<object | undefined>} 记录；没有时 undefined
     */
    async get(childId) {
      const registry = await read()
      return registry.workers.find((item) => item.childId === childId)
    },

    /**
     * 列出登记表里的全部 worker，按登记时间倒序（最近的在前）。
     *
     * @returns {Promise<object[]>} 记录列表
     */
    async list() {
      const registry = await read()
      return [...registry.workers].sort((left, right) => (right.registeredAt ?? 0) - (left.registeredAt ?? 0))
    },

    /**
     * 改一个 worker 的显示名。
     *
     * 只动登记表里的名字：会话标题由调用方另行改写，两者可能不同步（会话已不在
     * 内存时宿主拒绝标题改写），登记表这边照样要落到新名字，否则完成通知还喊旧名。
     *
     * @param {string} childId - 子会话 id
     * @param {string} name - 新显示名
     * @returns {Promise<object | undefined>} 改名后的记录；没有这条时 undefined
     */
    async rename(childId, name) {
      return serialize((registry) => {
        const existing = registry.workers.find((item) => item.childId === childId)
        if (existing === undefined) return undefined
        existing.name = name
        return existing
      })
    },

    /**
     * 记录一次续聊时的模型切换。
     *
     * 登记表是 rc.2 冷恢复的 route 真源（新宿主也会从会话日志的 `model/selection`
     * 还原，但两个都要有）。没有这条记录时返回 undefined 且不补登记：续聊本来就
     * 不该走到一个查不到的 worker 上。
     *
     * @param {string} childId - 子会话 id
     * @param {{ agentOptions: { provider: string, model: string, reasoningEffort?: string }, modelSource?: string }} change -
     *   新的 agentOptions 与来源标记
     * @returns {Promise<object | undefined>} 更新后的记录；没有这条时 undefined
     */
    async setModel(childId, { agentOptions, modelSource }) {
      return serializeDeferredWrite(async (registry, flush) => {
        const existing = registry.workers.find((item) => item.childId === childId)
        if (existing === undefined) return undefined
        existing.agentOptions = { ...agentOptions }
        if (modelSource !== undefined) existing.modelSource = modelSource
        await flush()
        return existing
      })
    },

    /**
     * 记录 worker 当前承接的指派（卡 + 槽位）。
     *
     * 续聊复用换卡/换槽位时靠它判断「这是新角色」并应用槽位默认模型；同卡同槽
     * 续聊不重置 route。旧记录没有这个字段时按「首次补记录」处理，不改模型。
     *
     * @param {string} childId - 子会话 id
     * @param {{ cardId: string, slot: string | null }} assignment - 本次指派
     * @returns {Promise<object | undefined>} 更新后的记录；没有这条时 undefined
     */
    async setAssignment(childId, assignment) {
      return serializeDeferredWrite(async (registry, flush) => {
        const existing = registry.workers.find((item) => item.childId === childId)
        if (existing === undefined) return undefined
        existing.assignment = { cardId: assignment.cardId, slot: assignment.slot }
        await flush()
        return existing
      })
    },

    /**
     * 把一个父会话派出的工改绑到另一个父会话（换 leader 后的接管）。
     *
     * 只改「现在还归它」的记录：`parentSessionId` 等于 `fromId` 的那些。改过的
     * 记录追加一条 `reassignedFrom`（按顺序记历史父会话 id），不抹掉「谁派的工」。
     * 已在别处的记录不动——改绑是幂等的，重复调用不会叠记录。
     *
     * @param {string} fromId - 退役的父会话 id
     * @param {string} toId - 接手的父会话 id
     * @returns {Promise<string[]>} 改绑的 worker 会话 id
     */
    async reassignParent(fromId, toId) {
      if (typeof fromId !== 'string' || fromId === '' || typeof toId !== 'string' || toId === '') return []
      if (fromId === toId) return []
      return serializeDeferredWrite(async (registry, flush) => {
        const moved = []
        for (const record of registry.workers) {
          if (record.parentSessionId !== fromId) continue
          record.reassignedFrom = Array.isArray(record.reassignedFrom)
            ? [...record.reassignedFrom, fromId]
            : [fromId]
          record.parentSessionId = toId
          moved.push(record.childId)
        }
        // 一条都没改到就不写盘（见 serializeDeferredWrite）
        if (moved.length > 0) await flush()
        return moved
      })
    },

    /**
     * 记录一次回合结算。
     *
     * 回报时间是执行者的活性事实：巡查按它判断「多久没动静」，`list_cards` 的
     * 槽位行按它告诉 leader「最后回报在多久前」。结算也是 worker 最近一次被使用，
     * 所以同时更新 `lastUsedAt`。不碰 `registeredAt`（那是登记顺序，不是活跃度）
     * 与父会话归属。
     *
     * 没有这条记录时返回 undefined 且不写盘：派工登记失败是另一条路径上的故障，
     * 不在这里补登记（补出来的记录没有父会话，续聊反而会找错人）。
     *
     * @param {string} childId - worker 会话 id
     * @param {number} [at] - 回报时刻（毫秒）
     * @returns {Promise<object | undefined>} 更新后的记录；没有这条时 undefined
     */
    async markReported(childId, at = Date.now()) {
      return serializeDeferredWrite(async (registry, flush) => {
        const existing = registry.workers.find((item) => item.childId === childId)
        if (existing === undefined) return undefined
        existing.lastReportAt = at
        existing.lastUsedAt = at
        existing.lastActiveAt = at
        delete existing.retiredAt
        await flush()
        return existing
      })
    },

    /**
     * 记录一次成功投递。
     *
     * LRU 的判据是「最近被 leader 使用」，不是「最近创建」：新会话可能几个月前
     * 建的、一直没再用；刚投过新简报的会话则显然还热。投递成功后再写，失败投递
     * 不改变顺序。没有登记记录时返回 undefined 且不写盘。
     *
     * @param {string} childId - worker 会话 id
     * @param {number} [at] - 使用时刻（毫秒）
     * @returns {Promise<object | undefined>} 更新后的记录；没有这条时 undefined
     */
    async markUsed(childId, at = Date.now()) {
      return serializeDeferredWrite(async (registry, flush) => {
        const existing = registry.workers.find((item) => item.childId === childId)
        if (existing === undefined) return undefined
        existing.lastUsedAt = at
        existing.lastActiveAt = at
        delete existing.retiredAt
        await flush()
        return existing
      })
    },

    /**
     * 记录一次任何来源的活跃时刻。
     *
     * 用户下钻的回合不在 `inflight`/`markReported` 里，必须单独记；否则名册排序
     * 与 GC 会把用户常聊的 worker 当成最久没动的。派工器按会话节流到几秒一次，
     * 不每回合整表写。
     *
     * @param {string} childId - worker 会话 id
     * @param {number} [at] - 活跃时刻（毫秒）
     * @returns {Promise<object | undefined>} 更新后的记录；没有这条时 undefined
     */
    async markActive(childId, at = Date.now()) {
      return serializeDeferredWrite(async (registry, flush) => {
        const existing = registry.workers.find((item) => item.childId === childId)
        if (existing === undefined) return undefined
        existing.lastActiveAt = at
        delete existing.retiredAt
        await flush()
        return existing
      })
    },

    /**
     * 写一条自动 card 标签。
     *
     * 同身份替换标题并移到末尾；只留最近 3 条。写标签同时 touch `lastActiveAt`，
     * 避免刚写的映射在下一次安全线裁剪里被当成最老记录。
     *
     * @param {string} childId - worker 会话 id
     * @param {string} cardTag - 已生成的 `card#<n>:<slot> <title>` 标签
     * @param {number} [at] - 写入时刻（毫秒）
     * @returns {Promise<{ tags: string[], dropped: string[] } | undefined>} 新标签与被挤掉的 card 标签
     */
    async addCardTag(childId, cardTag, at = Date.now()) {
      return serializeDeferredWrite(async (registry, flush) => {
        const existing = registry.workers.find((item) => item.childId === childId)
        if (existing === undefined) return undefined
        const { tags, dropped } = applyCardTag(existing.tags, cardTag)
        existing.tags = tags
        existing.lastActiveAt = at
        delete existing.retiredAt
        await flush()
        return { tags, dropped }
      })
    },

    /**
     * 增删手写标签。
     *
     * 先 remove 后 add、整次生效；`card#` 拒绝手写，长度/预算规则见 worker-tags。
     * 超限直接抛错，不静默丢能力标签。写标签同时 touch `lastActiveAt`。
     *
     * @param {string} childId - worker 会话 id
     * @param {{ add?: string[], remove?: string[] }} change - 要加/要删的标签
     * @param {number} [at] - 写入时刻（毫秒）
     * @returns {Promise<{ tags: string[] } | undefined>} 新标签；没有这条时 undefined
     */
    async updateTags(childId, { add, remove }, at = Date.now()) {
      return serializeDeferredWrite(async (registry, flush) => {
        const existing = registry.workers.find((item) => item.childId === childId)
        if (existing === undefined) return undefined
        const { tags } = applyManualTags(existing.tags, { add, remove })
        existing.tags = tags
        existing.lastActiveAt = at
        delete existing.retiredAt
        await flush()
        return { tags }
      })
    },

    /**
     * 一次改 worker 的显示名与手写标签。
     *
     * 同一次串行写里先校验标签、再写名字：标签非法时整次拒绝，名字也不会被改掉。
     * 只有 add/remove 非空才 touch `lastActiveAt` 并清退休标记；只改名不动生命周期。
     *
     * @param {string} childId - worker 会话 id
     * @param {{ name?: string, add?: string[], remove?: string[] }} change - 名字与标签变更
     * @param {number} [at] - 写入时刻（毫秒）
     * @returns {Promise<{ name: string, tags: string[] } | undefined>} 更新后的名字与标签；没有这条时 undefined
     */
    async updateWorker(childId, { name, add, remove }, at = Date.now()) {
      return serializeDeferredWrite(async (registry, flush) => {
        const existing = registry.workers.find((item) => item.childId === childId)
        if (existing === undefined) return undefined
        const hasTagChange = (Array.isArray(add) && add.length > 0)
          || (Array.isArray(remove) && remove.length > 0)
        const tags = hasTagChange
          ? applyManualTags(existing.tags, { add, remove }).tags
          : existing.tags
        if (typeof name === 'string' && name !== '') existing.name = name
        existing.tags = tags
        // 只改名是展示层操作，不能把冷 worker 变最近活跃，也不能让退休 worker
        // 重新出现在默认名册；只有真的改标签才 touch 活性并清退休标记。
        if (hasTagChange) {
          existing.lastActiveAt = at
          delete existing.retiredAt
        }
        await flush()
        return { name: existing.name, tags }
      })
    },

    /**
     * 删掉一个 worker 记录。
     *
     * 归档的会话不再能被续聊——宿主的归档闸门会拒绝对它的模型步——记录留着只会
     * 让 `message_worker` 走进一条注定失败的路径。
     *
     * @param {string} childId - 子会话 id
     * @returns {Promise<boolean>} 是否确实删掉了一条
     */
    async remove(childId) {
      return serialize((registry) => {
        const index = registry.workers.findIndex((item) => item.childId === childId)
        if (index === -1) return false
        registry.workers.splice(index, 1)
        return true
      })
    },
  }
}
