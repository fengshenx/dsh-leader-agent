import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  canDecideCardAction,
  cardActionDecisionLabel,
  cardActionLabel,
  cardActionMarks,
  cardActionStatusLabel,
  cardActionViews,
  describeCardActionDecision,
} from '../src/client/card-actions-view.js'
import { translator } from './helpers/locale.js'

const t = translator('zh')

test('动作视图固定按合并、清理排列，缺失和脏状态都归未申请', () => {
  assert.deepEqual(cardActionViews(undefined), [
    { action: 'merge', status: 'none', summary: null },
    { action: 'cleanup', status: 'none', summary: null },
  ])
  assert.deepEqual(cardActionViews({ merge: null, cleanup: 'broken' }), [
    { action: 'merge', status: 'none', summary: null },
    { action: 'cleanup', status: 'none', summary: null },
  ])
  assert.deepEqual(
    cardActionViews({ merge: { status: 'unknown', summary: '不能显示' }, cleanup: { status: 'requested', summary: 42 } }),
    [
      { action: 'merge', status: 'none', summary: null },
      { action: 'cleanup', status: 'requested', summary: null },
    ],
  )
})

test('动作说明只在有效状态且有文本时保留', () => {
  assert.deepEqual(
    cardActionViews({ merge: { status: 'requested', summary: '  可快进  ' }, cleanup: { status: 'completed', summary: '   ' } }),
    [
      { action: 'merge', status: 'requested', summary: '可快进' },
      { action: 'cleanup', status: 'completed', summary: null },
    ],
  )
})

test('五种宿主状态都原样进入视图', () => {
  for (const status of ['requested', 'approved', 'rejected', 'completed', 'failed']) {
    assert.equal(cardActionViews({ merge: { status }, cleanup: { status } })[0].status, status)
  }
})

test('只有 requested 且有卡 id 时才允许决定', () => {
  const card = { id: 'c1', merge: { status: 'requested' }, cleanup: { status: 'approved' } }
  assert.equal(canDecideCardAction(card, 'merge'), true)
  assert.equal(canDecideCardAction(card, 'cleanup'), false)
  for (const status of ['approved', 'rejected', 'completed', 'failed', 'unknown']) {
    assert.equal(canDecideCardAction({ id: 'c1', merge: { status } }, 'merge'), false)
  }
  assert.equal(canDecideCardAction({ merge: { status: 'requested' } }, 'merge'), false)
  assert.equal(canDecideCardAction({ id: '', merge: { status: 'requested' } }, 'merge'), false)
  assert.equal(canDecideCardAction({ id: 1, merge: { status: 'requested' } }, 'merge'), false)
  assert.equal(canDecideCardAction(card, 'archive'), false)
})

test('状态文案区分批准与完成，未知状态退回未申请', () => {
  assert.equal(cardActionLabel('merge', t), '合并')
  assert.equal(cardActionLabel('cleanup', t), '清理')
  assert.equal(cardActionStatusLabel('merge', 'none', t), '未申请')
  for (const [status, label] of [
    ['requested', '等待你确认'],
    ['approved', '已批准，等待执行'],
    ['rejected', '已拒绝'],
    ['failed', '执行失败'],
  ]) {
    assert.equal(cardActionStatusLabel('merge', status, t), label)
  }
  assert.equal(cardActionStatusLabel('merge', 'completed', t), '已合并')
  assert.equal(cardActionStatusLabel('cleanup', 'completed', t), '已清理')
  assert.equal(cardActionStatusLabel('merge', 'bogus', t), '未申请')
})

test('批准与拒绝按钮各自写明动作', () => {
  assert.equal(cardActionDecisionLabel('merge', 'approve', t), '批准合并')
  assert.equal(cardActionDecisionLabel('merge', 'reject', t), '拒绝合并')
  assert.equal(cardActionDecisionLabel('cleanup', 'approve', t), '批准清理')
  assert.equal(cardActionDecisionLabel('cleanup', 'reject', t), '拒绝清理')
})

test('确认说明点明卡片和动作，并区分批准与完成', () => {
  assert.equal(
    describeCardActionDecision({ number: 7, title: '补测试' }, 'merge', 'approve', t),
    '批准合并卡片 #7「补测试」？批准只表示允许当前 leader 执行合并；实际合并完成后，卡片才会显示「已合并」。',
  )
  assert.equal(
    describeCardActionDecision({ number: 8, title: '删旧分支' }, 'cleanup', 'reject', t),
    '拒绝清理卡片 #8「删旧分支」？拒绝后不会执行清理。',
  )
  assert.match(describeCardActionDecision(null, 'merge', 'approve', t), /#\?「」/)
  assert.match(describeCardActionDecision({}, 'cleanup', 'reject', t), /#\?「」/)
})

test('卡面常显合并与清理，未申请用动作名，各状态都保留动作归属', () => {
  assert.deepEqual(cardActionMarks({}, t), [
    { action: 'merge', status: 'none', label: '合并' },
    { action: 'cleanup', status: 'none', label: '清理' },
  ])
  assert.deepEqual(
    cardActionMarks({ merge: { status: 'requested' }, cleanup: { status: 'approved' } }, t),
    [
      { action: 'merge', status: 'requested', label: '合并待确认' },
      { action: 'cleanup', status: 'approved', label: '清理 · 已批准，等待执行' },
    ],
  )
  assert.deepEqual(cardActionMarks({ merge: { status: 'completed' }, cleanup: { status: 'completed' } }, t), [
    { action: 'merge', status: 'completed', label: '已合并' },
    { action: 'cleanup', status: 'completed', label: '已清理' },
  ])
  assert.deepEqual(cardActionMarks({ merge: { status: 'requested' }, cleanup: { status: 'completed' } }, t), [
    { action: 'merge', status: 'requested', label: '合并待确认' },
    { action: 'cleanup', status: 'completed', label: '已清理' },
  ])
  assert.deepEqual(
    cardActionMarks({ merge: { status: 'rejected' }, cleanup: { status: 'failed' } }, t),
    [
      { action: 'merge', status: 'rejected', label: '合并 · 已拒绝' },
      { action: 'cleanup', status: 'failed', label: '清理 · 执行失败' },
    ],
  )
})
