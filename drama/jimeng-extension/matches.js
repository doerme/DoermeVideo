function matchReturn(item,clips){
  const compact=value=>value.replace(/[\s\u200b\ufeff]/g,'')
  const text=compact(item.prompt)
  if(!text || item.state!=='success') return
  const hits=clips.filter(clip=>{
    const body=compact(clip.prompt)
    if(!body || !text.endsWith(body)) return false
    const prefix=text.slice(0,text.length-body.length)
    if(prefix && !/^(?:(?:角色|场景|道具)[:：][^：\r\n]{0,500}（[^：\r\n]{1,250}）)+$/u.test(prefix)) return false
    if(item.seconds && Math.abs(item.seconds-clip.seconds)>1) return false
    const header=body.match(/^片段(\d+)[「『“](.+?)[」』”]/)
    return !header || (+header[1]===clip.position && compact(clip.title)===header[2])
  })
  if(hits.length===1) return hits[0]
}
