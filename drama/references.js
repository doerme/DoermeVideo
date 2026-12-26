export const categories = ['场景','角色','道具']

export const ratios = ['9:16','16:9','1:1','3:4','4:3','21:9']

export function generationAspect(episode, clips) {
  if (episode?.generation_aspect) return episode.generation_aspect
  const detected = new Set()
  for (const clip of clips) {
    for (const match of clip.prompt.matchAll(/(?<!\d)(\d+)\s*[:：]\s*(\d+)(?!\d)/g)) {
      const ratio = match[1]+':'+match[2]
      if (ratios.includes(ratio)) detected.add(ratio)
    }
  }
  return detected.size===1 ? [...detected][0] : ''
}

export function references(versions, prompt) {
  const ordered = [...versions].sort((a,b) => categories.indexOf(a.kind) - categories.indexOf(b.kind) || a.id - b.id)
  let count = 0
  const items = ordered.map(v => ({
    ...v, label: v.assetName + '·' + v.name, number: v.file ? ++count : 0
  }))
  const prefix = items.map(v => v.kind + '：' + (v.number ? '@图片' + v.number + '（' + v.label + '）' : v.label + '（无图）')).join('\n')
  const text = prefix ? prefix + '\n\n' + prompt : prompt
  const issues = []
  if (count && /@(?:图片|图|image)\s*[0-9０-９]+/i.test(prompt)) issues.push('原文已有图片编号，请先核对引用顺序。')
  if (count > 9) issues.push('本片段有 ' + count + ' 张图，Seedance 2.0 Mini 最多支持 9 张。')
  if (count && text.length > 5000) issues.push('含引用的提示词超过 Mini 的 5000 字限制。')
  return {items, text, issues, count}
}
