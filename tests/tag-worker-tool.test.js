import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTagWorkerTool } from '../src/host/tools/tag-worker.js'
import { createSpawnWorkerTool } from '../src/host/tools/spawn-worker.js'
import { createBundleTools } from '../src/host/index.js'

const EXEC = { agent: { id: 'leader-1' } }

test('tag_worker 把 add/remove 交给派工器并渲染新标签', async () => {
  const calls = []
  const tool = createTagWorkerTool({
    dispatcher: {
      async tagWorker(input) {
        calls.push(input)
        return { sessionId: input.sessionId, tags: ['video'] }
      },
    },
  })
  const result = await tool.execute({ sessionId: 'worker-1', add: ['video'], remove: ['auth'] }, EXEC)
  assert.deepEqual(calls, [{ parent: EXEC.agent, sessionId: 'worker-1', add: ['video'], remove: ['auth'] }])
  assert.match(tool.output.render({}, result)[0].text, /worker worker-1 的标签：video/)
})

test('tag_worker 校验 sessionId、数组与空操作', async () => {
  const tool = createTagWorkerTool({ dispatcher: { tagWorker: async () => ({ sessionId: 'w', tags: [] }) } })
  await assert.rejects(() => tool.execute({}, EXEC), /sessionId 必须是非空字符串/)
  await assert.rejects(() => tool.execute({ sessionId: 'w', add: 'video' }, EXEC), /add 必须是字符串数组/)
  await assert.rejects(() => tool.execute({ sessionId: 'w', remove: [1] }, EXEC), /remove 必须是字符串数组/)
  await assert.rejects(() => tool.execute({ sessionId: 'w' }, EXEC), /至少给 add 或 remove/)
  await assert.rejects(() => tool.execute({ sessionId: 'w', add: ['a'] }, {}), /需要调用方 agent/)
})

test('tag_worker 空标签渲染成（无）', async () => {
  const tool = createTagWorkerTool({ dispatcher: { tagWorker: async () => ({ sessionId: 'w', tags: [] }) } })
  const result = await tool.execute({ sessionId: 'w', remove: ['x'] }, EXEC)
  assert.match(tool.output.render({}, result)[0].text, /（无）/)
})

test('spawn_worker 接受 tags、不再声明 force', () => {
  const tool = createSpawnWorkerTool({ dispatcher: {} })
  assert.equal(tool.parameters.properties.tags.type, 'array')
  assert.equal(tool.parameters.properties.force, undefined)
  assert.match(tool.description, /出生标签/)
})

test('createBundleTools 注册 tag_worker', () => {
  const tool = createBundleTools({ dispatcher: {} }).find((candidate) => candidate.name === 'tag_worker')
  assert.notEqual(tool, undefined)
})
