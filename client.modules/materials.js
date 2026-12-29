// 连接器只给出正文。按出现位置提示材料类型，不加载远程资源，不把内嵌数据或签名链接交给会话。
export function issueMaterials(description) {
  const counts = { 图片: 0, 视频: 0, 附件: 0 }
  const mark = type => '〔' + type + ' ' + (++counts[type]) + '〕'
  function mediaType(value) {
    const path = value.split(/[?#]/, 1)[0]
    if (/^data:image\/|\.(?:png|jpe?g|gif|webp|avif|heic|bmp|svg)$/i.test(path)) return '图片'
    if (/^data:video\/|\.(?:mp4|mov|webm|m4v|mkv|avi)$/i.test(path)) return '视频'
    if (/^data:|\/attachments?\/|\.(?:pdf|zip|log|txt|docx?|xlsx?|figmacapture)$/i.test(path)) return '附件'
  }
  // 限于常见富文本、Markdown 和独立链接。保留普通文本及代码，所有结果只按纯文本显示。
  const text = String(description ?? '').replace(/<(img|video|source|a|br|p|div|li)(?=[\s/>])[^<>]*>/gi, (tag, type) => {
    switch (type.toLowerCase()) {
      case 'img': return mark('图片')
      case 'video': return mark('视频')
      case 'source': return ''
      case 'a': {
        const href = /\bhref\s*=\s*["']?([^"'\s>]+)/i.exec(tag)?.[1]
        const kind = href && mediaType(href)
        return kind ? mark(kind) : ''
      }
      default: return '\n'
    }
  }).replace(/<\/(?:video|a|p|div|li)\s*>/gi, '')
    .replace(/(!?)\[([^\]\n]{0,300})\]\(([^)\n]+)\)/g, (all, image, label, value) => {
      const kind = image ? '图片' : mediaType(value)
      return kind ? mark(kind) : label + ' ' + value
    })
    .replace(/(?:https?:\/\/|data:[\w.+/-]+[;,])[^\s<>"'，。；）)\]]+/gi, value => {
      const kind = mediaType(value)
      if (kind) return mark(kind)
      // Figma 的规范选区由服务端另行提取。普通链接不保留身份、查询或片段。
      if (!URL.canParse(value)) return '〔链接〕'
      const url = new URL(value)
      return url.origin + url.pathname
    })
    .replace(/\n{3,}/g, '\n\n').trim()
  const summary = Object.entries(counts).filter(([, count]) => count).map(([type, count]) => type + ' ' + count).join(' · ')
  return { text, summary, notice: summary && '正文引用 ' + summary + '。未读取文件内容，判断依赖这些材料时请转人工核对。' }
}
