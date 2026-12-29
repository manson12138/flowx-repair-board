import test from 'node:test'
import assert from 'node:assert/strict'
import { demoSession } from '../client.modules/demo.js'
import { reference } from '../client.modules/ui.js'
import { reviewStatus } from '../client.modules/desk.js'
import { manualEligible } from '../client.modules/automation.js'

// 演示只操作内存，复用页面的筛选、版本引用和状态判定。
function scenario() {
  const { board, request, route } = demoSession()
  const item = id => board.items.find(row => row.id === String(id))
  const send = (id, action, data = {}) => request(action, { card: reference(item(id)), ...data })
  const decide = (id, kind, memo = '') => send(id, 'decision', {
    checked: true, kind, memo, outcome: '已解决', commit: item(id).review?.commit || '',
  })
  return { board, request, item, send, decide, route }
}

test('演示窗口互相隔离，旧版卡片和非演示操作均拒绝', () => {
  const first = scenario()
  const second = scenario()
  const card = reference(first.item(101))
  first.decide(101, 'approve')
  assert.equal(reviewStatus(first.item(101)), '已认可')
  assert.equal(reviewStatus(second.item(101)), '待审阅')
  assert.throws(() => first.request('decision', { card, kind: 'revoke' }))
  for (const action of ['submit','automation','dispatch']) assert.throws(() => first.send(101, action))
})

test('模拟退回后仅允许手选重修，历史与新候选分开保存', () => {
  const { board, item, decide, send } = scenario()
  const before = item(102).candidate.commit
  assert.throws(() => decide(102, 'return'))
  decide(102, 'return', '请核对间距')
  assert.equal(manualEligible(item(102), board.automation), true)
  send(102, 'retry')
  assert.equal(reviewStatus(item(102)), '待审阅')
  assert.notEqual(item(102).candidate.commit, before)
  assert.match(item(102).review.memo, /请核对间距/)
  assert.equal(item(102).priorAttempts.count, 2)
  assert.throws(() => send(102, 'retry'))
})

test('模拟接管后确认经验才进入同标签的会话材料', () => {
  const { decide, send, item } = scenario()
  decide(104, 'takeover')
  decide(104, 'complete', '先检查最新高度回调')
  assert.equal(item(104).lesson.enabled, false)
  assert.doesNotMatch(send(102, 'brief').text, /最新高度回调/)
  send(104, 'lesson', { ...item(104).lesson, enabled: true })
  assert.match(send(102, 'brief').text, /最新高度回调/)
  assert.doesNotMatch(send(101, 'brief').text, /最新高度回调/)
})

test('模拟恢复不等于同意，推进队列时只完成当前设备单', () => {
  const { request, send, item } = scenario()
  assert.equal(reviewStatus(item(106)), '待核实')
  send(106, 'recoverCandidate')
  assert.equal(reviewStatus(item(106)), '待审阅')
  assert.throws(() => send(106, 'recoverCandidate'))
  assert.equal(reviewStatus(item(108)), '等待模拟器')
  request('advance')
  assert.equal(reviewStatus(item(107)), '待审阅')
  assert.equal(item(108).preparation.phase, 'device')
  request('advance')
  assert.equal(reviewStatus(item(108)), '待审阅')
  assert.throws(() => request('advance'))
})

test('模拟集成先排除重叠文件，分开确认送验和验收', () => {
  const { decide, item, request, send } = scenario()
  decide(101, 'approve')
  decide(103, 'approve')
  const cards = [101,103,105].map(id => ({ ...reference(item(id)), commit: item(id).review.commit }))
  assert.deepEqual(request('previewIntegration', { cards }).independent, ['101'])
  assert.throws(() => request('integrate', { cards, checked: true }))
  assert.equal(item(101).integration, undefined)
  request('integrate', { cards: cards.slice(0,1), checked: true })
  assert.equal(reviewStatus(item(101)), '已认可')
  send(101, 'deliver')
  assert.equal(item(101).stage, 'verification')
  send(101, 'deliver')
  assert.equal(reviewStatus(item(101)), '本地已验证')
})

test('体验路线随实际决定变化，预检跟随恢复和模拟设备状态', () => {
  const { request, send, decide, route } = scenario()
  const count = () => route().filter(row => row.done).length
  const warnings = () => request('preflight').checks.filter(row => row.state === 'warn')
  assert.equal(count(), 0)
  assert.equal(warnings().length, 2)
  decide(101, 'approve')
  assert.equal(count(), 1)
  decide(101, 'revoke')
  assert.equal(count(), 0)
  send(106, 'recoverCandidate')
  request('advance')
  assert.match(warnings()[0].detail, /108/)
  request('advance')
  assert.equal(warnings().length, 0)
  assert.equal(count(), 2)
  assert.equal(scenario().route().some(row => row.done), false)
})

test('接管草稿保留模拟复现证据，经验启用后匹配无标签示例', () => {
  const { send, decide } = scenario()
  decide(104, 'takeover', '核对输入法')
  const draft = send(104, 'brief').text
  assert.match(draft, /先只读分析/)
  assert.match(draft, /尝试 6 次/)
  assert.match(draft, /核对输入法/)
  decide(104, 'complete', '检查高度变化')
  const lesson = { tag: '布局', phrase: '工具栏', text: '检查高度变化', days: 30 }
  send(104, 'lesson', { ...lesson, enabled: true })
  assert.match(send(108, 'brief').text, /检查高度变化/)
  send(104, 'lesson', { ...lesson, enabled: false })
  assert.doesNotMatch(send(108, 'brief').text, /检查高度变化/)
})

test('演示中测试打回只关联实际重修时引用的经验版本，退回原因能带入下一轮', () => {
  const { item, decide, send, request, board, route } = scenario()
  decide(104, 'takeover')
  decide(104, 'complete', '检查窗口高度')
  const lesson = { tag: '布局', text: '检查窗口高度', enabled: true }
  send(104, 'lesson', lesson)
  assert.match(send(102, 'brief').text, /检查窗口高度/)
  assert.equal(item(104).lessonFeedback.issued, 0)
  decide(102, 'return', '核对间距')
  send(102, 'retry')
  decide(102, 'approve')
  request('integrate', { cards: [{ ...reference(item(102)), commit: item(102).review.commit }], checked: true })
  send(102, 'deliver')
  assert.throws(() => send(102, 'reject', { memo: ' ' }))
  send(102, 'reject', { memo: '横屏仍异常' })
  assert.equal(manualEligible(item(102), board.automation), true)
  assert.equal(route().find(row => row.label === '测试打回').done, true)
  assert.deepEqual(item(104).lessonFeedback, { issued: 1, failed: ['102'] })
  assert.equal(item(104).lesson.enabled, true)
  send(104, 'lesson', { ...lesson, text: '检查横屏状态' })
  assert.deepEqual(item(104).lessonFeedback, { issued: 0, failed: [] })
  send(102, 'retry')
  assert.match(item(102).review.memo, /横屏仍异常/)
  assert.deepEqual(item(104).lessonFeedback, { issued: 1, failed: [] })
})

test('模拟超时后设备队列可以收尾，重置不继承暂停记录', () => {
  const { board, request, item } = scenario()
  request('waitReceipt')
  assert.equal(board.automation.last.paused, true)
  assert.throws(() => request('waitReceipt'))
  request('advance')
  assert.equal(reviewStatus(item(108)), '模拟器复现与复测')
  request('advance')
  assert.equal(board.automation.running, false)
  assert.ok(board.automation.last.ended)
  assert.equal(scenario().board.automation.last, undefined)
})

test('演示接管草稿显示材料缺口，不包含原路径', () => {
  const { send } = scenario()
  const draft = send(104, 'brief').text
  assert.match(draft, /视频 1 · 附件 1/)
  assert.doesNotMatch(draft, /keyboard.mov|steps.txt/)
})

test('演示逐帧回执及异常处置仅在当前窗口展示', () => {
  const { item, send } = scenario()
  assert.match(item(103).report.media, /180\/180/)
  send(106, 'recoverCandidate', { handling: '先核对候选引用', reuse: true })
  assert.equal(item(106).handling.reuse, true)
  send(106, 'disableHandling')
  assert.equal(item(106).handling.reuse, false)
  assert.equal(scenario().item(106).handling, undefined)
})
