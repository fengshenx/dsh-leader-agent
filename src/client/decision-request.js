/**
 * 合并 / 清理决定请求的代次门。
 *
 * 每次确认发起一个代次；关闭确认框、切换项目或隐藏看板时作废当前代次。异步返回只在
 * 代次仍有效时才能写回界面，避免旧请求关掉或改写新确认框。
 *
 * @returns {{ begin: () => number, invalidate: () => void, isCurrent: (token: number) => boolean }} 代次门
 */
export function createDecisionRequestGate() {
  let generation = 0
  return {
    begin() {
      generation += 1
      return generation
    },
    invalidate() {
      generation += 1
    },
    isCurrent(token) {
      return token === generation
    },
  }
}
