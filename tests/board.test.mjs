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
  const settings = { local: '', revision: 0, settingsRevision: 0, assignee: '', issue: '11' }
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
    local: '', revision: 0, settingsRevision: 0, assignee: '', issue: '12', destination: 'review', label: '待测试',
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

test('认可独立于送验和提测，拒绝过期窗口及其他提交，撤销后需要重审', async () => {
  const { request, calls } = await fixture()
  const { version } = await request('detail', { card: { id: '11' } })
  const decide = (revision, kind) => request('decision', {
    card: { id: '11', revision }, version, kind, commit: 'abcdef1', memo: '示例方案', evidence: '仅核对源码', checked: true,
  })
  assert.ok((await decide(0, 'candidate')).saved)
  assert.ok((await decide(0, 'approve')).problem)
  assert.ok((await decide(1, 'approve')).saved)
  const sent = revision => request('move', {
    card: { id: '11', revision }, version, move: 'send', commit: 'abcdef2', memo: '示例说明',
  })
  assert.ok((await sent(2)).problem)
  assert.ok((await decide(2, 'revoke')).saved)
  assert.ok((await sent(3)).problem)
  const { card } = await request('detail', { card: { id: '11' } })
  assert.equal(card.stage, 'pending')
  assert.deepEqual(card.reviews.map(entry => entry.kind), ['candidate', 'approve', 'revoke'])
  assert.deepEqual(calls, [])
})

test('接管待验收工单时撤销原依据，人工完成保留历史并禁止重复派发', async () => {
  const { request, local, tickets, calls } = await fixture()
  await local('11', 'send')
  const { version } = await request('detail', { card: { id: '11' } })
  const taken = await request('decision', { card: { id: '11', revision: 1 }, version, kind: 'takeover', checked: true })
  assert.ok(taken.saved)
  const card = { id: '11', revision: taken.revision }
  assert.ok((await request('dispatch', { card, ...tickets.get('11') })).problem)
  const done = await request('decision', { card, version, kind: 'complete', outcome: '已解决', commit: 'fedcba9' })
  assert.ok(done.saved)
  const result = await request('detail', { card })
  assert.equal(result.card.stage, 'attention')
  assert.equal(result.card.reviews.at(-1).commit, 'fedcba9')
  assert.equal(result.card.history.at(-1).action, 'reject')
  assert.deepEqual(calls, [])
})

test('工单变化后不能认可旧候选', async () => {
  const { request, tickets } = await fixture()
  const card = { id: '11', revision: 0 }
  const first = await request('detail', { card })
  const input = { card, version: first.version, commit: 'ab12345', evidence: '示例验证', memo: '示例方案', checked: true }
  assert.ok((await request('decision', { ...input, kind: 'candidate' })).saved)
  tickets.get('11').description = '补充场景'
  const current = await request('detail', { card })
  assert.ok((await request('decision', { ...input, card: { ...card, revision: 1 }, version: current.version, kind: 'approve' })).problem)
})

test('送验绑定已认可候选的经验，普通退回不计入关联来源的测试打回数', async () => {
  for (const testFailed of [true, false]) {
    const { request, ctx, calls } = await fixture()
    const { version } = await request('detail', { card: { id: '11' } })
    const change = (action, revision, data) => request(action, {
      card: { id: '11', revision }, version, commit: 'abc1234', memo: '复测结果', checked: true, ...data,
    })
    assert.ok((await change('decision', 0, { kind: 'candidate', evidence: '示例依据' })).saved)
    // 模拟托管回传，引用来源只由服务端保存。
    const [key, stored] = ctx.storage.entries('').find(([name]) => name.endsWith('/11'))
    Object.assign(stored.reviews[0], { batch: 'batch', lessonRefs: [{ id: '12', version: 'sample' }] })
    ctx.storage.set(key, stored)
    ctx.storage.set(key.slice(0, -2) + '12', { revision: 1, stage: 'pending', history: [],
      lesson: { enabled: true, version: 'sample', tag: '布局', text: '核对窗口宽度' } })
    assert.ok((await change('lesson', 1, { tag: '布局', text: '核对可用空间', enabled: true })).saved)
    assert.ok((await change('decision', 2, { kind: 'approve' })).saved)
    assert.ok((await change('move', 3, { move: 'send' })).saved)
    assert.ok((await change('move', 4, { move: 'reject', testFailed })).saved)
    const { items } = await request('board')
    const source = items.find(item => item.id === '12')
    const target = items.find(item => item.id === '11')
    assert.equal(target.lesson.enabled, false)
    assert.equal(Boolean(target.testFailed), testFailed)
    assert.equal(source.lesson.enabled, true)
    assert.deepEqual(source.lessonFeedback, { issued: 1, failed: testFailed ? ['11'] : [] })
    assert.deepEqual(calls, [])
  }
})

test('同一项目不能把一个候选提交关联到两张工单', async () => {
  const { request } = await fixture()
  async function candidate(id) {
    const card = { id, revision: 0 }
    const { version } = await request('detail', { card })
    return request('decision', { card, version, kind: 'candidate', commit: 'abc1234', memo: '示例方案', evidence: '仅核对源码', checked: true })
  }
  assert.ok((await candidate('11')).saved)
  assert.ok((await candidate('12')).problem)
})

test('批量集成只接受本地生成并明确认可的唯一候选', async () => {
  const { request } = await fixture()
  const card = { id: '11', revision: 0 }
  const { version } = await request('detail', { card })
  const commit = 'a'.repeat(40)
  const row = { id: '11', revision: 2, commit }
  assert.ok((await request('decision', { card, version, commit, kind: 'candidate', memo: '演示', evidence: '源码', checked: true })).saved)
  assert.ok((await request('decision', { card: { ...card, revision: 1 }, version, commit, kind: 'approve', checked: true })).saved)
  for (const input of [{ cards: [row] }, { cards: [row, row], checked: true }, { cards: [row], checked: true }]) {
    assert.ok((await request('integrate', input)).problem)
  }
  assert.ok((await request('recoverIntegration', { card: row })).problem)
})

test('复盘只发送已确认节选，未绑定仓库，草稿不能直接启用', async () => {
  const { request, ctx } = await fixture()
  const calls = []
  ctx.agents = {
    checkWorkflow() {}, requiredApp() {},
    async call(input) {
      calls.push(input)
      return { text: JSON.stringify({ finding: '保留已有入口', uncertainty: '缺少运行证据', lesson: '先核对共用组件' }) }
    },
  }
  const card = { id: '11', revision: 0 }
  const { version } = await request('detail', { card })
  assert.ok((await request('decision', { card, version, kind: 'takeover', checked: true })).saved)
  card.revision++
  assert.ok((await request('decision', { card, version, kind: 'complete', outcome: '已解决', memo: '未选中的人工说明' })).saved)
  card.revision++
  const input = { card, candidate: '', result: '+demo', explanation: '仅保留关键变化', checked: true }
  for (const change of [{ checked: false }, { result: 'x'.repeat(24001) }, { explanation: '' }, { result: '' }]) {
    assert.ok((await request('compareLesson', { ...input, ...change })).problem)
  }
  assert.equal(calls.length, 0)
  const result = await request('compareLesson', input)
  assert.equal(result.lesson, '先核对共用组件')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].project, undefined)
  assert.equal(calls[0].worktree, false)
  assert.doesNotMatch(calls[0].text, /未选中的人工说明|示例复现说明/)
  assert.ok((await request('lesson', { card, compared: true, tag: '', text: result.lesson, enabled: true })).saved)
  const stored = (await request('detail', { card })).card.lesson
  assert.equal(stored.draft, true)
  assert.equal(stored.enabled, false)
  assert.ok((await request('compareLesson', input)).problem)
  assert.equal(calls.length, 1)
})

test('手动分发先取得独占预留，旧窗口和错误批次不能覆盖，解除后不自动重派', async () => {
  const { request, tickets, calls } = await fixture()
  const { title, updated } = tickets.get('11')
  const input = { card: { id: '11', revision: 0 }, title, updated, claim: true }
  const { batch } = await request('dispatch', input)
  assert.ok(batch)
  assert.ok((await request('dispatch', input)).problem)
  const card = { id: '11', revision: 1 }
  assert.ok((await request('dispatch', { ...input, card })).problem)
  assert.ok((await request('release', { card, batch: 'obsolete', checked: true })).problem)
  assert.equal((await request('release', { card, batch, checked: true })).saved, true)
  const item = (await request('board')).items.find(row => row.id === card.id)
  assert.equal(item.preparation, undefined)
  assert.equal(item.stage, 'repair')
  assert.deepEqual(calls, [])
})

test('接管材料保留说明并只要求分析，远端更新后拒绝旧窗口复制', async () => {
  const { request, tickets, calls } = await fixture()
  const { version, issue } = await request('detail', { card: { id: '11' } })
  const result = await request('decision', { version, card: { id: '11', revision: 0 },
    kind: 'takeover', checked: true, memo: '优先核对共享布局' })
  const data = { card: { id: '11', revision: result.revision }, title: issue.title, updated: issue.updated }
  const { text } = await request('brief', data)
  assert.match(text, /^先只读分析/)
  assert.match(text, /优先核对共享布局/)
  assert.doesNotMatch(text, /同一会话最小修改/)
  tickets.get('11').updated = 'v2'
  assert.ok((await request('brief', data)).problem)
  assert.deepEqual(calls, [])
})

test('扫码登录在详情与调度均提示 API，异常处置按仓库和类型展示，可停止引用', async () => {
  const { request, ctx, local } = await fixture()
  assert.match((await request('board')).automation.mediaNotice, /扫码登录.*API 登录/)
  assert.match((await request('detail', { card: { id: '11' } })).mediaNotice, /API 登录/)
  const { version } = await request('detail', { card: { id: '11' } })
  for (const id of ['11','12']) await local(id, 'take')
  const entries = ctx.storage.entries('')
  for (const [key, card] of entries) {
    if (!key.endsWith('/11') && !key.endsWith('/12')) continue
    card.preparation = { version, run: 'sample', batch: key.slice(-2), phase: 'check', interruption: 'repeat', local: 'fixture' }
    ctx.storage.set(key, card)
  }
  const item = async id => (await request('board')).items.find(row => row.id === id)
  const first = await item('11')
  assert.equal(first.preparation.executing, false)
  const input = { card: { id: '11', revision: first.revision }, batch: '11', checked: true, reuse: true }
  assert.ok((await request('release', input)).problem)
  assert.ok((await request('release', { ...input, handling: '先确认是否缺少运行条件' })).saved)
  const next = await item('12')
  assert.equal(next.advice.length, 1)
  assert.equal(next.advice[0].id, '11')
  const [key, card] = ctx.storage.entries('').find(([name]) => name.endsWith('/12'))
  for (const change of [{ interruption: 'budget' }, { local: 'other' }]) {
    ctx.storage.set(key, { ...card, preparation: { ...card.preparation, ...change } })
    assert.deepEqual((await item('12')).advice, [])
  }
  ctx.storage.set(key, card)
  const released = await item('11')
  assert.ok(released.hold)
  assert.ok((await request('disableHandling', { card: { id: '11', revision: released.revision },
    checked: true, batch: '11', at: released.handling.at })).saved)
  assert.deepEqual((await item('12')).advice, [])
  assert.equal((await item('11')).handling.memo, '先确认是否缺少运行条件')
  for (const kind of ['takeover', 'complete']) {
    const revision = (await item('11')).revision
    assert.ok((await request('decision', { card: { id: '11', revision }, version, checked: true,
      kind, outcome: '已解决', memo: '先核对共享配置' })).saved)
  }
  assert.equal((await item('11')).lesson.draft, true)
  assert.equal((await item('11')).lesson.enabled, false)
})

test('项目与调度双向共享仓库，拒绝失效绑定与过期窗口，更换仓库后必须重新授权', async () => {
  const { ctx, request, calls } = await fixture()
  ctx.agents = { checkWorkflow({ project, issue }) {
    if (issue.project !== '42' || !['first', 'second'].includes(project)) return '绑定失效'
  } }
  ctx.definitions = { get: () => ({}), load: () => ({ graph: { nodes: [{ type: 'repair.run', config: { project: '42' } }] } }) }
  const base = { revision: 0, settingsRevision: 0, assignee: '示例处理人', local: 'first' }
  assert.ok((await request('settings', { ...base, local: 'invalid' })).problem)
  assert.ok((await request('settings', base)).saved)
  const first = await request('board')
  assert.equal(first.automation.local, 'first')
  assert.equal(first.automation.enabled, false)
  assert.ok((await request('automation', { revision: first.automation.revision, operation: 'save', checked: true,
    owner: base.assignee, local: 'second', workflow: 'demo', status: '待处理', titleContains: '示例',
    limit: 2, concurrency: 1, enabled: true })).saved)
  const next = await request('board')
  assert.equal(next.automation.local, 'second')
  assert.ok((await request('settings', { ...base, settingsRevision: 1, revision: first.automation.revision })).problem)
  assert.ok((await request('settings', { ...base, settingsRevision: 1, revision: next.automation.revision })).saved)
  const after = await request('board')
  assert.equal(after.automation.workflow, 'demo')
  assert.equal(after.automation.enabled, false)
  assert.equal(after.automation.assignee, undefined)
  assert.equal(after.automation.local, 'first')
  assert.ok((await request('settings', { ...base, revision: after.automation.revision })).problem)
  assert.deepEqual(calls, [])
})
