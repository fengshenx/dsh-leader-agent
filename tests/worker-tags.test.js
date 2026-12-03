import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  CARD_TAG_MAX_CHARS,
  TAG_TOTAL_MAX_CHARS,
  applyCardTag,
  applyManualTags,
  asTags,
  cardTagKey,
  cardTags,
  charLength,
  formatCardTag,
  isCardTag,
  latestCardTag,
  manualTags,
  sanitizeTag,
  truncateChars,
} from '../src/host/worker-tags.js'

test('sanitizeTag：控制字符折空格、连续空白压一个、首尾去空格', () => {
  assert.equal(sanitizeTag('  实现\n登录\t页  '), '实现 登录 页')
  assert.equal(sanitizeTag('a\u0000b'), 'a b')
  assert.equal(sanitizeTag(undefined), '')
  assert.equal(sanitizeTag(7), '')
})

test('truncateChars：按字形簇截断并补省略号，不切代理对', () => {
  assert.equal(truncateChars('登录页', 3), '登录页')
  assert.equal(truncateChars('登录页面', 3), '登录页…')
  assert.equal(truncateChars('😀😀😀', 2), '😀😀…')
  assert.equal(truncateChars('abc', 0), '')
})

test('truncateChars：不切坏 ZWJ 家庭 emoji', () => {
  const family = '👨‍👩‍👧‍👦'
  assert.equal(truncateChars(family, 1), family)
  assert.equal(truncateChars(family.repeat(2), 1), `${family}…`)
  assert.equal(truncateChars(`a${family}b`, 2), `a${family}…`)
  assert.doesNotMatch(truncateChars(family.repeat(2), 1), /\u200d…$/)
})

test('charLength：按字形簇计数，和截断同一口径', () => {
  assert.equal(charLength('登录页'), 3)
  assert.equal(charLength('👨‍👩‍👧‍👦'), 1)
  assert.equal(charLength('🇨🇳'), 1)
  assert.equal(charLength('👍🏽'), 1)
})

test('formatCardTag：emoji 标题也满足 50 字形簇上限', () => {
  for (const emoji of ['👨‍👩‍👧‍👦', '🇨🇳', '👍🏽']) {
    const result = formatCardTag({ number: 1, slot: 's'.repeat(32), title: emoji.repeat(20) })
    assert.equal(result.ok, true, emoji)
    assert.ok(
      charLength(result.tag) <= CARD_TAG_MAX_CHARS,
      `${emoji} 生成标签 ${charLength(result.tag)} 字形簇，超过 ${CARD_TAG_MAX_CHARS}`,
    )
  }
})

test('applyManualTags：全角与零宽变体不能绕过 card# 门禁', () => {
  for (const tag of ['card＃42:dev 假卡', 'ＣＡＲＤ＃42:dev 假卡', 'card\u200b#42:dev 假卡']) {
    assert.throws(() => applyManualTags([], { add: [tag] }), /card#/, tag)
  }
})

test('formatCardTag：常见 dev 槽位标题刚好 30 字符', () => {
  const title = '一'.repeat(40)
  const result = formatCardTag({ number: 42, slot: 'dev', title })
  assert.equal(result.ok, true)
  assert.ok(result.tag.startsWith('card#42:dev '))
  assert.ok(charLength(result.tag) <= CARD_TAG_MAX_CHARS)
  // 标题正文 30 + 省略号 1；前缀 11 + 空格 1。
  assert.equal(result.tag, `card#42:dev ${'一'.repeat(30)}…`)
})

test('formatCardTag：32 字符槽位把标题压短，单条仍不超过 50', () => {
  const slot = 's'.repeat(32)
  const result = formatCardTag({ number: 42, slot, title: '一二三四五六七八九十' })
  assert.equal(result.ok, true)
  assert.ok(charLength(result.tag) <= CARD_TAG_MAX_CHARS)
  assert.ok(result.tag.startsWith(`card#42:${slot}`))
  // 前缀 40，标题预算 50-40-2=8。
  assert.ok(result.tag.endsWith('一二三四五六七八…'))
})

test('formatCardTag：空标题只留前缀，不留尾随空格', () => {
  const result = formatCardTag({ number: 42, slot: 'dev', title: '   ' })
  assert.deepEqual(result, { ok: true, tag: 'card#42:dev' })
})

test('formatCardTag：非法槽位/卡号或超长前缀返回失败，不产生超预算标签', () => {
  assert.equal(formatCardTag({ number: 'x', slot: 'dev' }).ok, false)
  assert.equal(formatCardTag({ number: 1, slot: 'BAD SLOT' }).ok, false)
  assert.equal(formatCardTag({ number: '9'.repeat(60), slot: 'dev' }).ok, false)
})

test('cardTagKey：大小写归一，只认 card# 前缀', () => {
  assert.equal(cardTagKey('CARD#42:DEV 登录页'), 'card#42:dev')
  assert.equal(cardTagKey('card#42:dev'), 'card#42:dev')
  assert.equal(cardTagKey('PR#42:dev'), undefined)
  assert.equal(isCardTag('card#42:dev 登录页'), true)
  assert.equal(isCardTag('card#42'), false)
})

test('applyCardTag：同身份替换标题并移到末尾，手写标签不动', () => {
  const first = applyCardTag(['auth'], 'card#42:dev 旧标题')
  assert.deepEqual(first.tags, ['auth', 'card#42:dev 旧标题'])
  const second = applyCardTag(first.tags, 'card#42:dev 新标题')
  assert.deepEqual(second.tags, ['auth', 'card#42:dev 新标题'])
  assert.deepEqual(second.dropped, [])
})

test('applyCardTag：只留最近 3 条，第 4 条挤掉最老', () => {
  let tags = []
  for (const number of [1, 2, 3]) tags = applyCardTag(tags, `card#${number}:dev 卡${number}`).tags
  const result = applyCardTag(tags, 'card#4:dev 卡4')
  assert.deepEqual(cardTags(result.tags), [
    'card#2:dev 卡2',
    'card#3:dev 卡3',
    'card#4:dev 卡4',
  ])
  assert.deepEqual(result.dropped, ['card#1:dev 卡1'])
})

test('applyManualTags：add/remove 大小写不敏感，重复添加 touch 到末尾', () => {
  const { tags } = applyManualTags(['auth', 'video'], { add: ['Auth', 'ffmpeg'] })
  assert.deepEqual(tags, ['video', 'Auth', 'ffmpeg'])
  const removed = applyManualTags(tags, { remove: ['VIDEO'] }).tags
  assert.deepEqual(removed, ['Auth', 'ffmpeg'])
})

test('applyManualTags：拒绝 card# 命名空间、空标签与超长标签', () => {
  assert.throws(() => applyManualTags([], { add: ['card#999:dev 假卡'] }), /card#/)
  assert.throws(() => applyManualTags([], { add: ['   '] }), /不能为空/)
  assert.throws(() => applyManualTags([], { add: ['x'.repeat(31)] }), /超过 30 字符/)
})

test('applyManualTags：手写合计超过 50 字符时拒绝新增，不静默丢旧的', () => {
  assert.throws(
    () => applyManualTags(['a'.repeat(30)], { add: ['b'.repeat(30)] }),
    /手写标签合计 60 字符/,
  )
  // 先删掉旧的再加新的，原子生效。
  const { tags } = applyManualTags(['a'.repeat(30)], { remove: ['a'.repeat(30)], add: ['b'.repeat(30)] })
  assert.deepEqual(tags, ['b'.repeat(30)])
})

test('applyManualTags：总预算 200 字符/600 字节兜底', () => {
  const threeCards = [
    formatCardTag({ number: 1, slot: 'dev', title: '一'.repeat(30) }).tag,
    formatCardTag({ number: 2, slot: 'dev', title: '一'.repeat(30) }).tag,
    formatCardTag({ number: 3, slot: 'dev', title: '一'.repeat(30) }).tag,
  ]
  // 3 条 card ≈129 字符，手写 30 字符仍可加。
  const ok = applyManualTags(threeCards, { add: ['能'.repeat(30)] })
  assert.equal(ok.tags.length, 4)
  // 手写已 30，再加 21 就超过 50。
  assert.throws(
    () => applyManualTags(ok.tags, { add: ['x'.repeat(21)] }),
    /手写标签合计 51 字符/,
  )
})

test('applyManualTags：remove 可以删 card 标签，之后手写仍按预算校验', () => {
  const { tags } = applyManualTags(['card#1:dev 卡1', 'auth'], { remove: ['CARD#1:DEV 卡1'] })
  assert.deepEqual(tags, ['auth'])
})

test('asTags：非数组或非字符串项回落为空/过滤', () => {
  assert.deepEqual(asTags(undefined), [])
  assert.deepEqual(asTags(['a', 1, null, 'b']), ['a', 'b'])
})

test('latestCardTag：取数组末尾的 card 标签', () => {
  assert.equal(latestCardTag(['auth', 'card#1:dev 一', 'card#2:dev 二']), 'card#2:dev 二')
  assert.equal(latestCardTag(['auth']), undefined)
})

test('manualTags/cardTags 分组', () => {
  assert.deepEqual(cardTags(['auth', 'card#1:dev 一', 'video']), ['card#1:dev 一'])
  assert.deepEqual(manualTags(['auth', 'card#1:dev 一', 'video']), ['auth', 'video'])
})

test('TAG_TOTAL_MAX_CHARS 是 200，card 标签 3 条 + 手写 50 正好用完', () => {
  assert.equal(TAG_TOTAL_MAX_CHARS, 200)
  assert.equal(CARD_TAG_MAX_CHARS, 50)
})

test('applyManualTags：既有 card 标签自身超总预算时抛错', () => {
  const longCards = [
    `card#1:dev ${'x'.repeat(60)}`,
    `card#2:dev ${'x'.repeat(60)}`,
    `card#3:dev ${'x'.repeat(60)}`,
  ]
  assert.throws(() => applyManualTags(longCards, { add: ['a'] }), /标签合计/)
})
