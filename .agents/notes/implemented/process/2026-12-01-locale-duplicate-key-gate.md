# Agent Note: locale 门禁拒绝同一 JSON 对象内的重复 key

Status: implemented

## Problem

`locale/*.json` 出现同一对象内重复 key 时，`JSON.parse` 只保留最后一份，现有 `--check` 与生成物都看不到前一次；门禁全绿，运行时静默取最后一份。一次审查就在 8 份语言文件里各发现两个同名 key，说明只比对生成结果不够。

## Decision

把重复 key 检测放在共享的 locale 读取函数里，生成与 `verify-locales` 都走这里，读入时拒绝，生成侧不会再静默覆盖。实现不引解析依赖：在 `JSON.parse` 后按原始字符扫对象 key，维护对象栈与「下一个字符串是不是 key」状态，字符串内正确处理转义引号、`\uXXXX` 与花括号，只在同一个对象帧内比较。报错带文件、key、首次与重复的 1-based 行列；门禁格式化成一项失败，构建入口捕获后退出 1。

## Alternatives considered

- **`JSON.parse` reviver**：reviver 只看到已去重的最后一个值，拿不到前一次；不可行。
- **正则找 `"key":`**：字符串里的 `"key":`、转义引号、花括号都会误判，不能只靠上下文猜测。
- **引入保留重复的 JSON 解析器**：为一条门禁加依赖，收益不抵维护面；手写扫描只覆盖 JSON 的对象/数组/字符串语法，够用且可测。
- **只在门禁脚本查**：能拦 check，但单独跑生成仍会静默取最后一份；放在共享读取入口才能同时堵住生成侧。
- **只比对生成产物**：重复已经在 `JSON.parse` 时消失，生成物无法反推。

## Consequences

- `npm run check` 与单独运行生成都会在同对象重复 key 时失败；当前 8 份语言文件保持绿。
- 不同对象里的同名 key（如 `meta.title` 与 `ui.title`）不算重复；数组内不同对象的同名 key 也各自独立。
- 位置是原始 JSON 的 1-based 行列；字符串里的花括号与转义不参与结构判断。
- 语法错误仍由 `JSON.parse` 先报；扫描只负责重复，不重复实现完整解析。

收益：重复 key 从「运行时静默取最后一份」变成提交期带位置的失败。

## Testing

- 临时 `en.json` 含重复 key → 报文件、key 与两处行列；正常 JSON 含花括号与转义引号 → 通过。
- 临时在语言目录放重复文件：生成入口与 locale 门禁都退出 1，报同一 key 与两处行列；删除后当前 8 份绿。
- mutation：注释掉重复检测调用 → 重复用例变红；还原后全绿。
- `npm run check` 与 `npm run build:client` 通过。
