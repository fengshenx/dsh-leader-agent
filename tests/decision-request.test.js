import test from 'node:test'
import assert from 'node:assert/strict'

import { createDecisionRequestGate } from '../src/client/decision-request.js'

test('决定请求代次：只有最新发起的代次有效', () => {
  const gate = createDecisionRequestGate()
  const first = gate.begin()
  assert.equal(gate.isCurrent(first), true)
  const second = gate.begin()
  assert.equal(gate.isCurrent(first), false)
  assert.equal(gate.isCurrent(second), true)
})

test('决定请求代次：作废旧请求后新发起的代次重新有效', () => {
  const gate = createDecisionRequestGate()
  const first = gate.begin()
  gate.invalidate()
  assert.equal(gate.isCurrent(first), false)
  const next = gate.begin()
  assert.equal(gate.isCurrent(next), true)
  assert.equal(gate.isCurrent(first), false)
})
