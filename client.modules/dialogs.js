import { dispatch } from './dispatch.js'
import { inspector } from './inspector.js'
import { element, row, button, checkbox, field, reference, ticket, when, stages, actions, choice, ownersOf, tapdLink } from './ui.js'

const hints = {
  take: '修复思路（可选）', defer: '暂缓原因（可选）',
  archive: '归档说明（可选）', restore: '恢复说明（可选）', resend: '最新修复说明、变更核对和验证步骤',
  send: '修复说明和验证步骤', verify: '验证环境、结果与证据链接',
  undo: '撤销说明（可选）', reject: '退回原因、复现步骤和证据链接',
}

function input(value, limit) {
  const node = element('input')
  node.value = value
  node.maxLength = limit
  return node
}

function section(title, ...content) {
  const article = element('article')
  article.append(element('strong', '', title), ...content)
  return article
}

// 只有文字节点接收外部内容，缺陷描述和本地验收记录始终以纯文本展示。
function history(form, card) {
  form.append(element('h3', '', '移卡记录 · ' + card.history.length))
  for (const event of [...card.history].reverse()) {
    const line = section(actions[event.action],
      element('small', '', when(event.at) + ' · ' + stages[event.from][0] + ' → ' + stages[event.stage][0]))
    if (event.remote) line.append(element('small', '', 'TAPD · ' + event.remote))
    if (event.release) line.append(element('span', '', (event.action === 'external' ? '原申请版本 · ' : '本地版本 · ') + event.release + ' → ' + event.destination.to))
    if (event.plan) {
      const plan = event.plan
      line.append(element('span', '', [plan.pinned ? '置顶' : '', ...plan.tags, plan.memo].filter(Boolean).join(' · ')))
      for (const step of plan.steps) line.append(element('small', '', (step.done ? '✓ ' : '○ ') + step.text))
    }
    if (event.checklist?.length) line.append(element('small', '', '已核对 · ' + event.checklist.join('、')))
    if (event.commit) line.append(element('code', '', event.commit))
    if (event.batch) line.append(element('small', '', '批次 · ' + event.batch.slice(0, 8)))
    if (event.memo) line.append(element('span', '', event.memo))
    form.append(line)
  }
}

export function dialogs(dialog, request, reload, clearSelection, project, agent, signal) {
  let locked = false
  let unmount
  function cleanup() {
    unmount?.()
    unmount = undefined
    dialog.classList.remove('rb-inspector')
  }
  dialog.onclose = () => { if (!dialog.open) cleanup() }
  dialog.oncancel = event => { if (locked) event.preventDefault() }

  // 模态框执行写操作时冻结按钮，失败时保留填写内容，便于核对。
  function panel(title) {
    cleanup()
    const form = element('form')
    form.onsubmit = event => event.preventDefault()
    const alert = element('div', 'rb-error')
    alert.setAttribute('role', 'alert')
    const close = button('关闭', () => dialog.close())
    const heading = row(element('h2', 'rb-grow', title), close)
    const body = element('div', 'rb-form')
    const footer = element('footer')
    form.append(heading, body, alert, footer)
    dialog.replaceChildren(form)
    if (!dialog.open) dialog.showModal()
    else dialog.scrollTop = 0

    async function run(work) {
      if (locked || !dialog.open) return
      locked = true
      alert.textContent = ''
      const controls = [...form.elements].filter(item => !item.disabled)
      for (const node of controls) node.disabled = true
      try {
        await work()
      } catch (error) {
        alert.textContent = error.message
        alert.scrollIntoView({ block: 'nearest' })
      } finally {
        locked = false
        for (const node of controls) node.disabled = false
      }
    }
    function action(label, work, style = 'fx-btn-primary') {
      const control = button(label, () => run(work), style)
      footer.append(control)
      return control
    }
    async function saved(path, data, message) {
      await request(path, data)
      dialog.close()
      await reload(message)
    }
    return { body, footer, action, saved, run, close }
  }

  function settings(config, items) {
    const { body, action, saved } = panel('项目设置')
    const repo = input(config.repository, 120)
    const names = new Set(items.flatMap(ownersOf))
    if (config.assignee && config.assignee !== '@unassigned') names.add(config.assignee)
    const owner = choice('默认处理人', [['', '全部处理人'], ['@unassigned', '未指派'],
      ...[...names].sort().map(name => [name, name])], config.assignee || '')
    const sample = input('', 32)
    sample.placeholder = '输入一张处于提测前状态的缺陷编号'
    const target = choice('可达提测目标', [['', '保留当前设置']], '')
    const message = element('small', '', '仅支持直达提测目标，其他流转请在 TAPD 完成。')
    const read = button('读取可达状态', async () => {
      read.disabled = true
      target.options.length = 1
      message.textContent = '获取工作流中…'
      const id = sample.value.trim()
      try {
        const data = await request('targets', { issue: id })
        if (id !== sample.value.trim()) return
        for (const item of data.choices) {
          const option = new Option(item.to + ' · ' + item.id, item.id)
          option.dataset.name = item.to
          target.add(option)
        }
        message.textContent = '当前状态 · ' + data.status + (data.choices.length ? '，请选择提测目标' :
          '，没有可直接到达的提测目标，请先在 TAPD 核对中间步骤或权限')
      } catch (error) {
        message.textContent = error.message
      } finally {
        read.disabled = false
      }
    })
    sample.oninput = () => { target.options.length = 1 }
    body.append(field('代码项目（仅用于标记）', repo), field('默认处理人', owner),
      element('strong', '', '提测目标 · ' + config.target + (config.targetId ? ' · ' + config.targetId : '（默认）')),
      field('参考缺陷', sample), read, field('项目提测目标', target), message)
    action('保存设置', () => saved('settings', { repository: repo.value, assignee: owner.value,
      issue: sample.value.trim(), destination: target.value, label: target.selectedOptions[0]?.dataset.name || '' }, '项目设置已保存'))
  }

  function reconcile(view, issue, card, ref, version) {
    const { destination, release, at } = card.pending
    const reached = issue.statusKey === destination.id
    const outcome = choice('核实结论', reached ?
      [['', '选择核实结论'], ['mine', '已核实是本次版本'], ['external', '属于其他人或其他版本']] :
      [['reset', '已核实上次未生效，退回重新送验']], reached ? '' : 'reset')
    const memo = element('textarea')
    memo.maxLength = 2000
    const check = checkbox('已在 TAPD 核对操作人、流转时间和实际测试版本')
    const repeat = input('', 120)
    const repeatField = field('再次输入原提测版本', repeat)
    repeatField.hidden = true
    outcome.onchange = () => { repeatField.hidden = outcome.value !== 'mine' }
    view.body.append(element('strong', 'rb-message', '待核实 · ' + when(at) + ' · ' + release + ' → ' + destination.to),
      element('span', '', reached ? '已到达目标，仍需核对版本归属。' : '远端未处于目标状态，请先核对 TAPD 历史。'),
      field('核实结论', outcome), repeatField, field('核对依据（必填）', memo), check)
    view.action('保存核实结果', () => view.saved('reconcile', {
      card: ref, version, outcome: outcome.value, checked: check.firstChild.checked,
      release: repeat.value.trim(), memo: memo.value,
    }, '已核对提测结果'))
  }

  function detail(item, initial) {
    const { body, run } = panel('缺陷详情')
    body.append(element('small', '', '正在读取 TAPD…'))
    return run(async () => {
      const { issue, card, version, changes, terminal, archived, handoff } = await request('detail', { card: reference(item) })
      const ref = { id: issue.id, revision: card.revision }
      const view = panel(ticket(issue))
      if (item.revision !== undefined && item.revision !== card.revision) {
        view.body.append(element('strong', 'rb-message', '卡片刚在其他窗口更新，下面展示的是最新记录。'))
        initial = 'history'
      }
      dialog.classList.add('rb-inspector')
      const sheet = inspector(view, { issue, card, version, archived }, initial, agent.mount, project(), history)
      const info = sheet.info
      if (item.agent?.open) info.append(element('strong', 'rb-message', 'Agent 仍在执行，请先核对会话进度。移卡只会更新本地阶段。'))
      info.append(tapdLink(project(), issue.id))
      info.append(row(element('span', 'rb-badge', stages[card.stage][0]), element('span', '', 'TAPD · ' + issue.status)),
        element('small', '', '处理人 · ' + (issue.assignee || '未指派') + '　更新于 ' + (issue.updated || '未知')))
      if (issue.transitions?.length) info.append(element('small', '', '当前可达状态 · ' + issue.transitions.map(item => item.to).join('、')))
      if (issue.description) info.append(element('div', 'rb-note', issue.description))
      if (card.commit) info.append(element('code', '', '关联提交 · ' + card.commit))
      if (card.pending) {
        reconcile(view, issue, card, ref, version)
      } else if (handoff) {
        const release = input('', 120)
        const memo = element('textarea')
        memo.maxLength = 2000
        const check = checkbox('已在 TAPD 核实人工提测记录及实际版本')
        info.append(element('strong', 'rb-message', '远端已到提测目标。登记只更新本机，不再次流转。'),
          field('人工提测版本', release), field('流转记录与核对依据', memo), check)
        view.action('登记人工提测', () => view.saved('manual', { card: ref, version, release: release.value,
          memo: memo.value, checked: check.firstChild.checked }, '已记录人工提测'))
      } else if (terminal) {
        info.append(element('strong', 'rb-message', '远端已结束。在 TAPD 重新打开后同步即可恢复到活跃看板。'))
      } else {
        if (changes.length) info.append(section('需要重新送验', ...changes.map(text => element('span', 'rb-message', text))))
        const options = archived ? ['restore'] : {
          pending: ['take', 'send'], attention: ['take', 'send'], repair: ['send', 'defer'], verification: changes.length ? ['resend', 'reject'] : ['verify', 'reject', 'resend'],
          verified: changes.length ? ['resend', 'reject'] : ['undo', 'reject', 'resend'], submitted: ['reject'],
        }[card.stage]
        if (!archived) options.push('archive')
        const move = choiceForMove(options, initial)
        if (initial && !['agent', 'plan', 'history'].includes(initial) && !options.includes(initial)) {
          info.append(element('strong', 'rb-message', '原操作已不适用，请重新选择当前可用的操作。'))
        }
        const commit = input(card.commit || '', 160)
        const memo = element('textarea')
        memo.maxLength = 2000
        const label = element('span')
        const notes = element('label')
        notes.append(label, memo)
        const commitField = field('关联提交或合并请求（可选）', commit)
        info.append(field('本地操作', move), commitField, notes, element('small', '', '此操作仅记录在本地看板。'))
        const save = view.action('保存', () => view.saved('move', {
          card: ref, version, move: move.value, memo: memo.value, commit: commit.value,
        }, '已保存 · ' + actions[move.value]))
        function selectMove() {
          label.textContent = hints[move.value]
          commitField.hidden = !['send', 'resend'].includes(move.value)
          const blocked = ['send', 'resend'].includes(move.value) && card.plan?.steps.some(step => !step.done)
          save.disabled = !!blocked
          save.textContent = blocked ? '请先完成检查清单' : actions[move.value]
        }
        move.onchange = selectMove
        selectMove()
      }
      unmount = sheet.activate()
    })
  }

  async function preview(items, shown) {
    const { body, run } = panel('提测预览')
    body.append(element('small', '', '正在逐张读取最新状态和处理人…'))
    await run(async () => {
      const { token, rows, target: destinationName } = await request('preview', { cards: items.map(reference) })
      const ready = rows.filter(item => item.destination).length
      const view = panel('提测至「' + destinationName + '」')
      const info = view.body
      info.append(element('strong', '', '可提测 ' + ready + ' 张 · 跳过 ' + (rows.length - ready) + ' 张'))
      for (const item of rows) {
        const state = item.problem || (item.status + ' → ' + item.destination.to + ' · ' + item.destination.id)
        info.append(section(ticket(item) + (shown.has(item.id) ? '' : ' · 筛选中隐藏'),
          tapdLink(project(), item.id), element('small', '', [item.assignee, item.commit].filter(Boolean).join(' · ')),
          element('span', item.problem ? 'rb-message' : 'rb-ok', state)))
      }
      if (!ready) return
      info.append(element('strong', 'rb-message', '本次只流转 TAPD 状态。版本号仅存本机，项目有必填字段时请在 TAPD 补齐。'))
      const release = input('', 120)
      const confirm = checkbox('已确认以上可提测工单的修复均已进入本次版本，同意更新 TAPD 状态')
      info.append(field('本次提测版本（仅本地记录）', release), confirm, element('small', '', '清单 5 分钟内有效。请保持页面打开直到结果返回。'))
      const submit = view.action('确认提测 ' + ready + ' 张', async () => {
        submit.textContent = '正在逐张提测和回读…'
        const progress = element('progress')
        info.append(progress)
        // 每轮回读结束再发下一次，避免慢连接堆积进度请求。
        let stopped = false
        let timer
        async function poll() {
          try {
            const batch = await request('batch', { token })
            const done = batch.rows.filter(item => !['waiting', 'running'].includes(item.state)).length
            progress.max = batch.rows.length
            progress.value = done
            submit.textContent = '已处理 ' + done + ' / ' + batch.rows.length + ' 张'
          } catch {
            submit.textContent = '等待主机回执…'
          }
          if (!stopped) timer = setTimeout(poll, 1200)
        }
        timer = setTimeout(poll, 600)
        try {
          const report = await request('submit', { token, release: release.value, confirmed: confirm.firstChild.checked })
          showBatch(report)
          clearSelection()
        } catch (error) {
          const failed = panel('请核对本次提测')
          failed.body.append(element('div', 'rb-error', error.message),
            element('span', '', '请核对提测记录和待核实工单。再次操作需要重新预览。'))
          failed.action('查看提测记录', batches)
        } finally {
          stopped = true
          clearTimeout(timer)
          await reload('已刷新提测记录')
        }
      })
      function validate() {
        submit.disabled = !confirm.firstChild.checked || !release.value.trim()
      }
      confirm.onchange = validate
      release.oninput = validate
      validate()
    })
  }

  function showBatch(batch) {
    const report = panel('提测记录 · ' + batch.release)
    const names = { waiting: '等待中', running: '处理中', submitted: '已提测', failed: '被拒绝',
      unknown: '待核实', skipped: '已跳过', interrupted: '未执行', external: '其他批次', reset: '未生效' }
    report.body.append(element('small', '', '批次 ' + batch.id.slice(0, 8) + ' · ' + when(batch.started) + ' · ' + batch.target + ' · 本机记录'),
      element('strong', '', Object.entries(names).map(([state, label]) => {
        const count = batch.rows.filter(item => item.state === state).length
        return count ? label + ' ' + count : ''
      }).filter(Boolean).join(' · ')))
    for (const item of batch.rows) {
      const line = section(ticket(item), element('strong', '', names[item.state]),
        element('span', item.problem ? 'rb-message' : 'rb-ok', item.problem || item.status || ''))
      line.append(tapdLink(project(), item.id))
      if (item.state === 'unknown') line.append(button('核实结果', () => detail(item)))
      else if (['failed', 'skipped', 'interrupted'].includes(item.state)) line.append(button('查看工单', () => detail(item)))
      report.body.append(line)
    }
    // 只重新预览明确未写入且仍符合条件的卡片，已成功和待核实卡片不参加。
    const retry = batch.rows.filter(row => ['failed', 'skipped', 'interrupted'].includes(row.state))
    if (batch.ended && retry.length) report.action('重新预览失败和跳过项', async () => {
      const board = await request('board')
      const ids = new Set(retry.map(item => item.id))
      const cards = board.items.filter(item => ids.has(item.id) && item.stage === 'verified' &&
        !item.archived && !item.pending && !item.missing)
      if (!cards.length) throw new Error('没有仍符合条件的卡片，请重新送验或核对提测结果')
      // 切换到新的预览弹窗后再读取详情，避免占用原弹窗的操作锁。
      setTimeout(() => { if (dialog.open && report.body.isConnected) void preview(cards, ids) }, 0)
    })
    report.action('返回批次', batches, 'fx-btn-ghost')
    if (!batch.ended) report.action('刷新进度', async () => showBatch(await request('batch', { token: batch.id })))
  }

  async function batches() {
    const { body, run } = panel('提测记录')
    const search = input('', 120)
    const list = element('div', 'rb-form')
    body.append(field('按本机版本搜索', search), list)
    await run(async () => {
      const { items } = await request('batches')
      function render() {
        list.replaceChildren()
        for (const batch of items.filter(item => item.release.toLowerCase().includes(search.value.trim().toLowerCase()))) {
          const label = when(batch.started) + ' · 已提测 ' + batch.submitted + ' / ' + batch.total +
            ' · 待核实 ' + batch.unknown + (batch.ended ? '' : ' · 执行中')
          const open = button('查看清单', () => run(async () => showBatch(await request('batch', { token: batch.id }))))
          list.append(section(batch.release, element('small', '', label), open))
        }
        if (!list.children.length) list.append(element('small', '', '暂无匹配批次'))
      }
      search.oninput = render
      render()
    })
  }

  return { detail, settings, preview, batches, dispose: cleanup,
    dispatch: items => dispatch(panel, request, project(), items, signal, agent),
  }
}

function choiceForMove(options, initial) {
  const select = element('select')
  for (const id of options) select.add(new Option(actions[id], id))
  if (options.includes(initial)) select.value = initial
  return select
}
