// 在隔离的浏览器页面调用，传入已加载宿主样式的 Apps 容器。所有请求仅使用内存样例。
import { apply } from '../client.js'
import { demoSession } from '../client.modules/demo.js'

export async function checkLayout(container, capture = async () => {}) {
  const data = demoSession().board
  const items = data.items
  const original = window.fetch
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
  const find = selector => container.querySelector(selector)
  function check(value, description) {
    if (!value) throw new Error(description)
  }
  let view, pending, saved
  const projects = [
    { id: 'host', name: '宿主', self: true },
    { id: 'demo', name: '示例仓库', bindings: { tapd: { site: '', key: 'demo' } } },
    { id: 'other', name: '移动端仓库', bindings: { tapd: { site: '', key: 'old', name: '旧示例项目' } } },
    { id: 'new', name: '示例工具', bindings: {} },
  ]
  const writes = []
  let failBinding = false
  data.settings.target = '已提测'
  Object.assign(data.automation, { revision: 1, limit: 3, stopMinutes: 0 })
  window.fetch = async (url, options) => {
    if (url === '/api/repair-board/automation' && JSON.parse(options.body).operation === 'workflows') {
      return Response.json({ items: [{ id: 'sample', title: '示例工作流', scheduled: false },
        { id: 'timer', title: '定时示例', scheduled: true }] })
    }
    if (url === '/api/repair-board/preflight') return Response.json({ checks: [
      { name: '调度范围', state: 'block', detail: '请先设置默认处理人、项目和调度范围' },
      { name: 'Figma', state: 'info', detail: '未启用设计导出' },
      { name: '未结预留', state: 'pass', detail: '未发现需要核对的预留' },
      { name: '设备验证', state: 'info', detail: '未授权设备验证' },
      { name: '自动接单', state: 'info', detail: '当前关闭，预检不会开启' },
      { name: '等待回执', state: 'info', detail: '未设置等待保护' },
      { name: '附件登录', state: 'warn', detail: '当前使用扫码登录' },
    ] })
    if (url === '/api/agent') return Response.json({ projects })
    if (url.startsWith('/api/agent/projects/')) {
      const item = projects.find(value => url === '/api/agent/projects/' + value.id + '/binding')
      const binding = JSON.parse(options.body)
      check(item && options.method === 'POST' && options.headers['x-flowx-agent'] === '1' &&
        binding.app === 'tapd' && binding.site === '' && binding.key === 'demo', '绑定请求错误')
      writes.push(item.id)
      if (failBinding) return Response.json({}, { status: 409 })
      item.bindings.tapd = { key: 'demo', site: '', name: '示例项目' }
      return Response.json(item)
    }
    if (url === '/api/apps/tapd/options') return Response.json({ items: [{ value: '示例成员' }] })
    if (url === '/api/repair-board/targets') {
      const { issue } = JSON.parse(options.body)
      if (issue === '101') return new Promise(resolve => { pending = resolve })
      return Response.json({ status: '处理中', choices: [{ id: 'ready', to: '待测试' }] })
    }
    if (url === '/api/repair-board/settings') {
      saved = JSON.parse(options.body)
      data.automation.local = saved.local
      data.settings.assignee = saved.assignee
      return Response.json({ saved: true })
    }
    if (url === '/api/repair-board/projects') return Response.json({ items: [{ name: '示例项目', key: 'demo' }], writable: true })
    if (url === '/api/repair-board/board') return Response.json({ ...data, warnings: [] })
    throw new Error('演示页面禁止访问外部接口')
  }
  try {
    data.items = []
    await apply({
      storage: { get: async () => undefined }, effect: start => start(), get: () => undefined,
      provide(_, render) { view = render() },
    })
    container.append(view.node)
    await waitFor('.rb-home:not([hidden])')
    check(find('.rb-nav').getAttribute('aria-pressed') === 'true', '默认入口应为工作台')
    check(find('.rb-next button').textContent === '设置项目', '应先配置处理人')
    await capture('home')
    find('.rb-nav[aria-label="待我处理"]').click()
    const root = container.closest('.fx-apps')
    check(find('.rb-page').clientWidth >= root.clientWidth - 1, '看板未铺满 Apps')
    check(find('.rb-page').clientHeight >= root.clientHeight - 1, '看板高度受限')
    check(container.querySelectorAll('.rb-empty').length === 1, '空状态重复或缺失')
    await capture('empty')
    data.items = items
    find('.rb-rail-end button').click()
    await waitFor('.rb-home:not([hidden])')
    check(find('.rb-number strong').textContent === '8', '工单总数错误')
    await capture('todo')
    find('.rb-next button').click()
    if (find('.rb-back')?.clientWidth) find('.rb-back').click()
    check(find('.rb-entry'), '样例列表未显示')
    await capture('desk')
    const search = find('.rb-toolbar input')
    search.value = 'no-result'
    search.dispatchEvent(new Event('input'))
    find('.rb-empty button').click()
    check(!search.value && find('.rb-entry'), '清除筛选后未恢复列表')
    const list = find('.rb-entries')
    list.scrollTop = 62
    const before = list.scrollTop
    find('.rb-entry:nth-child(2)').click()
    await frame()
    check(find('.rb-reading').clientWidth > 0, '详情不可见')
    if (find('.rb-back').clientWidth) find('.rb-back').click()
    find('.rb-nav[aria-label="待我处理"]').click()
    for (let i = 0; i < 3; i++) {
      await frame()
      check(Math.abs(list.scrollTop - before) < 2, '返回时列表跳动')
    }
    for (const nav of container.querySelectorAll('.rb-nav')) {
      nav.click()
      await frame()
      check(find('.rb-main').scrollWidth <= find('.rb-main').clientWidth, '内容超宽')
      if (nav.textContent.includes('全部工单')) {
        await capture('catalog')
        find('.rb-switch button').click()
        await frame()
        check(find('.rb-column'), '看板列未显示')
        await capture('board')
        find('.rb-switch button:last-child').click()
        check(find('.rb-list .rb-card'), '未切回工单列表')
      }
    }
    find('.rb-options .rb-side button').click()
    for (let i = 0; i < 60 && !find('.rb-settings option[value="demo"]'); i++) await frame()
    const local = find('.rb-settings select')
    check(local.options.length === 5 && local.options[1].disabled && !find('.rb-settings option[value="host"]'), '项目列表错误')
    const selectRepo = id => {
      local.value = id
      local.dispatchEvent(new Event('change'))
    }
    selectRepo('other')
    check(find('.rb-binding > button').textContent === '更换绑定' && !writes.length, '切换选项不应写入')
    find('.rb-binding > button').click()
    check(find('.rb-binding .rb-message').textContent.includes('旧示例项目'), '缺少原绑定')
    await capture('replace')
    clickText('.rb-binding button', '取消')
    check(!writes.length && find('.rb-binding .rb-row').hidden, '取消不应改绑')
    find('.rb-binding-help summary').click()
    check(container.querySelectorAll('.rb-binding-help li').length === 6, '缺少 Agent 绑定流程')
    await capture('help')
    find('.rb-binding-help summary').click()
    find('.rb-binding > button').click()
    projects[2].bindings.tapd.key = 'changed'
    clickText('.rb-binding button', '确认更换绑定')
    await waitFor('.rb-binding > button:not([hidden]):enabled')
    check(!writes.length, '覆盖了其他窗口的绑定')
    find('.rb-binding > button').click()
    clickText('.rb-binding button', '确认更换绑定')
    await waitFor('.rb-binding > button[hidden]:enabled')
    check(writes.join() === 'other' && local.value === 'other', '更换绑定未回显')
    selectRepo('new')
    failBinding = true
    clickText('.rb-binding > button', '立即绑定')
    await waitFor('.rb-binding > button:enabled')
    check(!find('.rb-binding > button').hidden && !projects[3].bindings.tapd, '失败后误报成功')
    failBinding = false
    clickText('.rb-binding > button', '立即绑定')
    await waitFor('.rb-binding > button[hidden]:enabled')
    check(writes.join() === 'other,new,new' && !saved, '绑定不应自动保存看板设置')
    local.value = 'demo'
    local.dispatchEvent(new Event('change'))
    const owner = find('.rb-settings select[aria-label="默认处理人"]')
    owner.value = '示例成员'
    owner.dispatchEvent(new Event('change'))
    check(!find('.rb-advanced').open && !find('.rb-reserve input').disabled, '默认设置异常')
    await capture('settings')
    find('.rb-advanced summary').click()
    const query = find('.rb-picker input')
    for (const value of ['101', '附件按钮']) {
      find('.rb-picker summary').click()
      await frame()
      await frame()
      query.value = value
      query.dispatchEvent(new Event('input'))
      check(find('.rb-results').children.length === 1, '参考缺陷搜索失败')
      if (value === '附件按钮') await capture('picker')
      find('.rb-result').click()
    }
    await frame()
    pending(Response.json({ status: '已关闭', choices: [] }))
    await frame()
    const target = find('.rb-advanced select')
    target.value = 'ready'
    check(target.value === 'ready', '旧查询覆盖了新选项')
    find('dialog footer button').click()
    for (let i = 0; i < 60 && find('dialog[open]'); i++) await frame()
    check(saved.local === 'demo' && saved.assignee === '示例成员' && saved.issue === '102' &&
      saved.destination === 'ready', '保存字段不符')
    for (let i = 0; i < 60 && find('.rb-alert').textContent !== '项目设置已保存'; i++) await frame()
    // 全部仓库都不匹配时，调度入口仍应允许直接绑定。
    for (const item of projects) if (!item.self) item.bindings.tapd = { site: '', key: 'elsewhere' }
    find('.rb-options > .rb-row button').click()
    await waitFor('.rb-schedule .rb-binding select:enabled')
    for (let i = 0; i < 60 && !find('dialog select[aria-label="代码项目"]'); i++) await frame()
    check(find('dialog select[aria-label="代码项目"]')?.value === 'demo', '调度设置没有回显代码项目')
    clickText('.rb-schedule .rb-binding > button', '更换绑定')
    clickText('.rb-schedule .rb-binding button', '确认更换绑定')
    await waitFor('.rb-schedule .rb-binding > button[hidden]:enabled')
    check(writes.at(-1) === 'demo' && projects[1].bindings.tapd.key === 'demo', '调度设置改绑失败')
    find('dialog').close()
    function clickText(selector, label) {
      const control = [...container.querySelectorAll(selector)].find(item => item.textContent === label)
      check(control, '找不到按钮 ' + label)
      control.click()
    }
    async function waitFor(selector) {
      for (let i = 0; i < 60 && !find(selector); i++) await frame()
      check(find(selector), '没有显示 ' + selector)
      await frame()
    }
    const openChecks = async () => {
      find('.rb-nav[aria-label="运行队列"]').click()
      clickText('.rb-toolbar button', '运行前检查')
      await waitFor('.rb-preflight .rb-jump')
    }
    data.settings.assignee = ''
    saved = undefined
    find('.rb-rail-end button').click()
    await waitFor('.rb-home:not([hidden])')
    await openChecks()
    await capture('preflight')
    clickText('.rb-jump button', '设置设计导出')
    await waitFor('.rb-settings select:enabled option[value="demo"]:enabled')
    await waitFor('.rb-settings option[value="示例成员"]')
    check(!saved, '跳转时不应自动保存')
    find('.rb-settings select').value = 'demo'
    find('.rb-settings select[aria-label="默认处理人"]').value = '示例成员'
    clickText('dialog footer button', '保存并继续')
    await waitFor('.rb-schedule .rb-guide')
    check(find('.rb-guide strong').textContent === '设置设计导出', '未继续到原设置项')
    check(!find('.rb-guide + label input').checked, '跳转时不应自动授权')
    await capture('design')
    find('dialog').close()
    await frame()
    await openChecks()
    clickText('.rb-jump button', '项目设置')
    await waitFor('.rb-settings')
    clickText('dialog button', '返回检查')
    for (const title of ['设置调度范围', '设置设计导出', '设置设备验证', '设置自动接单', '设置等待时长']) {
      const modal = find('dialog')
      modal.scrollTop = 80
      const offset = modal.scrollTop
      clickText('.rb-jump button', title)
      await waitFor('.rb-schedule .rb-guide')
      const tip = find('.rb-guide')
      const input = find('.rb-guide + label :is(input,select)')
      check(tip.firstChild.textContent === title && document.activeElement === input, '定位错误 ' + title)
      check(input.getBoundingClientRect().bottom <= modal.getBoundingClientRect().bottom, '目标不可见 ' + title)
      if (title === '设置设备验证') await capture('device')
      clickText('dialog button', '返回检查')
      await frame()
      check(find('.rb-preflight') && Math.abs(modal.scrollTop - offset) < 2, '返回位置错误')
    }
    find('dialog').close()
    await frame()
    // 首页只导航，所有真实写请求在此隔离页面中都会被拒绝。
    async function reloadHome() {
      find('.rb-rail-end button').click()
      await waitFor('.rb-home:not([hidden])')
    }
    data.settings.assignee = '演示组'
    Object.assign(data.automation, { limit: 3, titleContains: '示例', running: false })
    data.items = Array.from({ length: 454 }, (_, index) => ({
      id: String(9000 + index), stage: 'pending', title: '示例缺陷 ' + index,
      assignee: '演示组', status: '待处理', revision: 0,
    }))
    await reloadHome()
    check(find('.rb-next button').textContent === '选择工单', '首页未引导开始修复')
    await capture('ready')
    find('.rb-nav:last-child').click()
    find('.rb-options > .rb-row button').click()
    await waitFor('.rb-schedule .rb-binding select:enabled')
    await waitFor('.rb-tuning option[value="timer"]')
    const keyword = find('.rb-schedule input[placeholder="留空不限标题"]')
    const flow = find('.rb-tuning select')
    check(flow.value === 'sample' && !find('.rb-tuning').open, '工作流未回显或高级设置未折叠')
    for (const [value, count] of [['不存在', 0], ['   ', 454], ['', 454]]) {
      keyword.value = value
      keyword.dispatchEvent(new Event('input'))
      check(find('.rb-scope').textContent.includes('可手选 ' + count + ' 张'), '范围预览不符')
    }
    await capture('schedule')
    clickText('dialog button', '保存调度设置')
    check(find('.rb-schedule .rb-error')?.textContent.includes('Codex'), '未定位到授权项')
    find('dialog').close()
    find('.rb-nav').click()
    await frame()
    for (const label of ['选择一张', '批量选择']) {
      clickText('.rb-home-row button', label)
      await waitFor('.rb-dispatch')
      const filter = find('dialog input[type=search]')
      const first = find('.rb-dispatch input')
      first.click()
      check(find('.rb-dispatch label:nth-child(2) input').disabled === (label === '选择一张'), '单张与批量限制错误')
      filter.value = '9453'
      filter.dispatchEvent(new Event('input'))
      check(container.querySelectorAll('.rb-dispatch label:not([hidden])').length === 2, '搜索应保留勾选项和匹配项')
      check(find('dialog footer .fx-btn-primary').disabled, '未授权时不可启动')
      find('dialog').close()
      await frame()
    }
    clickText('.rb-home-row button', '配置自动化')
    await waitFor('.rb-schedule .rb-guide')
    check(find('.rb-guide strong').textContent === '自动接单', '自动修复没有定位到权限')
    find('dialog').close()
    await frame()
    data.automation.running = true
    await reloadHome()
    check(find('.rb-next button').textContent === '查看队列', '运行时应引导查看队列')
    data.automation.running = false
    data.items[0].stage = 'verified'
    await reloadHome()
    find('.rb-next button').click()
    check(find('.rb-list .rb-card') && container.querySelectorAll('.rb-list .rb-card').length === 1, '待提测入口未筛选')
    data.items = []
    data.syncedAt = 0
    await reloadHome()
    check(find('.rb-next button').textContent === '同步 TAPD', '首次应提示同步')
    find('.rb-nav:last-child').click()
    find('.rb-rail-end button:last-child').click()
    await frame()
    find('.rb-demo-bar .fx-btn-primary').click()
    check(find('dialog[open]'), '演示弹窗未打开')
    await capture('dialog')
  } finally {
    view?.dispose()
    view?.node.remove()
    window.fetch = original
  }
}
