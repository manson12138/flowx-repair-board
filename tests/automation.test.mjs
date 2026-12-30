import test from 'node:test'
import assert from 'node:assert/strict'
import { automation, finishManaged, recoverCandidate } from '../automation.mjs'
import { compareRegistered, repositoryReader } from '../comparison.mjs'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, rm, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sourceEdits, replaceSource, prepareIntegration } from '../candidate.mjs'
import { selections, deviceEvidence } from '../evidence.mjs'
import { manualEligible, matchReceipt, cleanupReport } from '../client.modules/automation.js'
import { repeatedFailure } from '../client.modules/activity.js'
import { summarizeBatch } from '../client.modules/desk.js'
import { decide, editLesson } from '../review.mjs'
import { move, versionOf } from '../board.mjs'
import { relatedLessons } from '../client.modules/lessons.js'
import { issueMaterials } from '../client.modules/materials.js'
import { sameTicket, repairBrief } from '../strategy.mjs'

const prefix = 'demo/42/'
const link = 'https://www.figma.com/design/sampleBoard/design?node-id=8-10'
const preparedReply = { result: 'fixed', memo: '复用已有主题资源', evidence: '核对共享入口' }
const blocked = { result: 'handoff', memo: '依赖运行状态', evidence: '请复现' }

// 使用内存目录和代理，不连接工单服务、Git、模型或设备。
async function setup(options = {}) {
  const items = ['11', '12', '13'].map(id => ({ id, title: 'Android 示例', status: '待处理', statusKey: 'open',
    description: link, assignee: '示例处理人', kind: 'bug', updated: 'v1' }))
  const calls = [], exports = []
  const data = new Map([['settings/' + prefix, { assignee: items[0].assignee }]])
  const storage = {
    get: key => structuredClone(data.get(key)),
    set: (key, value) => data.set(key, structuredClone(value)),
    entries: key => structuredClone([...data].filter(([name]) => name.startsWith(key))),
  }
  const projects = {
    sync() {},
    catalog: () => ({ items, total: items.length, warnings: [] }),
    detail: ({ issue }) => structuredClone(items.find(item => item.id === issue)),
  }
  const ctx = {
    storage,
    apps: { connection: () => ({}), isCurrent: () => true },
    definitions: { get: () => ({}), load: () => ({ graph: { nodes: [{ type: 'repair.run', config: { project: '42' } }] } }) },
    workflows: { start: async () => {} },
    agents: {
      requiredApp() {}, checkWorkflow() {},
      channelProjects: () => [{ id: 'fixture', cwd: options.cwd }],
      async call(input, origin, signal) {
        calls.push(input)
        const turn = 'turn-' + calls.length
        const response = await (options.answer || (() => preparedReply))(input, signal)
        return { text: JSON.stringify(response), chat: 'chat-' + (input.issue?.id || 'visual'), turn }
      },
    },
    nodes: { entry: () => ({ plugin: 'flowx-app-figma', definition: {
      input: { parse: value => value }, output: { parse: value => value },
      execute({ url }) {
        exports.push(url)
        return { framePath: 'demo.json', layers: 1, warnings: options.warnings || [], icons: 0 }
      },
    } }) },
  }
  const runner = automation(ctx, projects, () => 'demo')
  const control = input => runner.control(prefix, '42', { checked: true, revision: 1, ...input }, () => {})
  await control({ operation: 'save', revision: 0, enabled: true, owner: items[0].assignee, status: items[0].status,
    titleContains: 'Android', workflow: 'demo', local: 'fixture', limit: 3, concurrency: 1, ...options.settings })
  const run = (runId = 'demo-run') => runner.run({ project: '42' }, {
    workflow: { definitionId: 'demo' }, runId, nodeId: 'run', signal: new AbortController().signal, attempt: 1, callIndex: 1,
  })
  return { ctx, run, control, items, calls, exports, runner, card: id => storage.get(prefix + id) }
}

test('目录服务可以省略项目字段，不能接受其他站点或冲突项目', () => {
  const issue = { id: '11', kind: 'bug', site: '' }
  assert.equal(sameTicket(issue, '42', '11'), true)
  assert.equal(sameTicket({ ...issue, project: '43' }, '42', '11'), false)
  assert.equal(sameTicket({ ...issue, site: 'elsewhere' }, '42', '11'), false)
})

test('简单单不导出设计，重复批次不重复调用，结果待核实', async () => {
  const fixture = await setup({ settings: { design: true } })
  const result = await fixture.run()
  assert.deepEqual(result.rows.map(row => row.state), ['receipt', 'receipt', 'receipt'])
  assert.equal(fixture.exports.length, 0)
  assert.equal(fixture.calls.length, 3)
  assert.ok(fixture.calls.every(task => task.mode === 'ask' && task.worktree && task.strategy === 'new'))
  assert.equal(fixture.card('11').reviews, undefined)
  assert.deepEqual((await fixture.run('another')).rows, [])
})

test('只允许本单规范选区，去掉分享参数，按需导出并使用原会话', async () => {
  assert.deepEqual(selections({ description: [link + '&extra=demo', link, link.replace('figma.com', 'figma.com.invalid'),
    link.replace('https://', 'http://'), link.replace('8-10', 'invalid')].join(' ') }), [link])
  const fixture = await setup({ settings: { design: true, limit: 1 },
    answer: input => input.chat ? preparedReply : { ...blocked, result: 'design', index: 0, needsIcons: false } })
  const result = await fixture.run()
  assert.deepEqual(fixture.exports, [link])
  assert.equal(fixture.calls.length, 2)
  assert.equal(fixture.calls[1].chat, 'chat-11')
  assert.equal(fixture.calls[1].strategy, 'resume')
  assert.equal(result.rows[0].state, 'receipt')
})

test('图标缺失、选区越界或未授权时不续聊，不登记已修复', async () => {
  for (const [design, index] of [[true, 0], [false, 0], [true, 9]]) {
    const fixture = await setup({ settings: { design, limit: 1 },
      answer: () => ({ ...blocked, result: 'design', index, needsIcons: true }) })
    await fixture.run()
    assert.equal(fixture.calls.length, 1)
    assert.equal(fixture.exports.length, design && !index ? 1 : 0)
    assert.equal(fixture.card('11').preparation.phase, 'check')
  }
})

test('两张并发占满时暂停接单，拒绝重入，已启动的任务可以完成', async () => {
  const waiting = Promise.withResolvers()
  const ready = Promise.withResolvers()
  let count = 0
  const fixture = await setup({ settings: { concurrency: 2 }, answer: async () => {
    if (++count === 2) ready.resolve()
    await waiting.promise
    return blocked
  } })
  const batch = fixture.run()
  await ready.promise
  await assert.rejects(fixture.run('duplicate'))
  await fixture.control({ operation: 'pause' })
  waiting.resolve()
  assert.equal((await batch).rows.length, 2)
  assert.equal(fixture.card('13'), undefined)
  assert.equal(fixture.card('11').reviews[0].kind, 'handoff')
  await assert.rejects(fixture.run('later'))
})

test('手选仅派发一次，过期运行编号无法变为整批自动接单', async () => {
  const fixture = await setup()
  const ref = { ...fixture.items[1], revision: 0 }
  const { runId } = await fixture.control({ operation: 'start', cards: [ref] })
  await fixture.run(runId)
  assert.deepEqual(fixture.calls.map(task => task.issue.id), ['12'])
  await assert.rejects(fixture.run(runId))
  await assert.rejects(fixture.run('repair-board-expired'))
})

test('取消后保留预留，执行中工单变化后不能登记', async () => {
  const started = Promise.withResolvers()
  const fixture = await setup({ settings: { limit: 1 }, answer: (_, signal) => new Promise(resolve => {
    signal.addEventListener('abort', () => resolve(preparedReply), { once: true })
    started.resolve()
  }) })
  const running = fixture.run()
  await started.promise
  fixture.runner.stop(prefix + '11', fixture.card('11').preparation.batch)
  await running
  assert.equal(fixture.card('11').preparation.phase, 'check')
  const changed = await setup({ settings: { limit: 1 }, answer: () => {
    changed.items[0].updated = 'v2'
    return preparedReply
  } })
  await changed.run()
  assert.equal(changed.card('11').preparation.phase, 'check')
})

test('只接受本单已清理且未撤回的宿主回执，登记前复核内容版本', async () => {
  const fixture = await setup({ settings: { limit: 1 } })
  await fixture.run()
  const card = fixture.card('11')
  const prepared = card.preparation
  const workspace = { merged: 'b'.repeat(40), proposed: 'b'.repeat(40), before: 'a'.repeat(40), candidate: 'b'.repeat(40), cleaned: true }
  const task = { issue: fixture.calls[0].issue, project: 'fixture', worktree: true, status: 'completed',
    turn: prepared.turn, taskKey: prepared.taskKey, runId: prepared.run, workspace }
  const read = item => matchReceipt([item], prepared, '42', '11')
  assert.equal(read({ ...task, turn: 'other' }), undefined)
  assert.equal(read({ ...task, workspace: { ...workspace, cleaned: false } }), undefined)
  assert.equal(read({ ...task, undoStatus: 'completed' }), undefined)
  const input = { ...read(task), batch: prepared.batch, checked: true, kind: 'candidate' }
  assert.throws(() => finishManaged(card, { ...fixture.items[0], title: '变更' }, input))
  finishManaged(card, fixture.items[0], input)
  assert.equal(card.reviews[0].commit, workspace.merged)
  assert.equal(card.preparation, undefined)
})

test('人工方案只对照相同基线或直接修订，拒绝跨单拼接', async () => {
  const card = { reviews: [{ kind: 'candidate', commit: 'b', base: 'a', version: 'v1' },
    { kind: 'takeover' }, { kind: 'complete', commit: 'c', version: 'v1', outcome: '已解决' }] }
  const reader = { parent: commit => commit === 'b' ? 'a' : 'b', diff: (base, commit) => base + commit }
  assert.deepEqual(await compareRegistered(reader, card), { candidate: 'ab', result: 'ac' })
  await assert.rejects(compareRegistered({ ...reader, parent: commit => commit === 'b' ? 'a' : 'x' }, card))
})

test('接管后带入前一轮诊断，人工处理说明默认只形成未启用草稿', async () => {
  const fixture = await setup({ settings: { limit: 1 }, answer: () => blocked })
  await fixture.run()
  const card = fixture.card('11')
  const issue = fixture.items[0]
  const version = card.reviews[0].version
  decide(card, issue, { kind: 'takeover', version, checked: true })
  assert.match(repairBrief(issue, card, []), /依赖运行状态/)
  decide(card, issue, { kind: 'complete', version, memo: '先检查列表恢复时机', outcome: '已解决' })
  assert.equal(card.lesson.enabled, false)
  assert.equal(card.lesson.draft, true)
  assert.equal(card.lesson.text, '先检查列表恢复时机')
})

const samplePath = 'app/src/main/java/Example.kt'
const edit = { path: samplePath, before: 'oldValue', after: 'newValue' }
const deviceSettings = { candidate: true, emulator: 'emulator-5554', deviceChecked: true }
const needsDevice = { ...blocked, result: 'device', intermittent: true }
const cleanup = { diagnosticsRemoved: true, workspaceClean: true }

test('候选只接受唯一且不重叠的既有源码替换', () => {
  const old = 'oldValue and other'
  assert.equal(replaceSource(old, [edit, { before: 'other', after: 'next' }]), 'newValue and next')
  assert.throws(() => replaceSource(old, [edit, { before: 'old', after: 'new' }]))
  assert.throws(() => replaceSource(old + old, [edit]))
  assert.throws(() => sourceEdits([{ ...edit, path: '../' + samplePath }]))
  assert.throws(() => sourceEdits([{ ...edit, after: 'RB_DIAG_example' }]))
  assert.throws(() => sourceEdits([{ ...edit, path: 'app/build.gradle.kt' }]))
})

test('设备必须单独授权，未授权不续聊，不接受真机序列号', async () => {
  await assert.rejects(setup({ settings: { ...deviceSettings, deviceChecked: false } }))
  await assert.rejects(setup({ settings: { ...deviceSettings, emulator: 'physical' } }))
  const fixture = await setup({ settings: { candidate: true, limit: 1 }, answer: () => needsDevice })
  assert.equal((await fixture.run()).rows[0].state, 'handoff')
  assert.equal(fixture.calls.length, 1)
})

test('偶现必须有修改前复现和清理后多次通过的记录', () => {
  const verification = { ...cleanup, attempts: 4, reproduced: 1, retests: 4, failures: 0 }
  const check = changes => deviceEvidence({ verification: { ...verification, ...changes }, hashes: {} }, true)
  assert.equal(check({}).retests, 4)
  for (const changes of [{ attempts: 1 }, { reproduced: 0 }, { retests: 1 }, { failures: 1 }, { workspaceClean: false }]) {
    assert.throws(() => check(changes))
  }
})

test('设备会话未清理时保留占用，后续工单不能复用该模拟器', async () => {
  const fixture = await setup({ settings: deviceSettings, answer: input => input.chat ? blocked : needsDevice })
  assert.deepEqual((await fixture.run()).rows.map(row => row.state), ['check', 'handoff', 'handoff'])
  assert.equal(fixture.calls.filter(input => input.chat).length, 1)
  assert.match(fixture.calls[1].text, /emulator-5554/)
  assert.match(fixture.card('11').preparation.marker, /^RB_DIAG_/)
})

test('声明已清理的人工移交释放设备，简单源码检查不使用设备', async () => {
  const fixture = await setup({ settings: deviceSettings, answer: input =>
    input.issue.id === '12' ? blocked : input.chat ? { ...blocked, verification: cleanup } : needsDevice })
  await fixture.run()
  assert.deepEqual(fixture.calls.filter(input => input.chat).map(input => input.issue.id), ['11', '13'])
})

// 仅在运行此用例时创建临时仓库，保留刻意制造的暂存和未暂存差异以检查隔离。
test('独立候选一次发布，保留当前分支、工作目录和暂存内容，拒绝错误复测哈希', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'board-fixture-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], {
    cwd, encoding: 'utf8', env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  }).trim()
  git('init', '-q')
  await mkdir(join(cwd, 'app/src/main/java'), { recursive: true })
  const write = value => writeFile(join(cwd, samplePath), 'val demo = ' + value + '\n')
  await write('oldValue')
  git('add', samplePath)
  git('commit', '-qm', 'baseline')
  const base = git('rev-parse', 'HEAD')
  await write('staged')
  git('add', samplePath)
  await write('local')
  const state = () => [git('rev-parse', 'HEAD'), git('diff'), git('diff', '--cached')]
  const before = state()
  const response = { ...preparedReply, base, edits: [edit] }
  const fixture = await setup({ cwd, settings: { ...deviceSettings, limit: 2 }, answer: input =>
    input.issue.id === '11' ? response : !input.chat ? needsDevice : { ...response, hashes: { [samplePath]: base },
      verification: { ...cleanup, attempts: 3, reproduced: 1, retests: 3, failures: 0 } } })
  assert.deepEqual((await fixture.run()).rows.map(row => row.state), ['candidate', 'check'])
  const event = fixture.card('11').reviews[0]
  assert.equal(git('rev-parse', event.ref), event.commit)
  assert.equal(git('rev-parse', event.ref + '^'), base)
  assert.equal(git('show', event.ref + ':' + samplePath), 'val demo = newValue')
  assert.equal(git('for-each-ref', '--format=%(refname)', 'refs/repair-board'), event.ref)
  assert.deepEqual(state(), before)
})

test('同批同一选区导出失败后停止重复导出，其他请求仍执行', async () => {
  const fixture = await setup({ settings: { design: true }, answer: input => input.chat ? blocked :
    { ...blocked, result: 'design', index: 0, needsIcons: input.issue.id !== '13' } })
  const batch = await fixture.run()
  assert.deepEqual(batch.rows.map(row => row.state), ['check', 'handoff', 'handoff'])
  assert.equal(fixture.exports.length, 2)
  const last = fixture.card('13').reviews[0]
  assert.equal(last.calls, 2)
  assert.deepEqual(Object.keys(last.timings), ['source', 'design', 'resume'])
  assert.equal(last.tokens, undefined)
})

test('读取设计后仍重复申请则转人工，不进入第三轮', async () => {
  const fixture = await setup({ settings: { design: true, limit: 1 },
    answer: () => ({ ...blocked, result: 'design', index: 0, needsIcons: false }) })
  assert.equal((await fixture.run()).rows[0].state, 'handoff')
  assert.equal(fixture.calls.length, 2)
  assert.match(fixture.card('11').reviews[0].evidence, /停止重复导出/)
})

test('中断核对只采纳本次任务的全部轮次，不能把已合并或缺失回执解释为清理', () => {
  const prepared = { calls: 2, local: 'fixture', run: 'demo', taskKey: 'key' }
  const task = { issue: { app: 'tapd', site: '', project: '42', id: '11', kind: 'bug' }, worktree: true,
    project: 'fixture', runId: 'demo', taskKey: 'key', status: 'completed', workspace: { cleaned: true }, turn: 'first' }
  const check = next => cleanupReport([task, { ...task, turn: 'second', ...next }], prepared, '42', '11')
  assert.match(check({}).message, /已清理/)
  assert.match(check({ runId: 'other' }).message, /缺少/)
  assert.match(check({ workspace: { merged: 'a', cleaned: true } }).message, /合并线索/)
  assert.equal(check({ status: 'running' }).busy, true)
})

test('重复失败要求三次独立且相同的末尾活动，正常复测和成功步骤会中断计数', () => {
  const items = ['a', 'b', 'c'].map(id => ({ id, type: 'activity', status: 'failed', exitCode: 1, text: 'demo', detail: 'missing' }))
  const check = list => repeatedFailure({ items: list, status: 'running' })
  assert.equal(check(items), true)
  assert.equal(check(items.slice(1)), false)
  assert.equal(check([...items, items[2]]), false)
  assert.equal(check([...items, { ...items[0], id: 'd', detail: 'changed' }]), false)
  assert.equal(check([...items, { type: 'activity', status: 'completed' }]), false)
})

test('批次中位数分开统计，未知 Token 不作零消耗', () => {
  assert.deepEqual(summarizeBatch([{ elapsedSeconds: 4 }, { elapsedSeconds: 8, tokens: 0 }, { workSeconds: 2, tokens: 6 }]),
    ['单张总耗时中位数 6 秒（2 张）', '主动处理中位数 2 秒（1 张）', '已知 Token 6（2/3 张）'])
  assert.deepEqual(summarizeBatch([{}]), [])
})

test('自动移交后的人工差异只取本单父提交，不带入旧候选', async () => {
  const card = { reviews: [{ kind: 'candidate', base: 'a', commit: 'b' }, { kind: 'handoff', version: 'v1', local: 'demo' },
    { kind: 'complete', version: 'v1', outcome: '已解决', commit: 'c' }] }
  const reader = { local: 'demo', parent: () => 'p', diff: (base, commit) => base + commit }
  assert.deepEqual(await compareRegistered(reader, card), { candidate: '', result: 'pc' })
  await assert.rejects(compareRegistered({ ...reader, local: 'other' }, card))
})

// 在临时仓库复用调度器产生的真实候选，检查重复提交、共享文件和本地未提交修改。
async function isolatedRepository(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'board-integration-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], {
    cwd, encoding: 'utf8', env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  }).trim()
  git('init', '-q')
  const other = samplePath.replace('Example', 'ExampleDetail')
  await mkdir(join(cwd, 'app/src/main/java'), { recursive: true })
  for (const file of [samplePath, other]) await writeFile(join(cwd, file), 'val demo = oldValue\n')
  git('add', samplePath, other)
  git('commit', '-qm', 'baseline')
  const base = git('rev-parse', 'HEAD')
  await writeFile(join(cwd, samplePath), 'staged\n')
  git('add', samplePath)
  await writeFile(join(cwd, samplePath), 'local\n')
  const state = () => [git('rev-parse', 'HEAD'), git('diff'), git('diff', '--cached')]
  const original = state()
  return { cwd, git, other, base, state, original }
}

test('批量集成按顺序生成独立提交，冲突不发布，可核对回执且不能重复集成', async t => {
  const { cwd, git, other, base, state, original } = await isolatedRepository(t)
  const fixture = await setup({ cwd, settings: { candidate: true }, answer: input => ({
    ...preparedReply, base, edits: [{ ...edit, path: input.issue.id === '12' ? other : samplePath }],
  }) })
  await fixture.run()
  const rows = fixture.items.map(({ id }) => ({ id, ...fixture.card(id).reviews[0] }))
  const signal = new AbortController().signal
  const prepare = picks => prepareIntegration(fixture.ctx, { project: '42', local: 'fixture' }, picks, signal)
  const preview = await prepareIntegration(fixture.ctx, { project: '42', local: 'fixture' }, rows, signal, true)
  assert.deepEqual(preview, { independent: ['12'], conflicts: [{ path: samplePath, ids: ['11', '13'] }] })
  assert.equal(git('for-each-ref', 'refs/heads/repair-board/', 'refs/repair-board-integrations/'), '')
  assert.deepEqual(state(), original)
  await assert.rejects(prepare([rows[0], rows[2]]), /同一文件/)
  const staged = await prepare(rows.slice(0, 2))
  await assert.rejects(staged.publish(() => { throw new Error('stale') }), /stale/)
  assert.equal(git('for-each-ref', 'refs/heads/repair-board/'), '')
  await staged.publish(() => {})
  assert.equal(git('rev-list', '--count', base + '..' + staged.branch), '2')
  assert.equal(git('rev-parse', staged.branch + '^'), rows[0].commit)
  assert.equal(git('show', staged.branch + ':' + other), 'val demo = newValue')
  const reader = repositoryReader(fixture.ctx, 'fixture', '42', '12', signal)
  assert.deepEqual(await reader.integration(rows[1]), { branch: staged.branch, branchCommit: staged.entries[1].integrated })
  await assert.rejects(staged.publish(() => {}))
  assert.deepEqual(state(), original)
})

// 用可控的会话结束信号安排先后顺序，不依赖计时器或真实模拟器。
for (const scenario of ['正常交接', '取消等待', '等待期间工单变化', '前一单清理不明']) {
  test('设备排队不占用源码名额 · ' + scenario, { timeout: 5000 }, async () => {
    const first = Promise.withResolvers()
    const release = Promise.withResolvers()
    const simple = Promise.withResolvers()
    const fixture = await setup({ settings: { ...deviceSettings, concurrency: 2 }, answer: async input => {
      if (input.issue.id === '13') {
        simple.resolve()
        return blocked
      }
      if (!input.chat) {
        if (input.issue.id === '12') await first.promise
        return needsDevice
      }
      if (input.issue.id === '11') {
        first.resolve()
        await release.promise
        if (scenario === '前一单清理不明') return blocked
      }
      return { ...blocked, verification: cleanup }
    } })
    const batch = fixture.run()
    await simple.promise
    try {
      const waiting = fixture.card('12').preparation
      assert.equal(waiting.phase, 'deviceWait')
      assert.equal(waiting.marker, undefined)
      assert.equal(fixture.ctx.storage.get('device/' + deviceSettings.emulator).key, prefix + '11')
      if (scenario === '取消等待') fixture.runner.stop(prefix + '12', waiting.batch)
      if (scenario === '等待期间工单变化') fixture.items[1].description = '预期有变'
    } finally {
      release.resolve()
    }
    await batch
    const turns = fixture.calls.filter(task => task.chat).map(task => task.issue.id)
    assert.deepEqual(turns, scenario === '正常交接' ? ['11', '12'] : ['11'])
    const card = fixture.card('12')
    const report = card.preparation || card.reviews.at(-1)
    assert.ok(report.timings.deviceWait >= 0)
    if (scenario === '前一单清理不明') {
      assert.match(report.evidence, /占用尚未核实/)
      assert.equal(fixture.ctx.storage.get('device/' + deviceSettings.emulator).key, prefix + '11')
    } else {
      assert.equal(fixture.ctx.storage.get('device/' + deviceSettings.emulator), null)
      if (scenario !== '正常交接') assert.equal(report.phase, 'check')
    }
  })
}

test('人工移交后手选重试，正文变化即跳过，不扩大范围', async () => {
  const fixture = await setup({ answer: () => blocked })
  await fixture.run()
  const issue = fixture.items[0]
  const card = fixture.card(issue.id)
  const item = { ...issue, ...card, review: card.reviews.at(-1) }
  assert.ok(manualEligible(item, fixture.runner.config(prefix)))
  assert.equal(manualEligible({ ...item, agent: { open: true } }, fixture.runner.config(prefix)), false)
  const { runId } = await fixture.control({ operation: 'start', cards: [item] })
  issue.description = '补充复现条件'
  assert.deepEqual((await fixture.run(runId)).rows, [{ id: '11', state: 'skipped' }])
  assert.equal(fixture.calls.length, 3)
})

test('验收退回后手选重修，常规合并回执保留退回历史', async () => {
  const fixture = await setup()
  const issue = fixture.items[0]
  const card = { stage: 'pending', revision: 0, history: [] }
  move(card, { move: 'send', memo: '演示送验', commit: 'abcdef0' }, issue)
  move(card, { move: 'reject', memo: '检查父容器', commit: '' }, issue)
  fixture.ctx.storage.set(prefix + issue.id, card)
  const { runId } = await fixture.control({ operation: 'start', cards: [{ ...issue, revision: card.revision }] })
  assert.equal((await fixture.run(runId)).rows[0].state, 'receipt')
  assert.match(fixture.calls[0].text, /检查父容器/)
  const result = fixture.card(issue.id)
  finishManaged(result, issue, { checked: true, kind: 'candidate', batch: result.preparation.batch,
    turn: result.preparation.turn, commit: 'abcdef1', base: 'abcdef0' })
  assert.equal(result.history.at(-1).action, 'reject')
  assert.equal(result.reviews.at(-1).commit, 'abcdef1')
})

// 串联同一批卡片的夜间处理、早间审阅和下一批经验引用。只有临时目录中的 Git 是真实执行。
test('模拟夜间批次到次日审阅、退回、接管、独立集成与经验复用', async t => {
  const { cwd, git, other, base, state, original } = await isolatedRepository(t)
  const fixture = await setup({ cwd, settings: { candidate: true, design: true }, answer: input => {
    const id = input.issue.id
    if (id === '13' || id === '14') return blocked
    if (id === '11') return { ...preparedReply, base, edits: [edit] }
    if (input.text.includes('复用父级状态')) {
      return { ...preparedReply, base, edits: [{ ...edit, path: other, after: 'parentValue' }] }
    }
    return input.chat ? { ...preparedReply, base, edits: [{ ...edit, path: other }] } :
      { ...blocked, result: 'design', index: 0, needsIcons: false }
  } })
  const { items, card, calls, exports, ctx } = fixture
  assert.deepEqual((await fixture.run()).rows.map(row => row.state), ['candidate', 'candidate', 'handoff'])
  assert.deepEqual(calls.map(task => task.issue.id), ['11', '12', '12', '13'])
  assert.deepEqual(exports, [link])
  const save = (id, value) => ctx.storage.set(prefix + id, value)
  function review(issue, kind, fields = {}) {
    const current = card(issue.id)
    const last = current.reviews.at(-1)
    decide(current, issue, { version: last.version, commit: last.commit, kind, checked: true, ...fields })
    save(issue.id, current)
  }
  review(items[0], 'approve')
  const rejected = card('12').reviews[0]
  review(items[1], 'return', { memo: '复用父级状态' })
  review(items[2], 'takeover')
  review(items[2], 'complete', { outcome: '已解决', memo: '优先核对刷新时序' })
  assert.equal(card('13').lesson.enabled, false)
  assert.deepEqual((await fixture.run('another-night')).rows, [])
  const { runId } = await fixture.control({ operation: 'start', cards: [{ ...items[1], revision: card('12').revision }] })
  assert.deepEqual((await fixture.run(runId)).rows, [{ id: '12', state: 'candidate' }])
  assert.equal(calls.length, 5)
  assert.equal(exports.length, 1)
  assert.equal(git('rev-parse', rejected.ref), rejected.commit)
  assert.deepEqual(card('12').reviews.map(entry => entry.kind), ['candidate', 'return', 'candidate'])
  review(items[1], 'approve')
  const rows = items.slice(0, 2).map(({ id }) => ({ id, ...card(id).reviews.at(-1) }))
  const staged = await prepareIntegration(ctx, { local: 'fixture', project: '42' }, rows, new AbortController().signal)
  await staged.publish(() => {})
  assert.equal(git('rev-list', '--count', base + '..' + staged.branch), '2')
  assert.equal(git('show', staged.branch + ':' + other), 'val demo = parentValue')
  const resolved = card('13')
  editLesson(resolved, { enabled: true, tag: '列表', text: resolved.lesson.text })
  save('13', resolved)
  items.push({ ...items[2], id: '14' })
  save('14', { history: [], revision: 1, stage: 'pending', plan: { tags: ['列表'] } })
  assert.deepEqual((await fixture.run('next-night')).rows, [{ id: '14', state: 'handoff' }])
  assert.match(calls.at(-1).text, /优先核对刷新时序/)
  assert.deepEqual(state(), original)
})

test('中断候选只找回已发布的本单引用，不覆盖新版工单或已审阅记录', async t => {
  const { cwd, base, state, original } = await isolatedRepository(t)
  const fixture = await setup({ cwd, settings: { candidate: true, limit: 1 },
    answer: () => ({ ...preparedReply, base, edits: [edit] }) })
  await fixture.run()
  const { commit, ref, batch, run, local } = fixture.card('11').reviews[0]
  const reader = repositoryReader(fixture.ctx, local, '42', '11', new AbortController().signal)
  const issue = fixture.items[0]
  const prepared = { batch, run, local, phase: 'check', candidate: true, revision: 1,
    version: versionOf(issue), proposed: { commit, base, ref }, reply: preparedReply }
  await reader.candidate(prepared)
  await assert.rejects(reader.candidate({ ...prepared, proposed: { commit, base, ref: ref.replace('/11/', '/12/') } }))
  await assert.rejects(reader.candidate({ ...prepared, proposed: { commit: base, base, ref } }))
  const card = { stage: 'pending', revision: 1, history: [], preparation: prepared }
  assert.throws(() => recoverCandidate(card, { ...issue, updated: 'v2' }, prepared))
  recoverCandidate(card, issue, prepared)
  assert.equal(card.preparation, undefined)
  assert.equal(card.reviews[0].kind, 'candidate')
  assert.equal(card.reviews[0].commit, commit)
  assert.equal(card.reviews[0].ref, ref)
  assert.throws(() => recoverCandidate(card, issue, prepared))
  assert.deepEqual(state(), original)
})

test('同批并发请求相同设计只导出一次，后续请求重新导出', async () => {
  const fixture = await setup({ settings: { design: true, concurrency: 2 },
    answer: input => input.chat ? blocked : { ...blocked, result: 'design', index: 0, needsIcons: false } })
  const original = fixture.ctx.nodes.entry()
  const execute = original.definition.execute
  original.definition.execute = async input => {
    await new Promise(resolve => setImmediate(resolve))
    return execute(input)
  }
  fixture.ctx.nodes.entry = () => original
  const result = await fixture.run()
  assert.deepEqual(result.rows.map(row => row.state), ['handoff','handoff','handoff'])
  assert.deepEqual(fixture.exports, [link, link])
  assert.equal(fixture.calls.filter(input => input.chat).length, 3)
})

test('批次接单时间到只阻止新单，已有任务可以正常交付', async t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const fixture = await setup({ settings: { batchMinutes: 1 }, answer: () => {
    now += 61000
    return preparedReply
  } })
  const result = await fixture.run()
  assert.equal(result.paused, true)
  assert.deepEqual(result.rows.map(row => row.state), ['receipt'])
  assert.match(fixture.runner.summary(prefix).last.reason, /接单时间/)
  assert.equal(fixture.card('12'), undefined)
})

test('连续回复格式异常暂停本批，新证据会中断计数', async () => {
  for (const reset of [true, false]) {
    const fixture = await setup({ answer: input => reset && input.issue.id === '12' ? blocked : {} })
    const result = await fixture.run()
    assert.equal(result.paused, !reset)
    assert.equal(result.rows.length, reset ? 3 : 2)
    if (!reset) assert.match(fixture.runner.summary(prefix).last.reason, /回复格式/)
  }
})

test('预检核对绑定和基线，不预留工单、不调用模型或导出设计', async t => {
  const { cwd, state, original, base } = await isolatedRepository(t)
  const { runner, calls, exports, card } = await setup({ cwd, settings: { design: true, candidate: true } })
  const { checks } = await runner.preflight(prefix, '42', 1, () => {}, new AbortController().signal)
  assert.equal(checks.some(entry => entry.state === 'block'), false)
  assert.ok(checks.find(entry => entry.name === 'Git')?.detail.includes(base.slice(0, 10)))
  assert.equal(runner.summary(prefix).last, undefined)
  assert.equal(card('11'), undefined)
  assert.deepEqual([calls, exports], [[], []])
  assert.deepEqual(state(), original)
})

test('预检区分工作流阻塞、设备占用和可选能力缺失，保留上次预留', async () => {
  const { ctx, runner, card } = await setup({ settings: { ...deviceSettings, design: true } })
  ctx.definitions.get = () => undefined
  ctx.nodes.entry = () => undefined
  ctx.storage.set('device/emulator-5554', { batch: 'sample' })
  ctx.storage.set(prefix + '11', { preparation: { batch: 'sample' } })
  const { checks } = await runner.preflight(prefix, '42', 1, () => {}, new AbortController().signal)
  const status = name => checks.find(entry => entry.name === name)?.state
  assert.equal(status('工作流'), 'block')
  for (const name of ['Figma', '设备验证', '未结预留']) assert.equal(status(name), 'warn')
  assert.equal(card('11').preparation.batch, 'sample')
})

test('空目录预检不会虚构绑定，旧窗口预检被拒绝', async () => {
  const { runner, items } = await setup()
  items.length = 0
  const check = () => runner.preflight(prefix, '42', 1, () => {}, new AbortController().signal)
  assert.equal((await check()).checks.find(entry => entry.name === 'Codex 与 Git')?.state, 'info')
  runner.pause(prefix)
  await assert.rejects(check(), /调度配置/)
})

test('经验只按已确认的标题短语补充无标签工单，有标签时尊重明确范围，到期即失效', () => {
  const source = { reviews: [{}] }
  const input = { tag: '布局', text: '先检查可用高度', enabled: true, days: 30 }
  assert.throws(() => editLesson(source, { ...input, phrase: '高' }))
  assert.throws(() => editLesson(source, { ...input, days: -1 }))
  editLesson(source, { ...input, phrase: '工具栏' })
  const examples = [{ id: '11', lesson: source.lesson }]
  const issue = { id: '12', title: '工具栏高度异常' }
  const before = source.lesson.expires - 1
  assert.equal(relatedLessons(issue, {}, examples, before).length, 1)
  assert.equal(relatedLessons(issue, {}, examples, before + 1).length, 0)
  assert.equal(relatedLessons(issue, { plan: { tags: ['主题'] } }, examples, before).length, 0)
  assert.equal(relatedLessons({ ...issue, id: '11' }, {}, examples, before).length, 0)
  editLesson(source, input)
  assert.equal(relatedLessons(issue, {}, [{ id: '11', lesson: source.lesson }]).length, 0)
})

test('同批排队期间停用经验，后续会话不继续引用', async () => {
  const { ctx, calls, run } = await setup({ answer: () => {
    ctx.storage.set(prefix + '19', { lesson: { enabled: false } })
    return blocked
  } })
  ctx.storage.set(prefix + '19', { lesson: { enabled: true, tag: '布局', phrase: '示例', text: '先核对布局方向', at: 1 } })
  await run()
  assert.match(calls[0].text, /先核对布局方向/)
  assert.doesNotMatch(calls[1].text, /先核对布局方向/)
})

test('等待回执只暂停本批新单，已启动会话正常收尾，下一批仍可执行', async t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const subject = await setup({ settings: { receiptMinutes: 1 }, answer: (input, signal) => {
    if (input.issue.id === '11') now += 61000
    assert.equal(signal.aborted, false)
    return blocked
  } })
  const result = await subject.run()
  assert.equal(result.paused, true)
  assert.deepEqual(result.rows, [{ id: '11', state: 'handoff' }])
  assert.match(subject.runner.summary(prefix).last.reason, /#11.*回执/)
  assert.equal(subject.card('12'), undefined)
  assert.equal((await subject.run('next')).rows.length, 2)
})

test('回执保护按单次调用计时，设计续聊不叠加上一轮等待时间', async t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const subject = await setup({ settings: { design: true, receiptMinutes: 1 }, answer: input => {
    now += 40000
    return input.chat ? blocked : { ...blocked, result: 'design', needsIcons: false, index: 0 }
  } })
  const result = await subject.run()
  assert.equal(result.paused, false)
  assert.equal(subject.calls.length, 6)
  await assert.rejects(setup({ settings: { receiptMinutes: -1 } }), /回执等待/)
})

test('会话未返回时看板能看到本批暂停，定时器不取消会话', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const started = Promise.withResolvers()
  const waiting = Promise.withResolvers()
  const subject = await setup({ settings: { receiptMinutes: 1 }, answer: (_, signal) => {
    started.resolve(signal)
    return waiting.promise
  } })
  const run = subject.run()
  const signal = await started.promise
  t.mock.timers.tick(60000)
  const current = subject.runner.summary(prefix)
  assert.equal(current.running, true)
  assert.equal(current.last.paused, true)
  assert.equal(signal.aborted, false)
  waiting.resolve(preparedReply)
  assert.equal((await run).rows.length, 1)
})

test('正文材料只计引用，过滤图片内嵌内容、附件地址与查询参数', () => {
  const materials = issueMaterials([
    '展开后闪动<img src="data:image/png;base64,DEMO">',
    '<video controls><source src="/example.mp4"></video>',
    '![截图](sample.png) [记录](steps.txt)',
    'https://example.invalid/clip.mov?mode=sample',
    '<a href="/attachments/99?mode=sample">说明</a>',
  ].join('\n'))
  assert.equal(materials.summary, '图片 2 · 视频 2 · 附件 2')
  assert.match(materials.text, /展开后闪动/)
  assert.doesNotMatch(materials.text, /DEMO|example|mode=|steps.txt|sample.png/)
  assert.match(materials.notice, /未读取/)
  assert.equal(issueMaterials('常规问题').notice, '')
})

test('接管和自动派单保留规范设计选区，材料引用不触发任何导出', async () => {
  const subject = await setup({ settings: { limit: 1, design: true } })
  const issue = subject.items[0]
  issue.description = '<a href="' + link + '&view=demo">设计</a><img src="/example.png">'
  const manual = repairBrief(issue, {}, [], true)
  await subject.run()
  for (const text of [manual, subject.calls[0].text]) {
    assert.ok(text.includes(link))
    assert.match(text, /图片 1/)
    assert.doesNotMatch(text, /view=demo|example.png/)
  }
  assert.equal(subject.calls.length, 1)
  assert.equal(subject.exports.length, 0)
})

test('托管派单按发出时的经验版本记账，等待期间编辑不覆盖原引用', async () => {
  const { ctx, card, run } = await setup({ settings: { limit: 1 }, answer: () => {
    ctx.storage.set(prefix + '19', { lesson: { enabled: false, version: 'next' } })
    return blocked
  } })
  ctx.storage.set(prefix + '19', { lesson: { enabled: true, phrase: '示例', text: '核对共享入口', version: 'initial', at: 1 } })
  await run()
  assert.deepEqual(card('11').reviews[0].lessonRefs, [{ id: '19', version: 'initial' }])
})

// 只提供本次模拟工单的宿主回执，避免测试连接任何真实服务。
function hostFixture(t, fixture, task, items = []) {
  fixture.ctx.server = { address: () => ({ host: '127.0.0.1', port: 12345 }) }
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const record = { runId: 'demo-run', worktree: true, taskKey: fixture.card('11').preparation.taskKey, project: 'fixture',
      issue: { app: 'tapd', site: '', project: '42', kind: 'bug', id: '11' }, turn: 'turn-1', chat: 'sample', ...task }
    if (url.endsWith('/tasks/issue')) {
      assert.equal(JSON.parse(options.body).id, '11')
      return Response.json([record])
    }
    assert.ok(url.endsWith('/chats/sample'))
    return Response.json({ requests: [], turns: [{ chat: 'sample', id: 'turn-1', status: record.status, items }] })
  })
}

test('后台静止错误不触发中断，新增相同失败后中断本轮，回执不明确时保留预留且不保存命令', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const started = Promise.withResolvers()
  const fixture = await setup({ settings: { limit: 1, stopRepeats: true },
    answer: (_, signal) => new Promise((resolve, reject) => {
      started.resolve(signal)
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    }) })
  const items = ['a','b','c'].map(id => ({ type: 'activity', status: 'failed', id, text: 'fixture-command', exitCode: 1, detail: 'no-result' }))
  const task = { status: 'running', waiting: true }
  hostFixture(t, fixture, task, items)
  const run = fixture.run()
  const signal = await started.promise
  async function tick() {
    t.mock.timers.tick(5000)
    await new Promise(resolve => setImmediate(resolve))
  }
  await tick()
  assert.equal(fixture.card('11').preparation.monitor, 'watching')
  task.waiting = false
  await tick()
  assert.equal(fixture.card('11').preparation.monitor, 'suspected')
  items.push({ ...items[0], id: 'd', status: 'completed' })
  await tick()
  assert.equal(fixture.card('11').preparation.monitor, 'watching')
  items.push(...items.slice(0, 3).map(row => ({ ...row, id: row.id + '-new' })))
  await tick()
  assert.equal(signal.aborted, false)
  await tick()
  assert.equal(signal.aborted, false)
  assert.equal(fixture.card('11').preparation.monitor, 'suspected')
  items.push({ ...items[0], id: 'repeat' })
  await tick()
  assert.equal(signal.reason, 'repeated')
  assert.equal((await run).rows[0].state, 'check')
  assert.match(fixture.card('11').preparation.reason, /连续三次/)
  assert.doesNotMatch(JSON.stringify(fixture.card('11')), /fixture-command|no-result/)
})

test('中断后只清理本轮干净的独立工作区，实际核对路径和登记，保留原分支和暂存内容', async t => {
  const { cwd, git, base, original, state } = await isolatedRepository(t)
  const path = await mkdtemp(join(await realpath(tmpdir()), 'flowx-agent-'))
  t.after(() => rm(path, { recursive: true, force: true }))
  git('worktree', 'add', '-q', '--detach', path, base)
  const fixture = await setup({ cwd, settings: { cleanup: true, limit: 1 }, answer: () => { throw new Error() } })
  hostFixture(t, fixture, { status: 'interrupted', workspace: { path, base, repo: git('rev-parse','--absolute-git-dir') } })
  await fixture.run()
  const prepared = fixture.card('11').preparation
  assert.equal(prepared.cleanup?.verified, true, prepared.cleanup?.message)
  assert.equal(prepared.cleanup.removed, 1)
  assert.equal(git('worktree','list','--porcelain').includes(path), false)
  assert.deepEqual(state(), original)
})

test('重启清理拒绝其他批次、运行中、合并、候选和未跟踪文件，人工处理后能复核', async t => {
  const { cwd, git, base } = await isolatedRepository(t)
  const path = await mkdtemp(join(await realpath(tmpdir()), 'flowx-agent-'))
  t.after(() => rm(path, { recursive: true, force: true }))
  git('worktree', 'add', '-q', '--detach', path, base)
  const fixture = await setup({ cwd, settings: { cleanup: true, limit: 1 }, answer: () => ({}) })
  const workspace = { path, base, repo: git('rev-parse','--absolute-git-dir') }
  const task = { status: 'running', workspace }
  hostFixture(t, fixture, task)
  await fixture.run()
  const cleanup = () => fixture.card('11').preparation.cleanup
  assert.equal(cleanup().verified, false)
  task.status = 'interrupted'
  for (const changes of [{ taskKey: 'other' }, { workspace: { ...workspace, merged: base } },
    { workspace: { ...workspace, candidate: base } }, { workspace: { ...workspace, path: cwd } }]) {
    Object.assign(task, changes)
    await fixture.runner.resumeCleanup()
    assert.equal(cleanup().verified, false)
    assert.ok(git('worktree','list').includes(path))
    delete task.taskKey
    task.workspace = workspace
  }
  const extra = join(path,'example.txt')
  await writeFile(extra, 'fixture')
  await fixture.runner.resumeCleanup()
  assert.match(cleanup().message, /残留/)
  await rm(extra)
  await fixture.runner.resumeCleanup()
  assert.equal(cleanup().verified, true)
})

test('未授权下载时无材料请求，扫码模式缺少附件接口也能明确提示缺口', async t => {
  const network = t.mock.method(globalThis, 'fetch', () => { throw new Error() })
  for (const media of [false, true]) {
    const fixture = await setup({ settings: { media, limit: 1 }, answer: () => blocked })
    fixture.ctx.apps.connection = () => ({ method: 'qr' })
    await fixture.run()
    assert.equal(fixture.calls.length, 1)
    assert.equal(fixture.calls[0].images, undefined)
    assert.equal(fixture.calls[0].text.includes('需要 API 登录'), media)
    const result = await fixture.runner.preflight(prefix, '42', 1, () => {}, new AbortController().signal)
    assert.ok(result.checks.some(row => row.state === 'warn' && row.detail.includes('扫码登录')))
  }
  assert.equal(network.mock.callCount(), 0)
})

test('视频逐帧回执覆盖所有帧，跨批保留参考图，截图和帧号结论交给源码会话', async t => {
  const seen = []
  let last
  const fixture = await setup({ settings: { media: true, videoFrames: 50, limit: 1 }, answer: input => {
    if (input.issue) return blocked
    assert.equal(input.worktree, false)
    assert.equal(input.project, undefined)
    const frames = JSON.parse(input.text.split('\n').at(-1))
    assert.ok(input.images.length <= 6)
    if (last) assert.equal(input.images[0], last)
    assert.equal(input.images.length, frames.length + Number(Boolean(last)))
    last = input.images.at(-1)
    seen.push(...frames)
    return frames.map(frame => ({ frame, observation: frame === 27 ? '短暂闪动' : frame === 1 ? '初始界面' : '同前' }))
  } })
  fixture.ctx.apps.connection = () => ({ method: 'token', accessToken: 'fixture' })
  fixture.items[0].description = '<img src="/tfl/captures/2026-01/example.png?ignored=true">'
  const image = execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','color=red:s=64x64','-frames:v','1','-f','image2pipe','-c:v','png','pipe:1'])
  const clip = execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','testsrc=size=64x64:rate=25:duration=2','-f','mp4',
    '-c:v','mpeg4','-movflags','frag_keyframe+empty_moov','pipe:1'])
  const file = { workspace_id: '42', entry_id: '11', id: '19', filename: 'demo.mp4' }
  const requests = []
  t.mock.method(globalThis, 'fetch', async (address, options) => {
    const url = new URL(address)
    requests.push(url.pathname)
    assert.equal(options.redirect, 'error')
    if (url.hostname === 'file.tapd.cn') {
      assert.equal(options.headers, undefined)
      return new Response(url.pathname.endsWith('image') ? image : clip)
    }
    assert.equal(url.hostname, 'api.tapd.cn')
    if (url.pathname === '/attachments') return Response.json({ status: 1, data: [{ Attachment: file }] })
    const type = url.pathname === '/files/get_image' ? 'image' : 'clip'
    return Response.json({ status: 1, data: { Attachment: { ...file, download_url: 'https://file.tapd.cn/attachments/tmp_download/' + type } } })
  })
  await fixture.run()
  assert.deepEqual(seen, Array.from({ length: 50 }, (_, i) => i + 1))
  const input = fixture.calls.at(-1)
  assert.equal(input.images?.length, 1)
  assert.match(input.text, /27,"短暂闪动"/)
  assert.equal(fixture.card('11').reviews[0].visualCalls, 10)
  assert.equal(fixture.card('11').reviews[0].calls, 1)
  assert.match(fixture.card('11').reviews[0].media, /50\/50/)
  assert.equal(requests.length, 5)
  assert.doesNotMatch(JSON.stringify(fixture.card('11')), /tmp_download|base64|ignored=true/)
  assert.match(fixture.card('11').reviews[0].media, /截图 1 张/)
})

test('忽略跨项目附件、伪造站点和外部下载指令，不跟随跳转', async t => {
  const fixture = await setup({ settings: { media: true, limit: 1 }, answer: () => blocked })
  fixture.ctx.apps.connection = () => ({ method: 'oauth', resourceIds: ['42'], accessToken: 'fixture' })
  fixture.items[0].description = '<img src="https://example.invalid/tfl/captures/sample.png">'
  const file = { workspace_id: '42', entry_id: '11', id: '19', filename: 'demo.mp4' }
  const requests = []
  t.mock.method(globalThis, 'fetch', async address => {
    requests.push(new URL(address).pathname)
    if (requests.length === 1) return Response.json({ status: 1, data: [
      { Attachment: file }, { Attachment: { ...file, workspace_id: '43' } }, { Attachment: { ...file, entry_id: '12' } },
    ] })
    return Response.json({ status: 1, data: { Attachment: { ...file, download_url: 'https://example.invalid/example.mp4' } } })
  })
  await fixture.run()
  assert.deepEqual(requests, ['/attachments','/attachments/down'])
  assert.equal(fixture.calls.length, 0)
  assert.match(fixture.card('11').preparation.media, /未通过下载/)
  assert.equal(fixture.card('11').preparation.interruption, 'media')
})

test('手选本地材料绑定一张工单，拒绝缺少授权或跨单共享，后续批次不沿用', async t => {
  const fixture = await setup({ settings: { media: true }, answer: () => blocked })
  fixture.ctx.apps.connection = () => ({ method: 'qr' })
  const network = t.mock.method(globalThis, 'fetch', () => { throw new Error() })
  const cards = fixture.items.map(item => ({ ...item, revision: 0 }))
  const upload = execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','color=blue:s=64x64','-frames:v','1','-f','image2pipe','-c:v','png','pipe:1']).toString('base64')
  const plan = { operation: 'start', upload, cards: [cards[1]] }
  await assert.rejects(fixture.control(plan), /一张手选/)
  await assert.rejects(fixture.control({ ...plan, cards, shareMedia: true }), /一张手选/)
  await assert.rejects(fixture.control({ ...plan, upload: 'AAAA', shareMedia: true }), /解码失败/)
  const { runId } = await fixture.control({ ...plan, shareMedia: true })
  await fixture.run(runId)
  assert.equal(fixture.calls[0].issue.id, '12')
  assert.equal(fixture.calls[0].images.length, 1)
  assert.match(fixture.calls[0].text, /手选材料/)
  await fixture.run('later')
  assert.equal(fixture.calls.length, 3)
  assert.ok(fixture.calls.slice(1).every(input => !input.images))
  assert.doesNotMatch(JSON.stringify(fixture.card('12')), /base64/)
  assert.equal(network.mock.callCount(), 0)
})

test('手选视频保留相同帧，超额阻止启动，回执错序不能进入源码修复', async () => {
  const upload = execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','color=blue:s=64x64:r=8:d=1','-f','mp4',
    '-c:v','mpeg4','-movflags','frag_keyframe+empty_moov','pipe:1']).toString('base64')
  for (const videoFrames of [0, 7, 8]) {
    const fixture = await setup({ settings: { videoFrames }, answer: input => {
      const frames = JSON.parse(input.text.split('\n').at(-1))
      if (frames[0] === 7) frames.reverse()
      return frames.map(frame => ({ frame, observation: '蓝色背景' }))
    } })
    const plan = { operation: 'start', cards: [{ ...fixture.items[0], revision: 0 }], upload, shareMedia: true }
    if (videoFrames < 8) {
      await assert.rejects(fixture.control(plan), /8 帧/)
      assert.equal(fixture.calls.length, 0)
      continue
    }
    const { runId } = await fixture.control(plan)
    await fixture.run(runId)
    assert.equal(fixture.calls.length, 2)
    const held = fixture.card('11').preparation
    assert.match(held.media, /6\/8/)
    assert.match(held.reason, /逐帧回执不完整/)
    assert.equal(held.calls, 0)
    assert.equal(held.phase, 'check')
    assert.doesNotMatch(JSON.stringify(held), /base64/)
  }
})

test('多轮工作区整体预检，后一个目录有改动时保留前一个干净目录', async t => {
  const { cwd, git, base } = await isolatedRepository(t)
  const repo = git('rev-parse','--absolute-git-dir')
  const paths = []
  for (let i = 0; i < 2; i++) {
    const path = await mkdtemp(join(await realpath(tmpdir()), 'flowx-agent-'))
    t.after(() => rm(path, { recursive: true, force: true }))
    git('worktree','add','-q','--detach',path,base)
    paths.push(path)
  }
  await writeFile(join(paths[1], 'keep.txt'), 'fixture')
  const fixture = await setup({ cwd, settings: { cleanup: true, design: true, limit: 1 },
    answer: input => input.chat ? {} : { ...blocked, result: 'design', index: 0, needsIcons: false } })
  fixture.ctx.server = { address: () => ({ host: '127.0.0.1', port: 12345 }) }
  t.mock.method(globalThis, 'fetch', async () => Response.json(paths.map((path, i) => ({
    runId: 'demo-run', worktree: true, taskKey: fixture.card('11').preparation.taskKey, project: 'fixture',
    issue: { app: 'tapd', site: '', project: '42', id: '11', kind: 'bug' }, status: 'completed',
    turn: 'turn-' + (i + 1), chat: 'sample', workspace: { path, base, repo },
  }))))
  await fixture.run()
  assert.match(fixture.card('11').preparation.cleanup.message, /残留/)
  for (const path of paths) assert.ok(git('worktree','list','--porcelain').includes(path))
})

test('自动模式只在有效保存时创建手动批次，重复保存复用，定时工作流需明确选择', async () => {
  const { ctx, control, runner, items } = await setup()
  const node = { type: 'repair.run', config: { project: '42' } }
  const records = [
    { id: 'timer', graph: { nodes: [{ type: 'trigger.schedule' }, node] } },
    { id: 'other', graph: { nodes: [{ ...node, config: { project: '43' } }] } },
    { id: 'extra', graph: { nodes: [node, node] } },
    { id: 'draft', incompleteReason: '未完成', graph: { nodes: [node] } },
  ]
  let created = 0
  ctx.workflows.start = () => assert.fail('保存不应触发执行')
  ctx.definitions = {
    list: () => records, get: id => records.find(record => record.id === id), load: record => record,
    importGraph(spec) {
      created++
      const record = { ...spec, id: 'created' }
      records.push(record)
      return record
    },
  }
  const input = { operation: 'save', owner: items[0].assignee, local: 'fixture', status: '新',
    limit: 3, concurrency: 1, workflow: '' }
  assert.deepEqual((await control({ operation: 'workflows' })).items, [{ id: 'timer', title: 'timer', scheduled: true }])
  await assert.rejects(control({ ...input, checked: false }))
  await assert.rejects(control({ ...input, status: '' }))
  await assert.rejects(control({ ...input, revision: 0 }))
  assert.equal(created, 0)
  await control(input)
  const { nodes, edges } = records.at(-1).graph
  assert.deepEqual(nodes.map(item => item.type), ['trigger.manual', 'repair.run'])
  assert.deepEqual(nodes[1].config, node.config)
  assert.equal(edges[0].from, nodes[0].id)
  assert.equal(edges[0].to, nodes[1].id)
  await control({ ...input, revision: 2 })
  assert.equal(created, 1)
  assert.equal(runner.config(prefix).workflow, 'created')
  await control({ ...input, workflow: 'timer', revision: 3 })
  assert.equal(runner.config(prefix).workflow, 'timer')
})

test('标题留空时手选和自动接单仍核对处理人和状态', async () => {
  const { runner, items, run, calls } = await setup({ settings: { titleContains: '   ' } })
  items[0].title = '示例缺陷'
  items[1].assignee = '其他成员'
  items[2].status = '已完成'
  const config = runner.config(prefix)
  assert.equal(config.titleContains, '')
  assert.deepEqual(items.map(item => manualEligible({ ...item, stage: 'pending' }, config)), [true, false, false])
  await run()
  assert.deepEqual(calls.map(call => call.issue?.id), [items[0].id])
})

test('连续接单等待上一批结束，立即启动不可重复，正常转人工后继续', async () => {
  const fixture = await setup({ settings: { continuous: true, limit: 1 }, answer: () => blocked })
  const { runId } = await fixture.control({ operation: 'intake' })
  await assert.rejects(fixture.control({ operation: 'intake' }))
  const result = await fixture.run(runId)
  assert.deepEqual(result.rows.map(row => row.state), ['handoff', 'handoff', 'handoff'])
  assert.ok(fixture.calls.every(call => call.text.includes('本轮采用候选模式')))
  await assert.rejects(fixture.run(runId))
  assert.deepEqual((await fixture.run('another')).rows, [])
})

test('连续接单出现不明回执后不再派单，手选不扩展范围', async () => {
  const fixture = await setup({ settings: { continuous: true, limit: 1 }, answer: () => ({}) })
  const manual = await fixture.control({ operation: 'start', cards: [{ ...fixture.items[1], revision: 0 }] })
  assert.equal((await fixture.run(manual.runId)).rows.length, 1)
  assert.equal(fixture.runner.config(prefix).enabled, true)
  assert.equal((await fixture.run()).rows.length, 1)
  assert.equal(fixture.runner.config(prefix).enabled, false)
  await assert.rejects(fixture.run('later'))
})

test('看板专用定时画布复用、改时、暂停，拒绝无效时段', async () => {
  const { ctx, items, control, runner } = await setup()
  const records = new Map()
  let enabled = false
  ctx.get = key => key === 'schedule' && { nextRuns: () => new Map() }
  ctx.definitions = {
    get: id => records.get(id), load: record => record,
    saveGraph(spec, options) {
      assert.equal(options.disableTriggers, true)
      const record = { ...spec, graph: spec, revision: spec.nodes[1].config.cron }
      records.set(spec.id, record)
      return record
    },
    setTriggersEnabled(id, value) { assert.ok(records.has(id)); enabled = value },
    triggersEnabled: () => enabled,
  }
  const schedule = { timezone: 'Asia/Shanghai', start: 9, end: 18, minute: 5, interval: 0 }
  const input = { operation: 'save', enabled: true, owner: items[0].assignee, status: items[0].status,
    local: 'fixture', limit: 2, concurrency: 1, schedule }
  await assert.rejects(control({ ...input, schedule: { ...schedule, end: 9 } }))
  assert.equal(records.size, 0)
  await control(input)
  const id = runner.config(prefix).workflow
  assert.equal(records.get(id).revision, '5 9 * * *')
  assert.equal(runner.summary(prefix).scheduled, true)
  await control({ ...input, revision: 2, schedule: { ...schedule, interval: 15 } })
  assert.equal(records.size, 1)
  assert.equal(records.get(id).revision, '*/15 9-17 * * *')
  await control({ operation: 'pause', revision: 3 })
  assert.equal(enabled, false)
})
