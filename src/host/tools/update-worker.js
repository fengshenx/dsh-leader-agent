/**
 * `update_worker` 工具：leader 改 worker 的显示名与手写标签。
 *
 * worker 的属性分两类：名字与标签由 leader 在这里改；模型/effort 跟着任务走，
 * 仍用 `message_worker` 随投递切换。自动 `card#` 标签由关卡维护，这里只允许
 * 手写能力标签与 `PR#150`/`issue#7` 这类可读引用；名字与标签在同一次调用里
 * 原子生效，不唤醒 worker、不产生模型调用。
 *
 * @module dsh-leader-agent/host/tools/update-worker
 */

import { normalizeWorkerName } from '../worker-name.js'

/**
 * 创建 `update_worker` 工具定义。
 *
 * @param {object} options - 工具选项
 * @param {{ updateWorker: (input: object) => Promise<{ sessionId: string, name: string, tags: string[] }> }} options.dispatcher - 派工器
 * @returns {object} dsh 工具定义
 */
export function createUpdateWorkerTool({ dispatcher }) {
  return {
    name: 'update_worker',
    description:
      '改一个 worker 的显示名与手写标签（能力、工具、PR/issue 引用），不唤醒 worker、不产生模型调用。同一次调用里先 remove 后 add、整体生效；card# 标签由关卡自动维护，不能手写。标签有长度与总量预算，超了会报错并保留原值。模型/effort 不在这里改——它们随 message_worker 的任务投递切换。',
    parameters: {
      type: 'object',
      properties: {
        sessionId: {
          type: 'string',
          description: 'worker 会话 id（list_workers 返回的子会话 id）。',
        },
        name: {
          type: 'string',
          description: '可选：新的显示名，同时也是 live worker 的会话标题；冷 worker 只改登记表名字，不为改名唤醒它。',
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
          name: { type: 'string' },
          tags: { type: 'array', items: { type: 'string' } },
        },
        required: ['sessionId', 'name', 'tags'],
      },
      render(_args, value) {
        const result = /** @type {{ sessionId: string, name: string, tags: string[] }} */ (value)
        return [{
          type: 'text',
          text: `已更新 worker ${result.sessionId}：名字「${result.name}」；标签：${result.tags.length === 0 ? '（无）' : result.tags.join('、')}`,
        }]
      },
    },
    async execute(args, exec) {
      const parent = exec?.agent
      if (parent === undefined) {
        throw new Error('update_worker: 需要调用方 agent 才能改 worker')
      }
      const input = /** @type {{ sessionId?: unknown, name?: unknown, add?: unknown, remove?: unknown }} */ (args)
      if (typeof input.sessionId !== 'string' || input.sessionId.trim() === '') {
        throw new Error('update_worker: sessionId 必须是非空字符串')
      }
      if (input.name !== undefined && (typeof input.name !== 'string' || input.name.trim() === '')) {
        throw new Error('update_worker: name 必须是非空字符串')
      }
      for (const field of ['add', 'remove']) {
        if (input[field] !== undefined) {
          if (!Array.isArray(input[field]) || input[field].some((tag) => typeof tag !== 'string')) {
            throw new Error(`update_worker: ${field} 必须是字符串数组`)
          }
        }
      }
      const name = input.name === undefined ? undefined : normalizeWorkerName(input.name)
      const add = Array.isArray(input.add) ? input.add : []
      const remove = Array.isArray(input.remove) ? input.remove : []
      if (input.name === undefined && add.length === 0 && remove.length === 0) {
        throw new Error('update_worker: 至少给 name、add 或 remove')
      }
      return await dispatcher.updateWorker({
        parent,
        sessionId: input.sessionId.trim(),
        ...name === undefined ? {} : { name },
        add,
        remove,
      })
    },
  }
}
