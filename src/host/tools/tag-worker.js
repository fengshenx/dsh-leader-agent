/**
 * `tag_worker` 工具：leader 增删/修正 worker 的手写标签。
 *
 * 标签是 leader 的字段：worker 不能给自己打标签。自动 `card#` 标签由关卡维护，
 * 这里只允许手写能力标签与 `PR#150`/`issue#7` 这类可读引用；增删在同一次调用里
 * 先删后加、整体生效，不唤醒 worker、不产生模型调用。
 *
 * @module dsh-leader-agent/host/tools/tag-worker
 */

/**
 * 创建 `tag_worker` 工具定义。
 *
 * @param {object} options - 工具选项
 * @param {{ tagWorker: (input: object) => Promise<{ sessionId: string, tags: string[] }> }} options.dispatcher - 派工器
 * @returns {object} dsh 工具定义
 */
export function createTagWorkerTool({ dispatcher }) {
  return {
    name: 'tag_worker',
    description:
      '增删/修正一个 worker 的手写标签（能力、工具、PR/issue 引用），不唤醒 worker、不产生模型调用。同一次调用里先 remove 后 add、整体生效；card# 标签由关卡自动维护，不能手写。标签有长度与总量预算，超了会报错并保留原标签。',
    parameters: {
      type: 'object',
      properties: {
        sessionId: {
          type: 'string',
          description: 'worker 会话 id（list_workers 返回的子会话 id）。',
        },
        add: {
          type: 'array',
          items: { type: 'string' },
          description: '可选：要加的标签。单条 ≤30 字符，手写合计 ≤50 字符；重复添加会移到末尾（touch）。',
        },
        remove: {
          type: 'array',
          items: { type: 'string' },
          description: '可选：要删的标签（大小写不敏感）。可以删过期的手写标签，也可以删自动 card 标签；下次关卡会把 card 标签重新加回。',
        },
      },
      required: ['sessionId'],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string' },
          tags: { type: 'array', items: { type: 'string' } },
        },
        required: ['sessionId', 'tags'],
      },
      render(_args, value) {
        const result = /** @type {{ sessionId: string, tags: string[] }} */ (value)
        return [{
          type: 'text',
          text: `worker ${result.sessionId} 的标签：${result.tags.length === 0 ? '（无）' : result.tags.join('、')}`,
        }]
      },
    },
    async execute(args, exec) {
      const parent = exec?.agent
      if (parent === undefined) {
        throw new Error('tag_worker: 需要调用方 agent 才能改 worker 标签')
      }
      const input = /** @type {{ sessionId?: unknown, add?: unknown, remove?: unknown }} */ (args)
      if (typeof input.sessionId !== 'string' || input.sessionId.trim() === '') {
        throw new Error('tag_worker: sessionId 必须是非空字符串')
      }
      for (const field of ['add', 'remove']) {
        if (input[field] !== undefined) {
          if (!Array.isArray(input[field]) || input[field].some((tag) => typeof tag !== 'string')) {
            throw new Error(`tag_worker: ${field} 必须是字符串数组`)
          }
        }
      }
      const add = Array.isArray(input.add) ? input.add : []
      const remove = Array.isArray(input.remove) ? input.remove : []
      if (add.length === 0 && remove.length === 0) {
        throw new Error('tag_worker: 至少给 add 或 remove 一个标签')
      }
      return await dispatcher.tagWorker({ parent, sessionId: input.sessionId.trim(), add, remove })
    },
  }
}
