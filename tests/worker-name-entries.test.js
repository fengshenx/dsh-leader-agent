import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createMessageWorkerTool } from '../src/host/tools/message-worker.js'
import { createSpawnWorkerTool } from '../src/host/tools/spawn-worker.js'
import { createUpdateWorkerTool } from '../src/host/tools/update-worker.js'

const EXEC = { agent: { id: 'leader-1' }, signal: new AbortController().signal }
const INVALID_NAMES = ['a\nb', 'a\rb', 'a\n', 'a\u2028', 'x'.repeat(1000), '   ', '\u2003']

function createFakeTools() {
  return {
    spawn: createSpawnWorkerTool({
      dispatcher: {
        async dispatch(input) {
          return { childId: 'worker-1', name: input.name, tags: [] }
        },
      },
    }),
    message: createMessageWorkerTool({
      dispatcher: {
        async message(input) {
          return { code: 'sent', name: input.name ?? '旧名' }
        },
      },
    }),
    update: createUpdateWorkerTool({
      dispatcher: {
        async updateWorker(input) {
          return { sessionId: input.sessionId, name: input.name ?? '旧名', tags: [] }
        },
      },
    }),
  }
}

test('三个入口共用 normalizeWorkerName：控制字符/超长/空白名字都拒绝', async () => {
  const tools = createFakeTools()
  for (const name of INVALID_NAMES) {
    await assert.rejects(() => tools.spawn.execute({ name }, EXEC), undefined, `spawn: ${JSON.stringify(name)}`)
    await assert.rejects(
      () => tools.message.execute({ sessionId: 'worker-1', message: 'hi', rename: name }, EXEC),
      undefined,
      `message: ${JSON.stringify(name)}`,
    )
    await assert.rejects(
      () => tools.update.execute({ sessionId: 'worker-1', name }, EXEC),
      undefined,
      `update: ${JSON.stringify(name)}`,
    )
  }
})

test('三个入口共用 normalizeWorkerName：内部空白折叠后交给派工器', async () => {
  const tools = createFakeTools()
  const spawned = await tools.spawn.execute({ name: '  dev   login  ' }, EXEC)
  assert.equal(spawned.name, 'dev login')
  const messaged = await tools.message.execute({ sessionId: 'worker-1', message: 'hi', rename: ' dev\tlogin ' }, EXEC)
  assert.equal(messaged.name, 'dev login')
  const updated = await tools.update.execute({ sessionId: 'worker-1', name: 'dev\u3000login' }, EXEC)
  assert.equal(updated.name, 'dev login')
})
