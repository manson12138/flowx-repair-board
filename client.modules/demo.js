import { activeLesson, lessonFeedback, lessonRefs, lessonScope, relatedLessons } from './lessons.js'
import { issueMaterials } from './materials.js'

// 每次进入都重新生成样例。模块只接受演示动作，不接收宿主、网络、文件或持久化接口。
const samples = [
  ['引用消息的辅助文字颜色过深', '主题', 'QuoteText.kt', 'color = theme.body', 'color = theme.secondary',
    '引用摘要误用了正文颜色，改用已有的辅助文字主题资源。', '核对浅色、深色资源与两种引用入口。仅核对源码，未运行设备。', { source: 149, candidate: 3 }],
  ['附件按钮与标题之间留白不足', '布局', 'AttachmentBar.kt', 'gap = spacing.small', 'gap = spacing.medium',
    '按设计选区将图文间距调整到中档，保留按钮内部自适应布局。', '模拟 Figma 选区 8:10，核对图标、文字及点击范围。未运行设备。', { source: 78, design: 24, resume: 104, candidate: 4 }],
  ['展开历史消息时动画偶发闪动', '列表', 'HistoryList.kt', 'refreshAll()', 'refreshChangedRows()',
    '整表刷新会打断展开动画，改为更新变动行。', '在相同滚动位置重复展开。模拟日志显示刷新与动画重叠，复测前已移除诊断。', { source: 210, deviceWait: 65, device: 1060, candidate: 5 }],
  ['键盘收起后偶尔遮挡输入栏', '布局', 'Composer.kt', 'applyInset(oldHeight)', 'applyInset(latestHeight)',
    '切换输入法后没有稳定复现，保留高度回调的排查线索。', '尝试 6 次均未复现，已清理临时日志，无候选提交。建议确认输入法及操作顺序。', { source: 95, device: 501 }],
  ['返回会话后列表位置偏移', '列表', 'HistoryList.kt', 'restoreBeforeLayout()', 'restoreAfterLayout()',
    '恢复时列表还没有完成布局，调整恢复时机。', '模拟器按同一入口返回，已清理诊断并复测。', { source: 123, device: 341, candidate: 2 }],
  ['夜间模式下引用图标未刷新', '主题', 'QuoteIcon.kt', 'bindIcon()', 'bindIcon(theme)',
    '图标绑定未传入最新主题。', '仅核对主题变更调用链，未启动设备。', { source: 182, candidate: 4 }],
  ['切换会话时草稿光标跳动', '列表', 'DraftField.kt', 'restoreCursor()', 'restoreAfterBind()',
    '绑定文本后恢复选区，避免覆盖已有位置。', '模拟器复测通过，诊断日志已移除。', { source: 146, device: 389, candidate: 3 }],
  ['旋转屏幕后工具栏高度异常', '布局', 'Toolbar.kt', 'useCachedSize()', 'measureForWidth()',
    '可用宽度变化后重新测量。', '模拟器旋转复测通过，诊断日志已移除。', { source: 127, deviceWait: 180, device: 310, candidate: 4 }],
]

function ensure(condition) {
  if (!condition) throw new Error('演示状态已变化或条件未满足，请核对后重试')
}

export function demoSession() {
  const now = Date.now()
  const items = samples.map(([title, tag, path, before, after, memo, evidence, costs], index) => ({
    id: String(101 + index), title, path, before, after, memo, evidence, costs, stage: 'pending',
    status: '待处理', updated: '示例', assignee: '演示组', plan: { tags: [tag], steps: [] }, revision: 0, reviews: [], history: [],
  }))
  items[1].description = '按钮文字距离图标太近。![截图](spacing.png)'
  items[2].description = '展开后出现短暂闪动。<video src="motion.mp4"></video>'
  items[3].description = '切换输入法后收起键盘。[录屏](keyboard.mov) [复现记录](steps.txt)'
  // 无标签样例用来体验标题短语匹配。
  items[7].plan.tags = []
  const automation = { local: 'sample', workflow: 'sample', concurrency: 2, enabled: false,
    assignee: '演示组', status: '待处理', titleContains: '' }
  const board = { items, settings: {}, syncedAt: now, automation }
  const cards = new Map(items.map(item => [item.id, item]))
  function refreshFeedback() {
    const feedback = lessonFeedback(cards)
    for (const item of items) item.lessonFeedback = feedback.get(item.id)
  }
  function record(item, entry) {
    const review = { at: Date.now(), updated: item.updated, ...entry }
    item.reviews.push(review)
    item.lastReview = item.review = review
    item.reviewCount = item.reviews.length
    item.revision++
    if (review.kind === 'candidate') item.candidate = review
    if (review.kind === 'approve') item.approval = review
    if (review.kind === 'complete') item.result = review
  }
  // 用固定分段耗时重放批次，重试始终保留上一轮反馈和提交。
  function finish(item, retry = false) {
    const { id, memo, evidence, costs } = item
    const handoff = id === '104'
    const batch = retry ? '重修-' + id + '-' + item.revision : '演示夜班'
    const entry = { kind: handoff ? 'handoff' : 'candidate', batch, evidence,
      memo: retry ? '模拟重修，已收到反馈「' + (item.review?.memo || item.rejection) + '」。' + memo : memo,
      lessonRefs: retry ? lessonRefs(relatedLessons(item, item, items)) : [],
      at: retry ? Date.now() : now - 3600000, calls: costs.device || costs.design ? 2 : 1,
      elapsedSeconds: Object.values(costs).reduce((a,b) => a+b, 0),
      timings: Object.fromEntries(Object.entries(costs).map(([key, value]) => [key, value * 1000])) }
    if (id === '102') entry.media = '模拟截图 1 张 · 观察图标与文字间距'
    if (id === '103') entry.media = '模拟视频 6 秒 · 已核对逐帧回执 180/180 · 第 73 帧出现闪动，需结合复测'
    if (id === '104') entry.cleanup = { verified: true, message: '模拟核验完成 · 独立工作区已移除' }
    if (!handoff) Object.assign(entry, { local: automation.local, base: 'abcdef01', ref: 'demo/' + batch + '/' + id,
      commit: 'ab' + id + String(item.revision).padStart(5, '0'),
      verification: costs.device ? { attempts: 5, reproduced: 2, retests: 6 } : undefined })
    delete item.preparation
    record(item, entry)
    item.report = item.review
    refreshFeedback()
    const reports = item.reviews.filter(event => event.batch)
    if (reports.length > 1) item.priorAttempts = { count: reports.length, seconds: reports.reduce((n,event) => n + event.elapsedSeconds, 0) }
  }
  for (const item of items.slice(0, 5)) finish(item)
  function approve(item, slow, feedback = '') {
    const { ref, base, commit, local, memo, evidence } = item.candidate
    record(item, { kind: 'approve', ref, base, commit, local, summary: memo, memo: feedback, evidence, slow })
  }
  approve(items[4], false)
  for (const [index, phase] of ['check', 'device', 'deviceWait'].entries()) {
    const item = items[index + 5]
    item.preparation = { phase, run: 'sample', local: automation.local, batch: '演示夜班', at: now - 120000, executing: index > 0,
      waitingFor: '模拟设备 A', candidate: true, ...(index === 0 && { reason: '候选发布后中断，等待核对引用。',
        proposed: { ref: 'demo/演示夜班/106', commit: 'ab10600000' } }) }
  }
  function find(ref) {
    const item = items.find(row => row.id === ref?.id)
    ensure(item && item.revision === ref.revision)
    return item
  }
  function diff(item) {
    return item.candidate ? item.path + '\n@@ -1 +1 @@\n-' + item.before + '\n+' + item.after : ''
  }
  // 回执保护只停接新单，已排队的设备任务仍可逐个推进。
  function advanceDevice() {
    const waiting = items.find(item => item.preparation?.phase === 'deviceWait')
    if (waiting) { waiting.preparation.phase = 'device'; waiting.revision++ }
    if (automation.last && !items.some(item => item.preparation?.executing)) {
      automation.running = false
      automation.last.ended = Date.now()
    }
  }
  function request(action, data) {
    if (action === 'waitReceipt') {
      const current = items.find(item => item.preparation?.phase === 'device')
      ensure(current && !automation.last?.paused)
      automation.running = true
      automation.last = { at: now, paused: true, rows: [], reason: '#' + current.id + ' 模拟等待回执超限，本批停止接新单。已领取的任务继续。' }
      return
    }
    if (action === 'preflight') {
      const busy = items.find(item => item.preparation?.phase === 'device')
      const pending = items.filter(item => item.preparation?.phase === 'check')
      return { checks: [
        { name: '演示项目', state: 'pass', detail: '模拟 TAPD、Codex、Git 与 Figma 均可用。不会连接真实服务' },
        { name: '中断恢复', state: pending.length ? 'warn' : 'pass', detail: pending.length ?
          pending.map(item => '#' + item.id).join('、') + ' 待找回候选，其余工单可继续' : '已核对中断记录' },
        { name: '设备验证', state: busy ? 'warn' : 'info', detail: busy ?
          '#' + busy.id + ' 占用模拟设备，可点击「推进设备队列」' : '当前模拟设备空闲' },
        { name: '自动接单', state: 'info', detail: automation.last?.reason || '演示仅手动推进，退出后不保留数据' },
      ] }
    }
    if (action === 'advance') {
      const current = items.find(item => item.preparation?.phase === 'device')
      ensure(current)
      finish(current)
      advanceDevice()
      return
    }
    if (['integrate','previewIntegration'].includes(action)) {
      const selected = data.cards.map(find)
      ensure(selected.length && new Set(selected).size === selected.length && selected.every((item, index) =>
        item.review?.kind === 'approve' && item.integration?.commit !== item.review.commit && item.review.commit === data.cards[index].commit))
      const paths = [...new Set(selected.map(item => item.path))]
      const groups = paths.map(path => ({ path, ids: selected.filter(item => item.path === path).map(item => item.id) }))
      const conflicts = groups.filter(group => group.ids.length > 1)
      if (action === 'previewIntegration') return { independent: groups.filter(group => group.ids.length === 1).flatMap(group => group.ids), conflicts }
      ensure(data.checked && !conflicts.length)
      for (const item of selected) {
        item.integration = { branch: 'repair-board/demo/' + selected[0].review.commit, commit: item.review.commit, branchCommit: 'cd' + item.review.commit }
        item.revision++
      }
      return
    }
    const item = find(data.card)
    const prior = item.review
    const memo = data.memo?.trim()
    switch (action) {
      case 'detail': return { card: item, issue: item, version: item.updated }
      case 'candidateDiff': return { diff: diff(item) }
      case 'brief': {
        const { text, notice } = issueMaterials(item.description)
        return { text: ['先只读分析，等我明确授权后再修改。', item.title, text, notice, item.rejection,
          item.report?.memo, prior?.memo !== item.report?.memo && prior?.memo, item.report?.evidence,
          ...relatedLessons(item, item, items).map(row => '演示经验 #' + row.id + ' · ' + row.lesson.text)].filter(Boolean).join('\n') }
      }
      case 'comparison': return { candidate: diff(item), result: item.result?.outcome === '已解决'
        ? item.path + '\n@@ -1 +1 @@\n-' + item.before + '\n+' + item.after + '\n' : '' }
      case 'compareLesson':
        ensure(data.checked && data.result.trim())
        return { finding: '模拟复盘仅引用本次填写的处理说明。', uncertainty: '请核对适用范围，样例不会执行模型分析。',
          lesson: data.explanation.trim().slice(0,400) }
      case 'lesson':
        ensure(item.reviewCount)
        if (data.remove) delete item.lesson
        else {
          const at = Date.now()
          const scope = lessonScope(data, at)
          ensure(data.text.trim() && (data.tag.trim() || data.compared) && scope)
          item.lesson = { at, version: item.revision + 1, ...scope, tag: data.tag.trim(), text: data.text.trim(), enabled: !data.compared && data.enabled, compared: data.compared, draft: data.compared }
        }
        item.revision++
        refreshFeedback()
        return
      case 'retry':
        ensure(['return','handoff'].includes(prior?.kind) || (!prior && item.stage === 'attention' && item.rejectedVersion))
        return finish(item, true)
      case 'recoverCandidate': {
        const handling = data.handling?.trim() || ''
        ensure(item.preparation?.proposed && handling.length <= 400 && (!data.reuse || handling))
        item.handling = { result: '已找回候选', memo: handling, reuse: data.reuse === true }
        return finish(item)
      }
      case 'disableHandling':
        ensure(item.handling?.reuse)
        item.handling.reuse = false
        item.revision++
        return
      case 'stop':
        ensure(item.preparation?.executing)
        delete item.preparation
        record(item, { kind: 'handoff', memo: '演示任务已停止，需人工核实。' })
        advanceDevice()
        return
      case 'reject': {
        ensure(['verification','verified'].includes(item.stage) && memo && memo.length <= 2000)
        item.history.push({ action: 'reject', testFailed: true, memo, lessonRefs: item.deliveryRefs })
        item.rejection = memo
        item.testFailed = true
        item.rejectedVersion = item.updated
        item.stage = 'attention'
        delete item.review
        if (item.lesson) Object.assign(item.lesson, { enabled: false, testFailed: true })
        item.revision++
        refreshFeedback()
        return
      }
      case 'deliver':
        ensure(item.stage !== 'verified')
        ensure((item.integration && item.integration.commit === prior?.commit && prior?.kind === 'approve') || (prior?.kind === 'complete' && prior.outcome === '已解决'))
        item.commit = prior.kind === 'approve' ? item.integration.branchCommit : prior.commit
        item.deliveryRefs = prior.kind === 'approve' ? item.candidate.lessonRefs : []
        item.stage = item.stage === 'verification' ? 'verified' : 'verification'
        item.revision++
        return
      case 'decision': {
        const kind = data.kind
        ensure(!item.preparation && (data.checked || ['complete','revoke'].includes(kind)))
        if (kind === 'approve') {
          ensure(['candidate','revoke'].includes(prior?.kind) && prior.commit === data.commit)
          return approve(item, data.slow, memo)
        }
        if (kind === 'revoke') {
          ensure(prior?.kind === 'approve')
          return record(item, { ...item.candidate, kind, at: Date.now(), batch: undefined })
        }
        if (kind === 'return' && !memo) throw new Error('请填写退回原因')
        if (kind === 'complete') {
          ensure(prior?.kind === 'takeover' && (memo || data.commit))
          if (memo && memo.length <= 400 && !item.lesson && data.outcome === '已解决') {
            item.lesson = { tag: item.plan.tags[0], text: memo, draft: true, enabled: false }
          }
        } else {
          ensure(['return','takeover'].includes(kind))
          if (item.lesson) item.lesson.enabled = false
          item.stage = 'pending'
        }
        record(item, { kind, memo, commit: kind === 'complete' ? data.commit : prior?.commit, outcome: kind === 'complete' ? data.outcome : undefined })
        return
      }
      default: throw new Error('演示模式未开放此操作')
    }
  }
  // 直接从当前工单推导体验进度，撤销、停止或重置后不保留虚假的完成标记。
  function route() {
    const [simple, design,, manual, approved, lost, first, second] = items
    const waiting = [first, second].find(item => item.preparation?.phase === 'device')
    return [
      [0, simple, '审阅候选', simple.review?.kind === 'approve', '查看 #101 的差异，再点「同意代码」。'],
      [0, design, '退回重修', design.priorAttempts?.count > 1, '退回 #102，填写意见并点「重新交给 AI」。'],
      [2, lost, '恢复候选', Boolean(lost.candidate), '先做运行前检查，再找回 #106 的候选。'],
      [2, waiting || second, '推进复测', Boolean(first.candidate && second.candidate), '可先在 #107 详情模拟回执超时。推进设备队列两次，再检查占用变化。'],
      [3, manual, '人工接管', Boolean(manual.result), '接管 #104，预览项目会话，再登记已解决和处理说明。'],
      [4, approved, '模拟交付', approved.stage === 'verified', '单选 #105 模拟集成，再送验并验收。也可先认可 #103 体验同文件冲突。'],
      [5, manual, '确认经验', activeLesson(manual.lesson), '完成 #104 后确认布局经验。可填标题短语「工具栏」，再看无标签 #108 的会话材料。'],
      [0, design, '测试打回', Boolean(design.testFailed), '启用 #104 布局经验后重修 #102，同意并集成、送验。在工单详情模拟测试打回，回到 #104 查看关联反馈。'],
    ].map(([page, item, label, done, tip]) => ({ page, id: item.id, label, done, tip }))
  }
  return { board, request, route }
}
