// The NAS client and the server use the same planner. Never accept a table,
// parent id, filename or complete database row from the caller unchecked.
import {createHash} from 'node:crypto'

export const fields = {
  scripts: ['name', 'summary', 'body'],
  episodes: ['number', 'title', 'summary', 'generation_aspect'],
  clips: ['title', 'seconds', 'prompt', 'dialogue', 'sound', 'reference', 'status'],
  shots: ['seconds', 'description', 'framing', 'movement'],
  assets: ['kind', 'name', 'description'],
  versions: ['name']
}

export function check(ok,message,status=400) {
  if (!ok) throw Object.assign(Error(message),{status})
}
function keys(obj,allowed) {
  check(obj && typeof obj==='object' && !Array.isArray(obj),'需要 JSON 对象。')
  for(const key of Object.keys(obj)) check(allowed.includes(key),'未知字段 '+key)
}
function label(value) {
  check(typeof value==='string' && value.trim() && value===value.trim(),'名称不能为空或带有首尾空格。')
  return value
}
const sha = data=>createHash('sha256').update(data).digest('hex')

// Order ties in the web state are not stable across PostgreSQL queries.
export function revision(data,script) {
  const rows = [data.scripts.filter(s=>s.id===script)]
  for(const table of ['episodes','clips','shots','assets','versions','videos'])
    rows.push([...data[table]].sort((a,b)=>a.id-b.id))
  for(const key of ['episode','clip'])
    rows.push([...data[key+'_assets']].sort((a,b)=>a[key+'_id']-b[key+'_id'] || a.version_id-b.version_id))
  return sha(JSON.stringify(rows))
}

export function imageInfo(bytes) {
  check(bytes.length>12 && bytes.length<=16*1024*1024,'每张图片应小于等于 16 MB。')
  const head=bytes.toString('hex',0,12)
  const ext=head.startsWith('89504e470d0a1a0a') && bytes.length>=45 &&
      bytes.toString('hex',12,16)==='49484452' && bytes.toString('hex',bytes.length-8)==='49454e44ae426082' ? 'png' :
    head.startsWith('ffd8ff') && bytes.readUInt16BE(bytes.length-2)===0xffd9 ? 'jpg' :
    /^474946383[79]61/.test(head) && bytes.at(-1)===0x3b ? 'gif' :
    /^52494646.{8}57454250/.test(head) && bytes.readUInt32LE(4)+8===bytes.length ? 'webp' : null
  check(ext,'仅支持 PNG、JPEG、GIF、WebP 图片，请检查文件内容。')
  return {ext,digest:sha(bytes)}
}

export function planChanges(data,spec) {
  keys(spec,['script','name','revision','updates','images','links','merges'])
  const {script,name,updates=[],images=[],links=[],merges=[]}=spec
  check(data.scripts.some(s=>s.id===script && s.name===label(name)),'剧本编号或名称不匹配。')
  if(spec.revision!==undefined) check(spec.revision===revision(data,script),'剧本数据已有变化，请重新读取并核对。',409)
  check([updates,images,links,merges].every(Array.isArray) && images.length<=24,'请提供数组，每次最多上传 24 张图。')
  check(updates.length+images.length+links.length+merges.length>0,'修改清单为空。')
  // data comes from state(db, script). Only scripts contains other projects.
  function row(table,id) {
    const item=data[table].find(r=>r.id===id)
    check(item && (table!=='scripts'||id===script),'当前剧本中找不到 '+table+' #'+id)
    return item
  }
  const changed=new Map(), edits=[]
  for(const u of updates) {
    keys(u,['table','id','set'])
    const {table,id,set}=u
    check(typeof table==='string' && Object.hasOwn(fields,table),'不支持的修改类型。')
    keys(set,fields[table])
    const prev=row(table,id), key=table+'/'+id
    check(!changed.has(key) && Object.keys(set).length,'重复修改或未指定字段 '+key)
    const body=Object.fromEntries(fields[table].map(k=>[k,prev[k]]))
    for(const [k,v] of Object.entries(set)) {
      if(k==='seconds' || k==='number') {
        check(typeof v==='number' && v>0 && (k==='seconds' ? v<=9999999 && +v.toFixed(2)===v : Number.isSafeInteger(v)),'时长或集号无效。')
      } else {
        check(typeof v==='string','字段 '+k+' 必须为字符串。')
        if(['name','title','status','kind'].includes(k)) label(v)
        if(k==='status') check(['待生成','待确认','已完成'].includes(v),'制作状态无效。')
        if(k==='kind') check(['场景','角色','道具'].includes(v),'素材类型无效。')
        if(k==='generation_aspect') check(['','9:16','16:9','1:1','3:4','4:3','21:9'].includes(v),'画幅无效。')
      }
      body[k]=typeof v==='string'?v.trim():v
    }
    changed.set(key,body)
    if(Object.keys(set).some(k=>k==='seconds'?+prev[k]!==body[k]:prev[k]!==body[k])) edits.push({table,id,body,set})
  }
  const retired=new Set(), paired=new Set()
  for(const m of merges) {
    keys(m,['into','from'])
    const a=row('clips',m.into), b=row('clips',m.from)
    check(a.episode_id===b.episode_id && a.position+1===b.position &&
      !paired.has(a.id) && !paired.has(b.id),'只能合并同集相邻且未重复的片段。')
    const patch=updates.find(u=>u.table==='clips' && u.id===a.id)?.set
    check(!changed.has('clips/'+b.id) && patch &&
      ['title','seconds','prompt','dialogue','sound','reference'].every(k=>Object.hasOwn(patch,k)),
      '合并时请在保留片段上提供完整的标题、时长、提示词、对白、音效及衔接。')
    check([a,b].every(c=>c.status==='待生成' && !data.videos.some(v=>v.clip_id===c.id)),
      '合并目标已有视频或制作状态已变。',409)
    const shots=data.shots.filter(s=>s.clip_id===a.id||s.clip_id===b.id)
    const sum=shots.reduce((n,s)=>n+Number((changed.get('shots/'+s.id)||s).seconds),0)
    check(+sum.toFixed(2)===patch.seconds,'合并后分镜时长总和应等于片段时长。')
    retired.add(b.id)
    paired.add(a.id)
    paired.add(b.id)
  }

  const refs=new Map(), uploads=[], temp=new Map(), targets=new Set()
  function link(table,id) {
    row(table,id)
    check(table!=='clips' || !retired.has(id),'不能给被合并的片段设置素材。')
    const k=table+'/'+id, ep=table==='episodes'
    if(!refs.has(k)){
      const prev=data[ep?'episode_assets':'clip_assets'].filter(l=>l[ep?'episode_id':'clip_id']===id).map(l=>l.version_id)
      refs.set(k,{table,id,prev,next:new Set(prev)})
    }
    return refs.get(k)
  }
  for(const m of merges) {
    const target=link('clips',m.into)
    for(const l of data.clip_assets) if(l.clip_id===m.from) target.next.add(l.version_id)
  }
  for(const img of images) {
    keys(img,['key','kind','name','version','description','episode','clips','digest'])
    const {key,kind,name,version,episode,clips=[],digest}=img
    check(/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(label(key)) && !temp.has(key),'图片代号无效或重复。')
    check(['场景','角色','道具'].includes(kind) && Array.isArray(clips) &&
      typeof (img.description??'')==='string' && typeof digest==='string' && /^[a-f0-9]{64}$/.test(digest),'图片信息无效。')
    const target=JSON.stringify([kind,label(name),label(version)])
    check(!targets.has(target),'图片版本重复 '+name)
    targets.add(target)
    const asset=data.assets.find(a=>a.kind===kind && a.name===name)
    const v=asset && data.versions.find(v=>v.asset_id===asset.id && v.name===version)
    check(!asset || (!changed.has('assets/'+asset.id) && !data.versions.some(x=>x.asset_id===asset.id&&changed.has('versions/'+x.id))),
      '请将素材改名和上传分开执行。')
    if(v && !v.file) check(!data.episode_assets.some(l=>l.version_id===v.id && l.episode_id!==episode),
      '此空版本被其他剧集引用，请使用新版本名。',409)
    const ref=v?.id??key
    temp.set(key,ref)
    uploads.push({...img,asset,existing:v})
    link('episodes',episode).next.add(ref)
    for(const id of clips) {
      check(row('clips',id).episode_id===episode,'图片指定了其他集的片段。')
      link('clips',id).next.add(ref)
    }
  }
  const explicit=new Set()
  for(const entry of links) {
    keys(entry,['clip','versions'])
    const {clip,versions}=entry
    const c=row('clips',clip)
    check(Array.isArray(versions) && !explicit.has(clip),'请为每个片段提供一份素材版本列表。')
    explicit.add(clip)
    const next=new Set()
    for(const value of versions) {
      const id=temp.has(value)?temp.get(value):row('versions',value).id
      const episode=link('episodes',c.episode_id)
      check(episode.next.has(id),'素材版本尚未关联当前剧集。')
      next.add(id)
    }
    check(!images.some(i=>i.clips?.includes(clip)&&!next.has(temp.get(i.key))),'图片追加与片段的完整关联清单冲突。')
    link('clips',clip).next=next
  }
  const associations=[...refs.values()].filter(({prev,next})=>prev.length!==next.size || prev.some(v=>!next.has(v)))
    .sort((a,b)=>Number(b.table==='episodes')-Number(a.table==='episodes'))
    .map(({table,id,next})=>({table,id,versions:[...next]}))
  return {edits,uploads,associations,merges}
}
