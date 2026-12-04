import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { signalStyleText } from '../src/client/signal-styles.js'

// 标签栏样式写在 JS 模板字符串里，没有 CSS 文件可解析；这里从源码取样式文本，
// 按规则读声明。样式文本里不能出现反引号，从标记之后到下一个反引号就是全部内容。
const tabsPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'src/client/session-tabs.js')

/**
 * 取出标签栏的样式文本。
 *
 * 插值先展开：信号灯公共样式带花括号，不展开会被当成声明，后面的规则表整体错位。
 *
 * @returns {string} 样式文本
 */
function readStyleText() {
  const source = readFileSync(tabsPath, 'utf8')
  const marker = 'const STYLE_TEXT = `'
  const markerAt = source.indexOf(marker)
  assert.notEqual(markerAt, -1, '找不到 STYLE_TEXT 模板字符串')
  const bodyAt = markerAt + marker.length
  const endAt = source.indexOf('`', bodyAt)
  assert.notEqual(endAt, -1, 'STYLE_TEXT 模板字符串没有闭合')
  return source.slice(bodyAt, endAt)
    .split("${signalStyleText('dsh-leader-agent-tab-signal')}")
    .join(signalStyleText('dsh-leader-agent-tab-signal'))
    .split('${COLUMN_ATTR}')
    .join('data-dsh-leader-agent-tabs-column')
    .split('${MAIN_ATTR}')
    .join('data-dsh-leader-agent-tabs-main')
}

/**
 * 读一条规则的声明表。
 *
 * @param {string} body - 花括号之间的文本
 * @returns {Record<string, string>} 属性到取值的映射
 */
function readDeclarations(body) {
  const declarations = {}
  for (const chunk of body.split(';')) {
    const text = chunk.trim()
    if (text === '') continue
    const colonAt = text.indexOf(':')
    assert.notEqual(colonAt, -1, `声明缺冒号: ${text}`)
    declarations[text.slice(0, colonAt).trim()] = text.slice(colonAt + 1).replace(/\s+/g, ' ').trim()
  }
  return declarations
}

/**
 * 取一条规则的声明表。
 *
 * @param {string} css - 样式文本
 * @param {string} selector - 规则选择器（要带右花括号，避免匹配到同前缀的选择器）
 * @returns {Record<string, string>} 属性到取值的映射
 */
function declarationsOf(css, selector) {
  const at = css.indexOf(selector)
  assert.notEqual(at, -1, `样式文本里没有 ${selector} 规则`)
  const bodyAt = css.indexOf('{', at)
  const endAt = css.indexOf('}', bodyAt)
  assert.notEqual(endAt, -1, `${selector} 规则没有闭合`)
  return readDeclarations(css.slice(bodyAt + 1, endAt))
}

const css = readStyleText().replace(/\/\*[\s\S]*?\*\//g, '')

test('样式文本能被读出规则（读不出会让下面几条用例空转）', () => {
  assert.match(css, /\.dsh-leader-agent-tabs \{/, '找不到标签栏自己的规则')
  assert.match(css, /\[data-dsh-leader-agent-tabs-column\] \[data-sidebar-right-expand\] \{/, '找不到带 column 作用域的右栏开关规则')
})

test('标签栏整条是窗口拖拽区', () => {
  const declarations = declarationsOf(css, '.dsh-leader-agent-tabs {')
  assert.equal(declarations['-webkit-app-region'], 'drag', '标签栏必须是拖拽区，否则拖不动窗口')
})

test('作用域前缀是选择器的一部分，去掉后读不到规则', () => {
  // 只匹配尾串会让「前缀被删、规则退化成全局」仍然全绿；这里把前缀剥掉，
  // 断言按完整选择器读取会失败，锁住作用域契约本身。
  const scoped = '[data-dsh-leader-agent-tabs-column] [data-sidebar-right-expand] {'
  const unscoped = css.replace(scoped, '[data-sidebar-right-expand] {')
  assert.throws(() => declarationsOf(unscoped, scoped), /没有 .* 规则/)
})

test('钉进拖拽行的宿主右栏开关自己声明 no-drag', () => {
  // Electron 的 app-region 是几何区域、不是层叠：压在拖拽行上的元素自己不声明
  // no-drag 就会连点击一起被整行吞掉。宿主只在 macOS 给交互元素兜底 no-drag，
  // Windows 走原生标题条没有这条兜底，所以本插件钉进去的宿主控件必须自己挖洞。
  const declarations = declarationsOf(css, '[data-dsh-leader-agent-tabs-column] [data-sidebar-right-expand] {')
  assert.equal(declarations.position, 'fixed', '这枚开关靠 fixed 钉到标签栏这一行')
  assert.equal(declarations['-webkit-app-region'], 'no-drag', '钉在拖拽行里的宿主开关必须自己声明 no-drag')
})
