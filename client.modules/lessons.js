// 正式批次和离线演示共用匹配规则。过期只停止引用，保留原文供人工复核。
export function activeLesson(lesson, now = Date.now()) {
  return lesson?.enabled === true && !lesson.draft &&
    (lesson.expires === undefined || (Number.isFinite(lesson.expires) && lesson.expires > now))
}

// 明确的计划标签优先。没有标签时才允许使用审阅人指定的标题短语，不从正文推断适用范围。
export function relatedLessons(issue, card, examples, now = Date.now()) {
  const tags = card.plan?.tags || []
  const title = (issue.title || '').toLowerCase()
  return examples.filter(({ id, lesson }) => {
    if (id === issue.id || !activeLesson(lesson, now)) return false
    if (tags.length) return tags.includes(lesson.tag)
    return typeof lesson.phrase === 'string' && lesson.phrase.trim().length >= 2 &&
      title.includes(lesson.phrase.toLowerCase())
  }).sort((a, b) => b.lesson.at - a.lesson.at).slice(0, 3)
}

// 新增的短语和时限只随显式保存生效。旧经验默认仍按标签匹配。
export function lessonScope(input, at) {
  const phrase = typeof input.phrase === 'string' ? input.phrase.trim() : ''
  const days = input.days ?? 0
  if ((phrase && (phrase.length < 2 || phrase.length > 40)) || ![0, 30, 90].includes(days)) return
  return { ...(phrase && { phrase }), ...(days && { days, expires: at + days * 86400000 }) }
}

// 只记录发给会话的来源和当时版本。旧版经验使用原保存时间，不复制经验正文或工单内容。
export function lessonRefs(examples) {
  return examples.map(({ id, lesson }) => ({ id, version: lesson.version ?? lesson.at }))
}

// 以来源版本和被引用工单去重。只有明确标注的测试打回计入反馈，不能由引用推定采纳或因果。
export function lessonFeedback(cards) {
  const sources = new Map()
  for (const [id, card] of cards) {
    if (card.lesson) sources.set(id, { version: card.lesson.version ?? card.lesson.at, issued: new Set(), failed: new Set() })
  }
  for (const [id, card] of cards) {
    function count(event, field) {
      for (const ref of event.lessonRefs || []) {
        const entry = sources.get(ref.id)
        if (entry && ref.version != null && ref.version === entry.version) entry[field].add(id)
      }
    }
    for (const event of card.reviews || []) {
      if (event.batch) count(event, 'issued')
    }
    for (const event of card.history || []) {
      if (event.action === 'reject' && event.testFailed) count(event, 'failed')
    }
  }
  return new Map([...sources].map(([id, entry]) => [id, { issued: entry.issued.size, failed: [...entry.failed] }]))
}

// 异常处置只给人参考，不改变代码修复经验、清理授权或中断策略。先按需保留现场的原因分类。
export const incidentLabels = {
  candidate: '候选待找回', device: '设备待核实', repeat: '重复失败', budget: '运行超限',
  media: '视频或材料不完整', cleanup: '工作区待核实', receipt: '宿主回执待核实',
}

export function incidentKind(prepared) {
  if (prepared.proposed) return 'candidate'
  if (prepared.emulator) return 'device'
  if (['repeat','budget','media'].includes(prepared.interruption)) return prepared.interruption
  return prepared.cleanup?.verified === false ? 'cleanup' : 'receipt'
}

// 来源限于当前登录分区和项目，按仓库与异常种类匹配。排除本轮，避免找回候选时重复引用自己。
export function incidentAdvice(entries, prepared) {
  if (!prepared?.local) return []
  const kind = incidentKind(prepared)
  return entries.filter(row => row.reuse && row.memo && row.local === prepared.local &&
    row.kind === kind && row.batch !== prepared.batch).sort((a,b) => b.at - a.at).slice(0, 3)
}
