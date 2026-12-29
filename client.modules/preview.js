import { demoPage } from './demoPage.js'
import { button, element } from './ui.js'

// 浏览器独立入口只挂载演示模式，退出后不跳转到真实项目。
function start() {
  const view = demoPage(() => {
    view.dispose()
    const main = element('main')
    main.append(element('h1', '', '演示已结束'), element('p', '', '本次操作已清空。'), button('重新体验', start, 'fx-btn-primary'))
    document.body.replaceChildren(main)
  })
  document.body.replaceChildren(view.node)
}
if (document.getElementById('repair-board-preview')) start()
