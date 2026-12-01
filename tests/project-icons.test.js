import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { PROJECT_ICON_GLYPHS_ARTWORK } from '../src/client/project-icon-glyphs.js'
import { PROJECT_ICON_LABEL_KEYS } from '../src/client/project-icon-labels.js'
import {
  DEFAULT_PROJECT_ICON,
  DEFAULT_PROJECT_ICON_GLYPH,
  MAX_PROJECT_ICON_EMOJI_LENGTH,
  PROJECT_ICON_GLYPHS,
  normalizeProjectIcon,
  readProjectIcon,
  resolveProjectIcon,
  sameProjectIcon,
} from '../src/shared/project-icons.js'

const clientRoot = join(dirname(fileURLToPath(import.meta.url)), '..', 'src/client')
const iconsPath = join(clientRoot, 'icons.js')
const pickerPath = join(clientRoot, 'project-icon-picker.js')
const localePath = join(dirname(fileURLToPath(import.meta.url)), '..', 'locale/en.json')

test('内置字形清单与客户端图标表、名字表逐项对应', () => {
  const source = readFileSync(iconsPath, 'utf8')
  const picker = readFileSync(pickerPath, 'utf8')
  const locale = JSON.parse(readFileSync(localePath, 'utf8'))
  for (const glyph of PROJECT_ICON_GLYPHS) {
    const artwork = Object.hasOwn(PROJECT_ICON_GLYPHS_ARTWORK, glyph)
    assert.equal(
      artwork || new RegExp(`'${glyph}': \\{`).test(source),
      true,
      `客户端图标表缺少字形 ${glyph}`,
    )
    assert.equal(
      typeof locale.ui[PROJECT_ICON_LABEL_KEYS[glyph]],
      'string',
      `en 字典缺少 ${glyph} 的名字`,
    )
  }
  assert.deepEqual(Object.keys(PROJECT_ICON_LABEL_KEYS), [...PROJECT_ICON_GLYPHS])
  assert.match(source, /PROJECT_ICON_GLYPHS_ARTWORK/)
  assert.match(picker, /PROJECT_ICON_LABEL_KEYS/)
  assert.equal(PROJECT_ICON_GLYPHS.includes(DEFAULT_PROJECT_ICON_GLYPH), true)
  assert.deepEqual(DEFAULT_PROJECT_ICON, { kind: 'glyph', value: DEFAULT_PROJECT_ICON_GLYPH })
})

test('default 表示清掉自定义图标', () => {
  assert.deepEqual(normalizeProjectIcon('default', ''), { ok: true, icon: undefined })
  assert.deepEqual(normalizeProjectIcon('default', '🚀'), { ok: true, icon: undefined })
})

test('内置字形只接受清单里的名字', () => {
  assert.deepEqual(normalizeProjectIcon('glyph', 'code-outline'), {
    ok: true,
    icon: { kind: 'glyph', value: 'code-outline' },
  })
  assert.deepEqual(normalizeProjectIcon('glyph', 'unknown-outline'), { ok: false, reason: 'glyph' })
  assert.deepEqual(normalizeProjectIcon('glyph', 3), { ok: false, reason: 'glyph' })
})

test('emoji 只接受单个字形簇', () => {
  for (const emoji of ['🚀', '👨‍👩‍👧‍👦', '🇨🇳', '1️⃣', '❤️', '👍🏽']) {
    assert.deepEqual(normalizeProjectIcon('emoji', emoji), {
      ok: true,
      icon: { kind: 'emoji', value: emoji },
    }, emoji)
  }
  // 首尾空白来自复制粘贴，归一化时去掉。
  assert.deepEqual(normalizeProjectIcon('emoji', '  🚀  '), {
    ok: true,
    icon: { kind: 'emoji', value: '🚀' },
  })
})

test('空、纯文本、多个 emoji 与超长输入都被拒绝', () => {
  assert.deepEqual(normalizeProjectIcon('emoji', ''), { ok: false, reason: 'empty' })
  assert.deepEqual(normalizeProjectIcon('emoji', '   '), { ok: false, reason: 'empty' })
  assert.deepEqual(normalizeProjectIcon('emoji', 42), { ok: false, reason: 'empty' })
  assert.deepEqual(normalizeProjectIcon('emoji', 'AB'), { ok: false, reason: 'emoji' })
  assert.deepEqual(normalizeProjectIcon('emoji', '🚀🚀'), { ok: false, reason: 'emoji' })
  // 单个数字不是图形 emoji：只认带图形表现的字符，避免把项目名首字母当图标。
  assert.deepEqual(normalizeProjectIcon('emoji', '1'), { ok: false, reason: 'emoji' })
  assert.deepEqual(
    normalizeProjectIcon('emoji', '🚀'.repeat(MAX_PROJECT_ICON_EMOJI_LENGTH + 1)),
    { ok: false, reason: 'length' },
  )
})

test('未知类型直接拒绝', () => {
  assert.deepEqual(normalizeProjectIcon('image', 'x'), { ok: false, reason: 'kind' })
  assert.deepEqual(normalizeProjectIcon(undefined, undefined), { ok: false, reason: 'kind' })
})

test('Intl.Segmenter 缺失时退回码点计数，仍能认单个 emoji', () => {
  const original = Intl.Segmenter
  try {
    Intl.Segmenter = undefined
    assert.equal(normalizeProjectIcon('emoji', '🚀').ok, true)
    // 码点计数把 ZWJ 家庭 emoji 当成多个码点：这是能力缺失时的已知降级。
    assert.equal(normalizeProjectIcon('emoji', '👨‍👩‍👧‍👦').ok, false)
  } finally {
    Intl.Segmenter = original
  }
})

test('读取旧记录时未知字形与坏形状退回默认图标', () => {
  assert.deepEqual(readProjectIcon({ kind: 'glyph', value: 'code-outline' }), {
    kind: 'glyph',
    value: 'code-outline',
  })
  assert.deepEqual(readProjectIcon({ kind: 'emoji', value: '🚀' }), { kind: 'emoji', value: '🚀' })
  assert.equal(readProjectIcon(undefined), undefined)
  assert.equal(readProjectIcon(null), undefined)
  assert.equal(readProjectIcon('code-outline'), undefined)
  assert.equal(readProjectIcon({ kind: 'glyph', value: 'gone-outline' }), undefined)
  assert.equal(readProjectIcon({ kind: 'emoji', value: 'AB' }), undefined)
  assert.equal(readProjectIcon({ kind: 'image', value: 'x' }), undefined)

  assert.deepEqual(resolveProjectIcon(undefined), DEFAULT_PROJECT_ICON)
  assert.deepEqual(resolveProjectIcon({ kind: 'glyph', value: 'gone-outline' }), DEFAULT_PROJECT_ICON)
  assert.deepEqual(resolveProjectIcon({ kind: 'emoji', value: '🚀' }), { kind: 'emoji', value: '🚀' })
})

test('图标等价判定忽略坏记录，但区分默认与自定义', () => {
  assert.equal(sameProjectIcon(undefined, undefined), true)
  assert.equal(sameProjectIcon(null, { kind: 'image' }), true)
  assert.equal(sameProjectIcon({ kind: 'emoji', value: '🚀' }, { kind: 'emoji', value: '🚀' }), true)
  assert.equal(sameProjectIcon({ kind: 'emoji', value: '🚀' }, { kind: 'emoji', value: '🔥' }), false)
  assert.equal(
    sameProjectIcon({ kind: 'emoji', value: '🚀' }, { kind: 'glyph', value: 'code-outline' }),
    false,
  )
})
