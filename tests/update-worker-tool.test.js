import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createUpdateWorkerTool } from '../src/host/tools/update-worker.js'
import { createSpawnWorkerTool } from '../src/host/tools/spawn-worker.js'
import { createBundleTools } from '../src/host/index.js'

const EXEC = { agent: { id: 'leader-1' } }

test('update_worker 把 name/add/remove 交给派工器并渲染新属性', async () => {
  const calls = []
  const tool = createUpdateWorkerTool({
    dispatcher: {
      async updateWorker(input) {
        calls.push(input)
        return { sessionId: input.sessionId, name: input.name ?? '旧名', tags: ['video'] }
      },
    },
  })
  const result = await tool.execute({ sessionId: 'worker-1', name: '新名', add: ['video'], remove: ['auth'] }, EXEC)
  assert.deepEqual(calls, [{
    parent: EXEC.agent,
    sessionId: 'worker-1',
    name: '新名',
    add: ['video'],
    remove: ['auth'],
  }])
  assert.match(tool.output.render({}, result)[0].text, /名字「新名」/)
  assert.match(tool.output.render({}, result)[0].text, /标签：video/)
})

test('update_worker 校验 sessionId、name、数组与空操作', async () => {
  const tool = createUpdateWorkerTool({ dispatcher: { updateWorker: async () => ({ sessionId: 'w', name: 'n', tags: [] }) } })
  await assert.rejects(() => tool.execute({}, EXEC), /sessionId 必须是非空字符串/)
  await assert.rejects(() => tool.execute({ sessionId: 'w', name: '  ' }, EXEC), /name 必须是非空字符串/)
  await assert.rejects(() => tool.execute({ sessionId: 'w', name: 7 }, EXEC), /name 必须是非空字符串/)
  await assert.rejects(() => tool.execute({ sessionId: 'w', add: 'video' }, EXEC), /add 必须是字符串数组/)
  await assert.rejects(() => tool.execute({ sessionId: 'w', remove: [1] }, EXEC), /remove 必须是字符串数组/)
  await assert.rejects(() => tool.execute({ sessionId: 'w' }, EXEC), /至少给 name、add 或 remove/)
  await assert.rejects(() => tool.execute({ sessionId: 'w', add: ['a'] }, {}), /需要调用方 agent/)
})

test('update_worker 空标签渲染成（无），只改名也回显名字', async () => {
  const tool = createUpdateWorkerTool({ dispatcher: { updateWorker: async () => ({ sessionId: 'w', name: '新名', tags: [] }) } })
  const result = await tool.execute({ sessionId: 'w', name: '新名' }, EXEC)
  assert.match(tool.output.render({}, result)[0].text, /（无）/)
  assert.match(tool.output.render({}, result)[0].text, /名字「新名」/)
})

test('spawn_worker 接受 tags、不再声明 force', () => {
  const tool = createSpawnWorkerTool({ dispatcher: {} })
  assert.equal(tool.parameters.properties.tags.type, 'array')
  assert.equal(tool.parameters.properties.force, undefined)
  assert.match(tool.description, /出生标签/)
})

test('createBundleTools 注册 update_worker，旧 tag_worker 不再存在', () => {
  const names = createBundleTools({ dispatcher: {} }).map((candidate) => candidate.name)
  assert.ok(names.includes('update_worker'))
  assert.ok(!names.includes('tag_worker'), '旧工具不能静默映射到 update_worker')
})
