export function previewQueue(clips, videosByClip) {
  const queue = []
  for (const clip of [...clips].sort((a,b)=>a.position-b.position)) {
    const versions = videosByClip.get(clip.id)
    if (!versions?.length) continue
    // /api/state returns versions in ascending upload ID order, as in the clip editor.
    const video = versions.find(v=>v.selected) || versions.at(-1)
    queue.push({id:video.id, file:video.file, position:clip.position, title:clip.title})
  }
  return queue
}

// Keep media time in seconds at full precision. Only the displayed clock is rounded.
export function timeline(items) {
  let total = 0
  let loaded = 0
  const starts = items.map(({duration})=>{
    const start = total
    if (Number.isFinite(duration) && duration>0) {
      total += duration
      loaded++
    }
    return start
  })
  return {starts, loaded, total:loaded===items.length ? total : 0}
}

export function locateTime({starts,total}, seconds) {
  if (!total) return null
  const time = Math.max(0,Math.min(total,seconds))
  const index = starts.findLastIndex(start=>start<=time)
  return {index, offset:time-starts[index]}
}
