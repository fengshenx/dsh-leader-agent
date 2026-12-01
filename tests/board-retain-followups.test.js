import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  SlotRetention,
  neededSlotSessionIds,
} from '../src/client/slot-retain.js'
import { mergeSessionState, slotViewsForCard } from '../src/client/board-projection.js'

test('无 createdBy 的卡：根会话槽位仍被保留并显示真实状态', async () => {
  const card = {
    id: 'card-1',
    number: 1,
    title: '无建卡会话的卡',
    status: 'active',
    slots: { dev: { sessionId: 'root-1' } },
  }
  assert.equal('createdBy' in card, false)

  const needed = neededSlotSessionIds([card])
  assert.deepEqual(needed, ['root-1'])

  let settle
  const retained = []
  const states = new Map()
  const retention = new SlotRetention({
    retain: (sessionId) => {
      retained.push(sessionId)
      return {
        ready: new Promise((resolve) => { settle = resolve }),
        release: () => {},
      }
    },
    onState: (sessionId, state) => {
      states.set(sessionId, mergeSessionState(undefined, state))
    },
    onDrop: () => {},
  })

  retention.sync(new Set(needed))
  settle({
    session: {
      getSnapshot: () => ({ running: true, lastAgentError: null }),
      subscribe: () => () => {},
    },
  })
  await new Promise((resolve) => { setImmediate(resolve) })

  assert.deepEqual(retained, ['root-1'])
  assert.deepEqual(states.get('root-1'), { known: true, running: true, waiting: false, unread: false, failed: false })
  assert.equal(slotViewsForCard(card, states)[0].state, 'running')
  retention.dispose()
})
