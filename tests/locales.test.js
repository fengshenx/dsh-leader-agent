/**
 * 界面字典的完整性：宿主 8 种语言的键集一致、占位符一致、没有空文案。
 *
 * 文案散落在各个组件里时，漏翻一个键只会让对应语言的界面突然冒出一句英文；
 * 这里把「字典本身对得上」变成门禁，组件只负责在正确的时机调用 `t`。
 */

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { LOCALE_UI, unknownLocaleCodes } from '../src/client/locales.js'
import { assertNoDuplicateKeys, readLocales } from '../build/locales.mjs'
import { translator } from './helpers/locale.js'

const en = LOCALE_UI.en
const zh = LOCALE_UI.zh
/** 宿主当前注册的语言；插件随包提供同一组字典。 */
const HOST_CODES = ['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt']
const LOCALE_DIR = new URL('../locale/', import.meta.url)
/** 直接读 JSON 源文件：生成物过期时单测也要能红，不能只测生成物。 */
const SOURCE_UI = Object.fromEntries(HOST_CODES.map((code) => [
  code,
  JSON.parse(readFileSync(new URL(`${code}.json`, LOCALE_DIR), 'utf8')).ui,
]))

/**
 * 取出模板里的 `{name}` 占位符。
 * @param {string} template - 文案模板
 * @returns {string[]} 占位符名（排序后）
 */
function placeholdersOf(template) {
  return [...template.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort()
}

test('同一 JSON 对象内重复 key 会被拒绝，并报出文件与两处位置', () => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-locale-dup-'))
  try {
    writeFileSync(join(directory, 'en.json'), `{
  "meta": {
    "title": "Test",
    "description": "Test locale"
  },
  "ui": {
    "a": "x",
    "a": "y"
  }
}
`)
    assert.throws(
      () => readLocales(directory),
      (error) => {
        assert.match(error.message, /en\.json: 重复 key "a"/)
        assert.match(error.message, /第 7 行第 5 列/)
        assert.match(error.message, /第 8 行第 5 列/)
        return true
      },
    )
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('重复 key 扫描：跨帧、转义 key、值与列号', () => {
  const cases = [
    { name: '父对象与子对象同名 key', json: '{"a":{"k":1},"k":2}' },
    { name: '数组里不同对象同名 key', json: '{"a":[{"k":1},{"k":2}]}' },
    { name: '兄弟对象同名 key', json: '{"a":{"k":1},"b":{"k":2}}' },
    { name: '转义 key 解码后相同', json: '{"\\u006b":1,"k":2}', error: /重复 key "k"/ },
    { name: '反向转义 key 解码后相同', json: '{"k":1,"\\u006b":2}', error: /重复 key "k"/ },
    { name: '值含花括号后再重复', json: '{"a":"{}","k":1,"k":2}', error: /重复 key "k"/ },
    { name: '值含转义引号后再重复', json: String.raw`{"a":"\"","k":1,"k":2}`, error: /重复 key "k"/ },
    { name: '值含反斜杠后再重复', json: String.raw`{"a":"\\","k":1,"k":2}`, error: /重复 key "k"/ },
    { name: '值含转义花括号后再重复', json: String.raw`{"a":"\u007b","k":1,"k":2}`, error: /重复 key "k"/ },
    {
      name: '三处重复的全部位置',
      json: '{"k":1,"k":2,"k":3}',
      error: /第 1 行第 2 列.*第 1 行第 8 列.*第 1 行第 14 列/,
    },
    {
      name: '单行列号',
      json: '{"meta":{"title":"T","description":"D"},"ui":    {"k":1,  "k":2}}',
      error: /第 1 行第 51 列.*第 1 行第 59 列/,
    },
  ]
  for (const item of cases) {
    if (item.error === undefined) {
      assert.doesNotThrow(() => assertNoDuplicateKeys('zz-dup.json', item.json), item.name)
      continue
    }
    assert.throws(
      () => assertNoDuplicateKeys('zz-dup.json', item.json),
      (error) => {
        assert.match(error.message, item.error, item.name)
        return true
      },
      item.name,
    )
  }
})

test('字符串里的花括号与转义不干扰重复 key 检测', () => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-locale-ok-'))
  try {
    writeFileSync(join(directory, 'en.json'), `{
  "meta": { "title": "Test", "description": "Test locale" },
  "ui": {
    "brace": "value { with } braces",
    "quote": "escaped \\"quote\\"",
    "unique": "ok"
  }
}
`)
    const [locale] = readLocales(directory)
    assert.equal(locale.code, 'en')
    assert.equal(locale.ui.brace, 'value { with } braces')
    assert.equal(locale.ui.quote, 'escaped "quote"')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('随包字典覆盖宿主注册的 8 种语言', () => {
  assert.deepEqual(Object.keys(LOCALE_UI).sort(), [...HOST_CODES].sort())
})

test('locale/*.json 源文件覆盖 8 种语言，且与生成字典一致', () => {
  const files = readdirSync(LOCALE_DIR)
    .filter((name) => name.endsWith('.json'))
    .map((name) => name.slice(0, -'.json'.length))
    .sort()
  assert.deepEqual(files, [...HOST_CODES].sort())
  for (const code of HOST_CODES) {
    assert.deepEqual(SOURCE_UI[code], LOCALE_UI[code], `locale/${code}.json 与生成字典不一致；运行 node build/locales.mjs`)
  }
})

test('各语言字典键集一致', () => {
  for (const code of HOST_CODES) {
    assert.deepEqual(Object.keys(LOCALE_UI[code]).sort(), Object.keys(en).sort(), `${code} 的键集与 en 不一致`)
  }
})

test('每条文案都非空，且各语言的占位符一致', () => {
  for (const code of HOST_CODES) {
    const dict = LOCALE_UI[code]
    for (const key of Object.keys(en)) {
      assert.notEqual(dict[key].trim(), '', `${code}.${key} 为空`)
      assert.deepEqual(
        placeholdersOf(dict[key]),
        placeholdersOf(en[key]),
        `${code}.${key} 与 en.${key} 的占位符不一致`,
      )
    }
  }
})

test('重点文案的中英对照', () => {
  // tab 标题是最先暴露的一条：注册期 thunk 读的就是这两个键。
  assert.equal(zh['tab.board'], '看板')
  assert.equal(en['tab.board'], 'Board')
  assert.equal(zh['project.label'], '项目')
  assert.equal(en['project.label'], 'Projects')
})

test('只告警宿主目录里没有的 locale code', () => {
  const host = [{ id: 'zh' }, { id: 'en' }, { id: 'ja' }, 'fr']
  assert.deepEqual(unknownLocaleCodes({ en: {}, zh: {}, xx: {}, yy: {} }, host).sort(), ['xx', 'yy'])
  assert.deepEqual(unknownLocaleCodes({ en: {}, zh: {} }, host), [])
})

test('缺 key 时按宿主行为回退 en', () => {
  const partialZh = { ...zh }
  delete partialZh['tab.board']
  assert.equal(translator('zh', partialZh)('tab.board'), en['tab.board'])
})
