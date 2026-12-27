import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../index.mjs'
import { apply as registerClient } from '../client.js'
import { summarize, columnFor, dropAction, nextAction } from '../client.modules/activity.js'

// 只模拟已连接服务和内存存储，便于核对到底发出了几次远程写入。
async function fixture() {
  const tickets = new Map(['11', '12'].map(id => [id, {
    project: '42', id, title: '示例缺陷 ' + id, kind: 'bug', description: '示例复现说明',
    statusKey: 'fixed', status: '已修复', updated: 'v1', assignee: '示例处理人',
    transitions: [{ id: 'testing', to: '已提测' }], warnings: [],
  }]))
  const memory = new Map()
  const calls = []
  const grant = { method: 'qr', fields: { user: 'fictional' }, sessionId: 'fixture' }
  const get = ({ issue }) => structuredClone(tickets.get(issue))
  const catalog = {
    projects: () => [{ key: '42', name: '演示项目' }],
    detail: get,
    project: () => ({ key: '42', name: '演示项目' }),
    catalog: () => ({ items: [...tickets.values()], total: tickets.size, warnings: [], syncedAt: 1, syncing: false }),
  }
  let route
  const ctx = {
    on() {},
    apps: {
      register(app) { assert.equal(app.view, 'repair-board') },
      connection: () => grant, isCurrent: (_, bound) => bound === grant, checkRequest() {},
    },
    storage: {
      get: key => structuredClone(memory.get(key)),
      entries: prefix => structuredClone([...memory].filter(([key]) => key.startsWith(prefix))),
      set: (key, value) => memory.set(key, structuredClone(value)),
    },
    server: { route(method, path, handler) {
      assert.equal(method, 'POST')
      route = handler
    } },
    get: name => { assert.equal(name, 'projects:tapd'); return catalog },
    tapd: {
      get, change({ issue }, change) {
        assert.deepEqual(change, { action: 'transition', transition: 'testing' })
        calls.push(issue)
        Object.assign(tickets.get(issue), { statusKey: 'testing', status: '已提测' })
      },
    },
  }
  apply(ctx)
  let session
  const request = (action, data = {}, signal = new AbortController().signal) => route({
    signal, response: { setHeader() {} }, params: { action },
    body: { project: '42', session, ...data },
  })
  session = (await request('projects')).session
  async function local(id, move) {
    const { card, version } = await request('detail', { card: { id } })
    const result = await request('move', {
      card: { id, revision: card.revision }, version, move, memo: '演示记录', commit: 'demo',
    })
    assert.equal(result.problem, undefined)
  }
  async function prepare(ids) {
    const cards = []
    for (const id of ids) {
      await local(id, 'send')
      await local(id, 'verify')
      cards.push({ id, revision: 2 })
    }
    const preview = await request('preview', { cards })
    assert.equal(preview.rows.filter(item => item.destination).length, ids.length)
    return { token: preview.token, confirmed: true, release: 'demo-release' }
  }
  return { request, prepare, local, tickets, calls, ctx, catalog }
}

test('人工送验、退回、重验只改变本机记录，旧版本无法覆盖新结论', async () => {
  const { request, local, calls } = await fixture()
  await local('11', 'send')
  const old = await request('detail', { card: { id: '11' } })
  await local('11', 'reject')
  const conflict = await request('move', {
    card: { id: '11', revision: 1 }, version: old.version, move: 'verify', memo: '演示', commit: '',
  })
  assert.ok(conflict.problem)
  await local('11', 'send')
  await local('11', 'verify')
  const { card } = await request('detail', { card: { id: '11' } })
  assert.equal(card.stage, 'verified')
  assert.deepEqual(card.history.map(event => event.action), ['send', 'reject', 'send', 'verify'])
  assert.deepEqual(calls, [])
})

test('预览与正式流转之间换人时只跳过变更单，成功单和预览都不能重复提交', async () => {
  const { prepare, request, calls, tickets } = await fixture()
  const input = await prepare(['11', '12'])
  assert.deepEqual(calls, [])
  tickets.get('12').assignee = '演示复核人'
  const result = await request('submit', input)
  assert.deepEqual(result.rows.map(row => row.state), ['submitted', 'skipped'])
  assert.ok((await request('submit', input)).problem)
  assert.deepEqual(calls, ['11'])
})

test('落盘后回执丢失，重新进入时只核对远端结果', async () => {
  const { prepare, request, calls, ctx, catalog, tickets } = await fixture()
  const input = await prepare(['11'])
  const detail = catalog.detail
  ctx.tapd.change = ({ issue }) => {
    calls.push(issue)
    catalog.detail = () => { throw new Error('offline') }
    throw new Error('timeout')
  }
  const result = await request('submit', input)
  assert.equal(result.rows[0].state, 'unknown')
  catalog.detail = detail
  const board = await request('board')
  const item = board.items.find(row => row.id === '11')
  assert.ok(item.pending)
  Object.assign(tickets.get('11'), { statusKey: 'testing', status: '已提测' })
  const { version } = await request('detail', { card: { id: '11' } })
  const ref = { id: '11', revision: item.revision }
  const data = { card: ref, version, outcome: 'mine', memo: '核实记录', checked: true }
  assert.ok((await request('reconcile', { card: ref, version })).problem)
  assert.ok((await request('reconcile', { ...data, release: 'other' })).problem)
  const outcome = await request('reconcile', { ...data, release: input.release })
  assert.equal(outcome.stage, 'submitted')
  const batch = await request('batch', { token: input.token })
  assert.equal(batch.rows[0].state, 'submitted')
  assert.deepEqual(calls, ['11'])
})

test('目标同名或远端版本已变更时，清单不能进入确认步骤', async () => {
  const { request, local, tickets, calls } = await fixture()
  await local('11', 'send')
  await local('11', 'verify')
  const issue = tickets.get('11')
  const cards = [{ id: '11', revision: 2 }]
  issue.transitions.push({ id: 'other', to: '已提测' })
  assert.ok((await request('preview', { cards })).rows[0].problem)
  issue.transitions.pop()
  issue.updated = 'v2'
  assert.ok((await request('preview', { cards })).rows[0].problem)
  assert.deepEqual(calls, [])
})

test('目标必须来自当前工单且为提测用途，禁止终态和直接传入状态名', async () => {
  const { request, tickets, calls } = await fixture()
  const issue = tickets.get('11')
  issue.transitions.push({ id: 'closed', to: '已关闭' }, { id: 'done', to: '已提测' })
  const choices = await request('targets', { issue: '11' })
  assert.deepEqual(choices.choices, [{ id: 'testing', to: '已提测' }])
  const settings = { repository: '', assignee: '', issue: '11' }
  assert.ok((await request('settings', { ...settings, target: '已关闭' })).problem)
  assert.ok((await request('settings', { ...settings, destination: 'closed', label: '已关闭' })).problem)
  assert.ok((await request('settings', { ...settings, destination: 'testing', label: '待测试' })).problem)
  assert.ok((await request('settings', { ...settings, destination: 'testing', label: '已提测' })).saved)
  assert.deepEqual(calls, [])
})

test('工单只改描述也拦截旧结论，重新送验保留历史并要求重新通过', async () => {
  const { prepare, request, tickets, local, calls } = await fixture()
  const input = await prepare(['11'])
  tickets.get('11').description = '示例复现步骤有更改'
  assert.equal((await request('submit', input)).rows[0].state, 'skipped')
  const detail = await request('detail', { card: { id: '11' } })
  assert.equal(detail.changes.length, 1)
  await local('11', 'resend')
  const next = await request('detail', { card: { id: '11' } })
  assert.equal(next.card.verified, undefined)
  assert.equal(next.card.stage, 'verification')
  await local('11', 'verify')
  const cards = [{ id: '11', revision: 4 }]
  assert.ok((await request('preview', { cards })).rows[0].destination)
  assert.deepEqual(calls, [])
})

test('他人将缺陷流转到相同目标时，本批次保持待核实，人工登记后也不计入成功', async () => {
  const { prepare, request, calls, ctx, tickets } = await fixture()
  const input = await prepare(['11'])
  ctx.tapd.change = ({ issue }) => {
    calls.push(issue)
    Object.assign(tickets.get(issue), { statusKey: 'testing', status: '已提测' })
    throw new Error('timeout')
  }
  const report = await request('submit', input)
  assert.equal(report.rows[0].state, 'unknown')
  const { version, card } = await request('detail', { card: { id: '11' } })
  const data = { card: { id: '11', revision: card.revision }, version, outcome: 'external', memo: '核对演示流转记录' }
  assert.ok((await request('reconcile', data)).problem)
  assert.equal((await request('reconcile', { ...data, checked: true })).stage, 'submitted')
  const batches = (await request('batches')).items
  assert.equal(batches[0].submitted, 0)
  assert.equal(batches[0].unknown, 0)
  assert.equal((await request('batch', { token: input.token })).rows[0].state, 'external')
  assert.deepEqual(calls, ['11'])
})

test('终态自动归档，手动归档与恢复仅影响本机，状态重新打开时卡片回到活跃范围', async () => {
  const { request, tickets, local, calls } = await fixture()
  const lookup = async () => (await request('board')).items.find(item => item.id === '11')
  await local('11', 'archive')
  assert.equal((await lookup()).archived, true)
  await local('11', 'restore')
  assert.equal((await lookup()).archived, false)
  Object.assign(tickets.get('11'), { statusKey: 'closed', status: '已关闭' })
  assert.equal((await lookup()).archived, true)
  Object.assign(tickets.get('11'), { statusKey: 'reopened', status: '重新打开' })
  assert.equal((await lookup()).archived, false)
  assert.deepEqual(calls, [])
})

test('日常同步使用增量，完整同步失败时继续显示已有目录并提示', async () => {
  const { request, catalog } = await fixture()
  const flags = []
  catalog.sync = ({ full }) => {
    flags.push(full)
    if (full) throw new Error('fixture unavailable')
  }
  assert.equal((await request('board', { sync: true })).items.length, 2)
  const cached = await request('board', { sync: true, full: true })
  assert.equal(cached.items.length, 2)
  assert.ok(cached.warnings.length)
  assert.deepEqual(flags, [false, true])
})

test('批次执行中断后区分有写入意图的单和未开始的单，读取历史不会重放', async () => {
  const { prepare, request, calls, ctx } = await fixture()
  const input = await prepare(['11', '12'])
  const abort = new AbortController()
  const write = ctx.tapd.change
  ctx.tapd.change = (ref, change) => {
    write(ref, change)
    abort.abort()
  }
  const result = await request('submit', input, abort.signal)
  assert.ok(result.problem)
  const report = await request('batch', { token: input.token })
  assert.deepEqual(report.rows.map(item => item.state), ['unknown', 'interrupted'])
  assert.ok(report.ended)
  assert.equal((await request('batches')).items[0].unknown, 1)
  assert.ok((await request('submit', input)).problem)
  assert.deepEqual(calls, ['11'])
})

test('预览后更改项目提测目标会作废旧清单，禁止复用旧状态编号', async () => {
  const { prepare, request, calls, tickets } = await fixture()
  const input = await prepare(['11'])
  tickets.get('12').transitions = [{ id: 'review', to: '待测试' }]
  const settings = await request('settings', {
    repository: '', assignee: '', issue: '12', destination: 'review', label: '待测试',
  })
  assert.ok(settings.saved)
  assert.ok((await request('submit', input)).problem)
  assert.deepEqual(calls, [])
})

test('正式提交读取工作流期间发生编辑，跳过该张，不向 TAPD 发起写操作', async () => {
  const { prepare, request, calls, tickets, ctx } = await fixture()
  const input = await prepare(['11'])
  const get = ctx.tapd.get
  ctx.tapd.get = ref => {
    const previous = get(ref)
    tickets.get(ref.issue).description = '演示复核步骤已更新'
    return previous
  }
  const report = await request('submit', input)
  assert.equal(report.rows[0].state, 'skipped')
  assert.deepEqual(calls, [])
})

test('在 TAPD 人工补齐字段后的登记必须回读状态并核对版本，仅更新本地历史', async () => {
  const { request, local, tickets, calls } = await fixture()
  await local('11', 'send')
  await local('11', 'verify')
  const ref = { id: '11', revision: 2 }
  const input = { card: ref, checked: true, memo: '核对演示记录', release: 'example-version' }
  const before = await request('detail', { card: ref })
  assert.ok((await request('manual', { ...input, version: before.version })).problem)
  Object.assign(tickets.get('11'), { statusKey: 'testing', status: '已提测' })
  const actual = await request('detail', { card: ref })
  assert.equal(actual.handoff, true)
  assert.ok((await request('manual', { ...input, version: before.version })).problem)
  assert.ok((await request('manual', { ...input, version: actual.version })).saved)
  assert.ok((await request('manual', { ...input, version: actual.version })).problem)
  assert.deepEqual(calls, [])
})

test('卡片已被另一窗口退回时旧清单无法写入，批次保留跳过原因', async () => {
  const { prepare, request, local, calls } = await fixture()
  const input = await prepare(['11'])
  await local('11', 'reject')
  const batch = await request('submit', input)
  assert.equal(batch.rows[0].state, 'skipped')
  const saved = await request('batch', { token: input.token })
  assert.ok(saved.rows[0].problem)
  assert.deepEqual(calls, [])
})

test('修复计划随工单保存，检查未完成禁止送验，退回后重新核对', async () => {
  const { request, local, calls } = await fixture()
  await local('11', 'take')
  const { card, version } = await request('detail', { card: { id: '11' } })
  assert.equal(card.stage, 'repair')
  const data = { card: { id: '11', revision: card.revision }, version, priority: 'urgent',
    pinned: true, tags: ['示例模块', '复现', '示例模块'], memo: '先复现再检查相关分支',
    steps: [{ text: '核对示例操作', done: false }] }
  assert.ok((await request('plan', data)).saved)
  assert.ok((await request('plan', data)).problem)
  const board = await request('board')
  const row = board.items.find(item => item.id === '11')
  assert.deepEqual(row.plan.tags, ['示例模块', '复现'])
  assert.equal(row.plan.pinned, true)
  const cardRef = { id: '11', revision: row.revision }
  const send = { card: cardRef, version, memo: '演示修复步骤', commit: 'demo', move: 'send' }
  assert.ok((await request('move', send)).problem)
  data.steps[0].done = true
  const updated = await request('plan', { ...data, card: cardRef })
  assert.ok(updated.saved)
  await local('11', 'send')
  assert.ok((await request('plan', { ...data, card: { id: '11', revision: updated.revision + 1 } })).problem)
  await local('11', 'reject')
  const after = await request('detail', { card: { id: '11' } })
  assert.equal(after.card.plan.steps[0].done, false)
  assert.equal(after.card.history.filter(event => event.action === 'plan').length, 2)
  assert.deepEqual(after.card.history.find(event => event.action === 'send').checklist, ['核对示例操作'])
  assert.deepEqual(calls, [])
})

test('计划不能包含重复步骤、空步骤和越界标签，旧验收流程可以直接使用', async () => {
  const { request, local, calls } = await fixture()
  const { version } = await request('detail', { card: { id: '11' } })
  const base = { card: { id: '11', revision: 0 }, version, priority: 'normal', tags: [], steps: [], memo: '' }
  const step = { text: '模拟复核步骤', done: true }
  assert.ok((await request('plan', { ...base, steps: [step, step] })).problem)
  assert.ok((await request('plan', { ...base, steps: [{ text: ' ', done: true }] })).problem)
  assert.ok((await request('plan', { ...base, tags: ['a'.repeat(40)] })).problem)
  await local('11', 'send')
  await local('11', 'verify')
  const actual = await request('detail', { card: { id: '11' } })
  assert.equal(actual.card.stage, 'verified')
  assert.equal(actual.card.revision, 2)
  assert.deepEqual(calls, [])
})

test('手动接手与放回只调整本地阶段，不能通过移卡直接提测', async () => {
  const { request, local, calls } = await fixture()
  await local('11', 'take')
  await local('11', 'defer')
  const ref = { id: '11', revision: 2 }
  const { card, version } = await request('detail', { card: ref })
  assert.equal(card.stage, 'pending')
  assert.ok((await request('move', { card: ref, version, move: 'submitted', memo: '', commit: '' })).problem)
  assert.deepEqual(calls, [])
})

test('分发前检查远端和原卡片版本，只核对资格，不触发修复或提测', async () => {
  const { request, tickets, calls, local } = await fixture()
  const { title, updated } = tickets.get('11')
  const input = { card: { id: '11', revision: 0 }, title, updated }
  assert.equal((await request('dispatch', input)).ready, true)
  assert.ok((await request('dispatch', { ...input, updated: 'old' })).problem)
  await local('11', 'send')
  assert.ok((await request('dispatch', input)).problem)
  assert.ok((await request('dispatch', { ...input, card: { id: '11', revision: 1 } })).problem)
  assert.deepEqual(calls, [])
})

test('按项目和工单聚合会话，等待确认优先于完成项，拖动无法越过人工验收', () => {
  const issue = { app: 'tapd', site: '', kind: 'bug', project: '42', id: '11' }
  const active = { issue, created: 1, status: 'running', waiting: true, worktree: true }
  const recent = { issue, created: 2, status: 'completed', workspace: { merged: 'demo-merge' } }
  const other = { ...recent, issue: { ...issue, project: '43' } }
  for (const tasks of [[active, recent, other], [recent, other, active]]) {
    const groups = summarize(tasks)
    assert.equal(groups.size, 2)
    const item = { stage: 'pending', agent: groups.get('42/11') }
    assert.equal(item.agent.waiting, true)
    assert.equal(columnFor(item), 'repair')
    assert.equal(nextAction(item), 'agent')
    assert.equal(dropAction(item, 'verification'), '')
    assert.equal(columnFor({ ...item, pending: {} }), 'attention')
    assert.equal(columnFor({ ...item, agent: groups.get('43/11') }), 'pending')
  }
  assert.equal(dropAction({ stage: 'verification' }, 'verified'), 'verify')
  assert.equal(dropAction({ stage: 'verified' }, 'submitted'), '')
})

test('上轮合并中断后优先核实会话，不能拖卡放行', () => {
  const issue = { app: 'tapd', site: '', kind: 'bug', project: '42', id: '12' }
  const tasks = summarize([{ issue, status: 'interrupted', created: 1, workspace: { applying: true } }])
  const item = { stage: 'repair', agent: tasks.get('42/12') }
  assert.equal(columnFor(item), 'attention')
  assert.equal(nextAction(item), 'agent')
  assert.equal(dropAction(item, 'verification'), '')
})

test('修复看板始终注册 Apps 视图，顶部仅接受明确固定', async () => {
  for (const pinned of [undefined, false, 'true', true]) {
    const pages = []
    const views = new Map()
    await registerClient({
      storage: { async get(key) { assert.equal(key, 'pinToNavigation'); return pinned } },
      provide(key, render) { views.set(key, render) },
      shell: { registerPage(meta) { pages.push(meta.id) } },
    })
    assert.equal(typeof views.get('apps.view.repair-board'), 'function')
    assert.deepEqual(pages, pinned === true ? ['repair-board'] : [])
  }
})
