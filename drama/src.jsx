import React, { useState, useEffect, useRef, createContext, useContext } from 'react'
import { createRoot } from 'react-dom/client'
import { Aperture, BookOpen, Boxes, ChevronDown, ChevronRight, Clapperboard, Clock3, Copy,
  Film, FolderOpen, Image, Layers, List, LayoutGrid, Pencil, Plus, Search, Settings2, Trash2,
  ArrowUp, ArrowDown, X, Check, Upload, Video, CircleStop, Camera, UserRound, Box, CheckCircle2, Play } from 'lucide-react'
import './style.css'
import EpisodeCuts from './EpisodeCuts.jsx'
import EpisodePreview from './EpisodePreview.jsx'
import { previewQueue } from './preview.js'
import { categories, references, generationAspect, ratios } from './references.js'

const nas = import.meta.env.MODE==='nas'
const statuses = ['待生成','待确认','已完成']
const Notices = createContext('')
const icons = {场景:Image,角色:UserRound,道具:Box}
const types = {scripts:'剧本',episodes:'剧集',clips:'片段',assets:'资产',versions:'版本',shots:'分镜',videos:'视频'}
const pad = value => String(value).padStart(2,'0')
const duration = values => Math.round(values.reduce((sum,row)=>sum+Number(row.seconds),0)*100)/100
const clock = value => pad(Math.floor(value/60)) + ':' + pad(Math.floor(value%60))
const fileUrl = row => '/media/' + row.file
const linked = (rows, key, id) => rows.filter(v=>v[key]===id).map(v=>v.version_id)
const labels = {name:'名称',number:'集号',title:'标题',summary:'简介',body:'剧本正文',seconds:'时长（秒）',
  prompt:'即梦提示词',dialogue:'对白',sound:'音效',reference:'参考与衔接',status:'制作状态',kind:'类型',
  description:'描述',version:'版本名称',framing:'景别',movement:'运镜'}
const fields = {
  scripts:['name','summary','body'],episodes:['number','title','generation_aspect','summary'],
  clips:['title','seconds','status','prompt','dialogue','sound','reference'],
  assets:['kind','name','description'],versions:['name'],
  shots:['seconds','framing','movement','description']
}
async function writePrompt(text,html) {
  if (!nas) {
    if (!html) return navigator.clipboard.writeText(text)
    return navigator.clipboard.write([new ClipboardItem({
      'text/plain':new Blob([text],{type:'text/plain'}),
      'text/html':new Blob([html],{type:'text/html'})
    })])
  }
  // 局域网 HTTP 页面无法使用异步剪贴板 API。
  const copy=e=>{
    e.preventDefault()
    e.clipboardData.setData('text/plain',text)
    if (html) e.clipboardData.setData('text/html',html)
  }
  document.addEventListener('copy',copy,{once:true})
  try {
    if (!document.execCommand('copy')) throw Error('请选中文字后复制')
  } finally {document.removeEventListener('copy',copy)}
}
async function request(url, body) {
  const options = body ? {method:'POST', headers:{'X-Drama':'local'}, body} : {}
  if (body && !(body instanceof FormData)) {
    options.headers['Content-Type']='application/json'
    options.body=JSON.stringify(body)
  }
  const response = await fetch(url,options)
  if (nas&&response.status===401) location.reload()
  const result = await response.json()
  if (!response.ok) throw new Error(result.error || '操作失败')
  return result
}
function uploadVideo(clipId,file,onProgress) {
  return new Promise((resolve,reject)=>{
    const form=new FormData()
    form.set('file',file)
    form.set('clip_id',clipId)
    const xhr=new XMLHttpRequest()
    xhr.open('POST','/api/videos/0')
    xhr.setRequestHeader('X-Drama','local')
    xhr.responseType='json'
    xhr.upload.onprogress=event=>{
      if (event.lengthComputable && event.total) onProgress(event.loaded/event.total)
    }
    xhr.upload.onload=()=>onProgress(1)
    xhr.onload=()=>{
      if (nas&&xhr.status===401) location.reload()
      if (xhr.status===413) return reject(new Error('视频超过服务器大小限制。'))
      if (xhr.status<200 || xhr.status>=300 || !xhr.response || xhr.response.error) {
        return reject(new Error(xhr.response?.error || '视频上传失败，请重试。'))
      }
      resolve()
    }
    xhr.onerror=()=>reject(new Error('连接中断，请检查网络后重试。'))
    xhr.onabort=()=>reject(new Error('视频上传已中断。'))
    xhr.send(form)
  })
}
function VideoProgress({file,fraction,saved}) {
  const percent=Math.floor(fraction*100)
  const unit=file.size<1024**2?1024:1024**2
  const size=(file.size/unit).toFixed(1)
  const sent=(file.size*fraction/unit).toFixed(1)
  return <div className="videoProgress">
    <div><span title={file.name}>{file.name}</span><b>{percent}%</b></div>
    <progress aria-label="视频上传进度" max="100" value={percent}/>
    <div><span role="status">{saved?'正在刷新版本列表…':fraction===1?'正在保存视频…':'正在上传…'}</span>
      <span>{sent} / {size} {unit===1024?'KB':'MB'}</span></div>
  </div>
}
function Button({icon:Icon, children, primary, ...props}) {
  return <button type="button" className={primary?'primary':''} {...props}>{Icon && <Icon size={16}/>}{children}</button>
}
function Status({value,videos}) {
  const status=<span className={'status s'+statuses.indexOf(value)}>{value}</span>
  if (!nas || !videos.length) return status
  const selected=videos.some(v=>v.selected)
  return <span className="clipStatus">
    <span className={'status '+(selected?'selectedVideo':'uploadedVideo')} title={`已上传 ${videos.length} 个视频版本`}>
      <Video size={13}/>{selected?'已选定':'已上传'}{videos.length>1&&' × '+videos.length}
    </span>
    {value!=='待生成'&&status}
  </span>
}
function Modal({title, close, children, wide=false}) {
  const dialog=useRef()
  const notice=useContext(Notices)
  useEffect(()=>{
    const element=dialog.current
    element.showModal()
    return ()=>element.close()
  },[])
  return <dialog ref={dialog} onCancel={e=>{e.preventDefault();close()}} className={wide?'wide':''}>
    <header><h2>{title}</h2><Button icon={X} title="关闭" onClick={close}/></header>
    {children}
    {notice&&<div className="toast" role="status">{notice}</div>}
  </dialog>
}
function Form({table, item, save, close, busy}) {
  const isNew=!item.id
  const keys=fields[table].slice()
  if (table==='assets' && isNew) keys.push('version')
  const upload=table==='versions'||(table==='assets'&&isNew)
  return <form onSubmit={e=>{
    e.preventDefault()
    save(new FormData(e.currentTarget))
  }}>
    <div className="form">
      {keys.map(key=>{
        if (key==='generation_aspect') return <label key={key} className="full">生成画幅
          <select name={key} defaultValue={item.generation_aspect || ''}>
            <option value="">自动识别本集提示词{item.detected?'（'+item.detected+'）':'（无法确定时保留即梦设置）'}</option>
            {ratios.map(r=><option key={r} value={r}>{r}</option>)}
          </select>
        </label>
        const options=key==='status'?statuses:key==='kind'?categories:null
        const long=['summary','description','prompt','dialogue','reference','sound','body'].includes(key)
        const label=key==='summary'&&table==='episodes'?'剧情梗概':key==='name'&&table==='versions'?'版本名称':
          key==='description'&&table==='shots'?'画面描述':labels[key]
        const value=item[key]??''
        return <label key={key} className={long?'full':''}>{label}
          {options?<select name={key} defaultValue={value}>{options.map(v=><option key={v}>{v}</option>)}</select>:
           long?<textarea name={key} defaultValue={value} rows={key==='body'?12:key==='prompt'?7:3}/>:
           <input name={key} defaultValue={value} type={['number','seconds'].includes(key)?'number':'text'}
             min={key==='seconds'?0.01:1} step={key==='seconds'?0.01:1} required={['name','title','seconds','number','version'].includes(key)}/>}
        </label>
      })}
      {upload && <label className="full">{item.file?'更换参考图':'参考图'}<input type="file" name="file" accept=".jpg,.jpeg,.png,.webp,.gif"/></label>}
    </div>
    <footer><Button onClick={close}>取消</Button><button className="primary" disabled={busy}>保存</button></footer>
  </form>
}
function AssetTile({item, checked, onChange, open}) {
  const Icon=icons[item.kind]
  return <div className="assetTile">
    {item.file?<button type="button" className="thumb" onClick={()=>open(item)} title="查看参考图">
      <img loading="lazy" src={fileUrl(item)} alt={item.assetName}/></button>:<div className="thumb"><Icon size={28}/></div>}
    <label>{onChange && <input type="checkbox" checked={checked} onChange={onChange}/>}
      <span><b>{item.assetName}</b><small>{item.name}</small></span></label>
  </div>
}
function Picker({choices, ids, save, close, open, busy}) {
  const [selected,set]=useState(ids)
  return <>
    <div className="picker">
      {!choices.length && <p>请先在资产库中添加素材，再将版本加入本集。</p>}
      {categories.map(kind=>{
        const group=choices.filter(v=>v.kind===kind)
        return group.length>0 && <section key={kind}><h3>{kind}</h3><div className="assetGrid">
          {group.map(v=><AssetTile key={v.id} item={v} checked={selected.includes(v.id)} open={open}
            onChange={()=>set(selected.includes(v.id)?selected.filter(id=>id!==v.id):[...selected,v.id])}/>)}
        </div></section>
      })}
    </div>
    <footer><Button onClick={close}>取消</Button><Button primary disabled={busy} onClick={()=>save(selected)}>保存关联</Button></footer>
  </>
}
function App() {
  const [data,setData]=useState(null)
  const [scriptId,setScript]=useState(Number(localStorage.script)||0)
  const [episodeId,setEpisode]=useState(Number(localStorage.episode)||0)
  const [page,setPage]=useState('片段')
  const [query,setQuery]=useState('')
  const [filter,setFilter]=useState('全部')
  const [grid,setGrid]=useState(true)
  const [clipId,setClip]=useState(null)
  const [modal,setModal]=useState(null)
  const [preview,setPreview]=useState(null)
  const [busy,setBusy]=useState(false)
  const [videoUpload,setVideoUpload]=useState(null)
  const [notice,setNotice]=useState('')
  const [stopped,setStopped]=useState(false)
  const [draft,setDraft]=useState(null)
  const [extension,setExtension]=useState(false)
  const [uploads,setUploads]=useState({})
  const [uploading,setUploading]=useState(false)
  const timer=useRef()
  const currentEpisode=useRef(null)
  useEffect(()=>{
    currentEpisode.current?.scrollIntoView({block:'nearest',inline:'nearest'})
  },[episodeId,data?.episodes])
  const cutDirty=useRef(false)
  const subtitleDirty=useRef(false)
  function notify(text) {
    clearTimeout(timer.current)
    setNotice(text)
    timer.current=setTimeout(()=>setNotice(''),3500)
  }
  async function load(id=scriptId, ep=episodeId) {
    let next=await request('/api/state?script='+id)
    if (!next.scripts.some(s=>s.id===id)) {
      id=next.scripts[0]?.id||0
      if (id) next=await request('/api/state?script='+id)
    }
    if (!next.episodes.some(e=>e.id===ep)) ep=next.episodes[0]?.id||0
    localStorage.script=id
    localStorage.episode=ep
    setScript(id)
    setEpisode(ep)
    setData(next)
  }
  useEffect(()=>{load().catch(e=>notify(e.message))},[])
  useEffect(()=>{
    function receive(event) {
      if (event.source!==window || event.origin!==location.origin || event.data?.source!=='jimeng-extension') return
      const {type,episodeId,progress}=event.data
      if (type==='ready') setExtension(true)
      if (type==='copied') notify('已复制，请在即梦空白视频框粘贴')
      if (type==='copyError') notify('已复制文字，扩展连接失败，请刷新后重试')
      if (type==='progress') {
        setUploads(previous=>({...previous,[episodeId]:progress}))
        setUploading(!progress.done)
      }
    }
    window.addEventListener('message',receive)
    window.postMessage({source:'doerme',type:'ping'},location.origin)
    return ()=>window.removeEventListener('message',receive)
  },[])
  if (stopped) return <div className="empty">短剧管理系统已关闭。双击启动程序即可重新打开。</div>
  if (!data) return <div className="empty">{notice||'正在加载剧本…'}</div>

  const script=data.scripts.find(s=>s.id===scriptId)
  const episode=data.episodes.find(e=>e.id===episodeId)
  const clips=data.clips.filter(c=>c.episode_id===episodeId)
  const aspect=generationAspect(episode,clips)
  const clip=clips.find(c=>c.id===clipId)
  const shots=data.shots.filter(s=>s.clip_id===clipId)
  const videosByClip=new Map()
  for (const video of data.videos) {
    if (!videosByClip.has(video.clip_id)) videosByClip.set(video.clip_id,[])
    videosByClip.get(video.clip_id).push(video)
  }
  const videos=videosByClip.get(clipId)||[]
  const versions=data.versions.map(v=>{
    const asset=data.assets.find(a=>a.id===v.asset_id)
    return {...v,assetName:asset.name,kind:asset.kind}
  })
  const episodeIds=linked(data.episode_assets,'episode_id',episodeId)
  const clipIds=linked(data.clip_assets,'clip_id',clipId)
  const assets=versions.filter(v=>episodeIds.includes(v.id))
  const used=assets.filter(v=>clipIds.includes(v.id))
  const upload=uploads[episodeId]
  async function uploadEpisode() {
    if (!extension) return setModal({type:'jimeng'})
    if (uploading) return
    setUploading(true)
    setUploads(previous=>({...previous,[episodeId]:{message:'正在准备本集图片…'}}))
    try {
      const task=await request('/api/jimeng/prepare/episode/'+episodeId,{})
      window.postMessage({source:'doerme',type:'upload',episodeId,task},location.origin)
    } catch(error) {
      setUploading(false)
      setUploads(previous=>({...previous,[episodeId]:{message:error.message,done:true}}))
    }
  }
  async function copyPrompt(refs) {
    const text=refs?.text || clip.prompt
    const bind=extension && refs && !refs.issues.length
    setNotice('')
    try {
      if (!bind) {
        await writePrompt(text)
        notify(refs?.count?'已复制文字，请在即梦手动关联图片':'提示词已复制')
        return
      }
      const marker=nas?Array.from(crypto.getRandomValues(new Uint8Array(18)),b=>b.toString(16).padStart(2,'0')).join(''):crypto.randomUUID()
      const html=document.createElement('pre')
      html.dataset.doerme=marker
      html.textContent=text
      await writePrompt(text,html.outerHTML)
      const task=await request('/api/jimeng/prepare/clip/'+clip.id,{text})
      window.postMessage({source:'doerme',type:'copy',task,marker,text},location.origin)
    } catch(error) {notify(error.message || '请选中文字后复制')}
  }
  const cover=assets.find(v=>v.kind==='场景'&&v.file)
  const done=clips.filter(c=>c.status==='已完成').length
  const uploaded=clips.filter(c=>videosByClip.has(c.id)).length
  function matchesStatus(c) {
    const versions=videosByClip.get(c.id)
    if (nas&&filter==='已上传') return !!versions
    if (nas&&filter==='未上传') return !versions
    if (nas&&filter==='已选定') return versions?.some(v=>v.selected)
    if (nas&&filter==='待生成') return !versions&&c.status==='待生成'
    return filter==='全部'||c.status===filter
  }
  const filtered=clips.filter(c=>matchesStatus(c)&&[c.title,c.prompt,c.dialogue].some(t=>t.toLowerCase().includes(query.trim().toLowerCase())))
  const close=()=>{
    if(modal?.type==='playback'&&subtitleDirty.current&&!confirm('放弃未保存的字幕修改？'))return
    setModal(null)
  }
  function navigate(view, id=episodeId) {
    if (page==='成片'&&view!=='成片'&&cutDirty.current&&!confirm('放弃未保存的字幕修改？')) return false
    setPage(view)
    setEpisode(id)
    localStorage.episode=id
    setQuery('')
    setFilter('全部')
    setClip(null)
    setDraft(null)
  }
  function edit(table,item={}) {
    setModal({type:'edit',table,item})
  }
  function remove(table,item) {
    const affected=table==='scripts'?data.clips:table==='episodes'?clips:table==='clips'?[item]:[]
    const has=affected.map(c=>c.id)
    const videoCount=data.videos.filter(v=>has.includes(v.clip_id)).length
    const shotCount=data.shots.filter(s=>has.includes(s.clip_id)).length
    const details=table==='scripts'?'将同时删除 '+data.episodes.length+' 集、'+data.assets.length+' 项资产及其所有版本，以及全部成片和字幕草稿。':
      table==='episodes'?'将同时删除本集所有合并视频、成片和字幕草稿。':
      table==='assets'?'将同时删除 '+versions.filter(v=>v.asset_id===item.id).length+' 个版本及其参考图。':
      table==='versions'?'此版本的参考图也会删除。':table==='videos'?'该视频文件会从素材目录删除。':''
    setModal({type:'delete',table,item,details:details+(affected.length?'涉及 '+affected.length+' 个片段、'+shotCount+' 个分镜、'+videoCount+' 个视频文件。':'')})
  }
  async function addVideo(file) {
    if (busy) return
    if (file.size>1024**3) return notify('文件不能超过 1 GB。')
    setBusy(true)
    setVideoUpload({file,fraction:0})
    let saved=false
    try {
      await uploadVideo(clipId,file,fraction=>setVideoUpload({file,fraction}))
      saved=true
      setVideoUpload({file,fraction:1,saved:true})
      await load()
      notify('视频上传成功')
    } catch(error) {
      notify(saved?'视频已保存，版本列表刷新失败，请刷新页面查看。':error.message)
    } finally {
      setVideoUpload(null)
      setBusy(false)
    }
  }
  async function act(table,id,body) {
    if (busy) return
    setBusy(true)
    try {
      const result=await request('/api/'+table+'/'+id,body)
      const created=!id&&result.id
      await load(created&&table==='scripts'?result.id:scriptId,created&&table==='episodes'?result.id:episodeId)
      if (created&&['scripts','episodes'].includes(table)) {
        setPage('片段')
        setFilter('全部')
        setQuery('')
      }
      if (created&&table==='clips') setClip(result.id)
      if (table==='clips'&&body.action==='delete') setClip(null)
      if (table==='videos'&&body.action==='delete') setDraft(null)
      close()
      notify('已保存')
    } catch(error) {notify(error.message)}
    finally {setBusy(false)}
  }
  function submit(form) {
    const {table,item}=modal
    const parents={episodes:['script_id',scriptId],clips:['episode_id',episodeId],shots:['clip_id',clipId],
      assets:['script_id',scriptId],versions:['asset_id',item.asset_id]}
    if (parents[table]) form.set(...parents[table])
    act(table,item.id||0,form)
  }
  function reorder(table,row,max) {
    return <>
      <Button title="上移" icon={ArrowUp} disabled={row.position===1||busy} onClick={()=>act(table,row.id,{action:'move',direction:-1})}/>
      <Button title="下移" icon={ArrowDown} disabled={row.position===max||busy} onClick={()=>act(table,row.id,{action:'move',direction:1})}/>
    </>
  }
  function tile(v) {
    return <AssetTile key={v.id} item={v} open={setPreview}/>
  }
  function card(c) {
    const ids=linked(data.clip_assets,'clip_id',c.id)
    const scene=assets.find(v=>ids.includes(v.id)&&v.kind==='场景')
    const shot=data.shots.find(s=>s.clip_id===c.id)
    const focus=shot?.framing.includes('近景') ? 'close' : shot?.framing.includes('双人') ? 'pair' : ''
    const clipVideos=videosByClip.get(c.id)||[]
    const chosen=clipVideos.find(v=>v.selected)
    const count=data.shots.filter(s=>s.clip_id===c.id).length
    return <article key={c.id} className="card">
      <button className="cardOpen" onClick={()=>{setDraft(null);setClip(c.id)}}>
        <div className="visual">
          {chosen?<video src={fileUrl(chosen)} preload="metadata" muted/>:scene?.file?<img className={focus} src={fileUrl(scene)} alt={scene.assetName} loading="lazy"/>:
          <div className="placeholder"><Image size={28}/>{scene?.assetName||'添加场景'}</div>}
          <b>{pad(c.position)}</b><span>{Number(c.seconds)} 秒</span>
        </div>
        <div className="cardTitle"><strong>{c.title}</strong><Status value={c.status} videos={clipVideos}/></div>
        <div className="meta"><Camera size={15}/>{count} 个分镜 <span/> <Boxes size={15}/>{ids.length} 项素材</div>
      </button>
      <div className="arrows">{reorder('clips',c,clips.length)}</div>
    </article>
  }
  function clipEditor() {
    const refs=references(used,clip.prompt)
    const remaining=Math.round((Number(clip.seconds)-duration(shots))*100)/100
    const active=videos.find(v=>v.id===draft?.id)||videos.find(v=>v.selected)||videos[0]
    return <Modal wide title={'片段 '+pad(clip.position)+'　'+clip.title} close={()=>{
      if (videoUpload) return notify('请等待视频保存完成后再关闭片段')
      setClip(null)
    }}>
      <div className="editor">
        <section>
          <div className="row"><h3>片段内容</h3><Button icon={Pencil} onClick={()=>edit('clips',clip)}>编辑片段</Button></div>
          <div className="row"><span>总时长 {Number(clip.seconds)} 秒</span>
            <select aria-label="制作状态" value={clip.status} disabled={busy} onChange={e=>act('clips',clip.id,{...clip,status:e.target.value})}>
              {statuses.map(s=><option key={s}>{s}</option>)}</select>
          </div>
          <div className="prompt"><div className="row"><b>即梦提示词</b>
            <div className="promptButtons">
              {used.length>0&&<Button disabled={!clip.prompt} onClick={()=>copyPrompt()}>复制原文</Button>}
              <Button icon={Copy} disabled={!clip.prompt} onClick={()=>copyPrompt(refs)}>复制提示词</Button>
            </div></div>
            <p>{clip.prompt?refs.text:'暂无提示词'}</p>
            {clip.prompt&&<small className="jimengHint">{refs.issues.length?refs.issues.join(' '):extension?
              '粘贴到即梦视频生成 · 全能参考空白框，自动关联素材。画幅 '+(aspect||'沿用即梦')+' · '+Number(clip.seconds)+' 秒。':'未连接即梦扩展，复制后请手动设置素材、画幅和时长。'}</small>}
          </div>
          {['dialogue','sound','reference'].map(key=><div className="line" key={key}><b>{labels[key]}</b><p>{clip[key]||'暂无'}</p></div>)}
          <div className="row"><h3>分镜 · {shots.length}</h3><Button icon={Plus} onClick={()=>edit('shots',{seconds:remaining>0?remaining:1})}>新增分镜</Button></div>
          <div className={'timing '+(remaining<0?'over':'')}>已分配 {duration(shots)} 秒 · {remaining>0?'剩余 '+remaining+' 秒':remaining<0?'超出 '+(-remaining)+' 秒':'时长匹配'}</div>
          {shots.map(s=><div className="shot" key={s.id}>
            <div className="row"><b>镜头 {pad(s.position)}　{Number(s.seconds)} 秒</b>
              <div className="actions">{reorder('shots',s,shots.length)}
                <Button title="编辑分镜" icon={Pencil} onClick={()=>edit('shots',s)}/>
                <Button title="删除分镜" icon={Trash2} disabled={shots.length<=1} onClick={()=>remove('shots',s)}/></div>
            </div><small>{s.framing} {s.movement}</small><p>{s.description||'请填写画面描述'}</p>
          </div>)}
        </section>
        <section>
          <div className="row"><h3>视频版本 · {videos.length}</h3>
            <label className="upload"><Upload size={16}/>{videoUpload?'上传中…':'上传视频'}<input type="file" accept=".mp4,.mov,.webm,.m4v" disabled={busy}
              onChange={e=>{
                const file=e.target.files[0]
                if (!file) return
                addVideo(file)
                e.target.value=''
              }}/></label>
          </div>
          {videoUpload&&<VideoProgress {...videoUpload}/>}
          {videos.length?<>
            <video key={active.id} controls preload="metadata" src={fileUrl(active)} onError={()=>notify('浏览器无法播放此视频，请检查视频编码。')}/>
            {videos.map((v,i)=><div className="version" key={v.id}>
              <button aria-pressed={active.id===v.id} onClick={()=>setDraft(v)} title={v.name}>V{pad(i+1)} · {v.name}</button>
              {v.selected?<b>已选定</b>:<Button icon={Check} onClick={()=>{setDraft(v);act('videos',v.id,{action:'select'})}}>选定</Button>}
              <Button icon={Trash2} title="删除视频" onClick={()=>remove('videos',v)}/>
            </div>)}
          </>:!videoUpload&&<div className="placeholder"><Video size={28}/>上传视频后可在这里预览</div>}
          <div className="row"><h3>参考素材 · {used.length}</h3><Button icon={Settings2} onClick={()=>setModal({type:'picker',table:'clips',item:clip})}>选择素材</Button></div>
          <div className="assetGrid">{used.map(tile)}</div>
          <Button icon={Trash2} onClick={()=>remove('clips',clip)}>删除片段</Button>
        </section>
      </div>
    </Modal>
  }
  function library() {
    return <>
      <div className="row"><h2>剧本资产库</h2><Button primary icon={Plus} onClick={()=>edit('assets',{kind:'场景',version:'默认'})}>新增资产</Button></div>
      {categories.map(kind=><section key={kind}><h3>{kind}</h3>
        {data.assets.filter(a=>a.kind===kind).map(a=><article className="assetRow" key={a.id}>
          <div className="row"><b>{a.name}</b><div className="actions">
            <Button icon={Plus} onClick={()=>edit('versions',{asset_id:a.id})}>新增版本</Button>
            <Button icon={Pencil} title="编辑资产" onClick={()=>edit('assets',a)}/>
            <Button icon={Trash2} title="删除资产" onClick={()=>remove('assets',a)}/>
          </div></div>
          <p>{a.description}</p>
          <div className="assetGrid">{versions.filter(v=>v.asset_id===a.id).map(v=><div key={v.id}>
            {tile(v)}<div className="actions">
              <Button icon={Pencil} onClick={()=>edit('versions',v)}>编辑版本</Button>
              <Button icon={Trash2} title="删除版本" onClick={()=>remove('versions',v)}/>
            </div></div>)}</div>
        </article>)}
      </section>)}
    </>
  }
  const nav=(name,Icon,view=name)=><button className={page===view?'active':''} onClick={()=>navigate(view)}><Icon size={18}/>{name}</button>
  return <Notices.Provider value={notice}>
    <aside>
      <div className="logo"><span><Aperture size={25}/></span>片场 <small>短剧管理</small></div>
      <div className="sideTitle">当前剧本 <Button icon={Plus} title="新建剧本" onClick={()=>edit('scripts')}/></div>
      <div className="scriptSelect"><BookOpen size={17}/><select aria-label="当前剧本" title={script?.name} value={scriptId}
        onChange={e=>{if(navigate('片段')!==false)load(Number(e.target.value),0).catch(e=>notify(e.message))}}>
        {data.scripts.map(s=><option value={s.id} key={s.id}>{s.name}</option>)}
      </select><ChevronDown size={15}/></div>
      {script&&<>
        {nav('剧本信息',BookOpen)}
        {nav('资产库',Boxes)}
        <div className="sideTitle">剧集列表 <Button icon={Plus} title="新增剧集" onClick={()=>edit('episodes',{number:(data.episodes.at(-1)?.number||0)+1})}/></div>
        <nav className="episodes" aria-label="剧集列表">
          {data.episodes.map(e=><button key={e.id} ref={episodeId===e.id?currentEpisode:null}
            className={episodeId===e.id&&['片段','剧集资产','成片'].includes(page)?'active':''} onClick={()=>navigate('片段',e.id)}>
            <Film size={17}/><span>第 {pad(e.number)} 集</span><ChevronRight size={15}/>
          </button>)}
        </nav>
      </>}
      <div className="bottom">{nas?<form action="/logout" method="post"><button type="submit">退出登录</button></form>:
        <Button icon={CircleStop} onClick={()=>setModal({type:'stop'})}>关闭系统</Button>}</div>
    </aside>
    <main>
      <div className="bar"><div><Clapperboard size={18}/><span title={script?.name}>{script?.name||'短剧管理'}</span><ChevronRight size={14}/>{['片段','剧集资产','成片'].includes(page)&&episode?'第 '+pad(episode.number)+' 集':page}</div>
        <span className="local">{nas?'NAS · 局域网':'本机运行'}</span></div>
      <div className="workspace">
        {!script?<div className="empty"><Button primary icon={Plus} onClick={()=>edit('scripts')}>新建剧本</Button></div>:
        page==='剧本信息'?<>
          <div className="row"><h2>{script.name}</h2><div className="actions"><Button icon={Pencil} onClick={()=>edit('scripts',script)}>编辑剧本</Button><Button icon={Trash2} onClick={()=>remove('scripts',script)}>删除剧本</Button></div></div>
          <p>{script.summary}</p><article className="body">{script.body||'暂无正文'}</article>
        </>:page==='资产库'?library():!episode?<div className="empty"><Button primary icon={Plus} onClick={()=>edit('episodes',{number:1})}>新增剧集</Button></div>:<>
          <div className="hero" style={cover?{backgroundImage:'linear-gradient(90deg,#211d31 0%,#272237 28%,rgba(34,30,47,.91) 39%,transparent 74%),url('+fileUrl(cover)+')'}:{}}>
            <div className="heroText">
              <div className="episodeTag">第 {pad(episode.number)} 集　生成画幅 {aspect||'沿用即梦'}{!episode.generation_aspect&&aspect?'（自动）':''}</div>
              <h1>{episode.title}</h1>
              <div className="stats"><Layers size={16}/>{clips.length} 个片段 <Clock3 size={16}/>{clock(duration(clips))}
                {nas&&<span><Video size={16}/>已上传 {uploaded} / {clips.length}</span>}
                <CheckCircle2 size={16}/>已完成 {done} / {clips.length}</div>
              <div className="progress"><i style={{width:(clips.length?done/clips.length*100:0)+'%'}}/></div>
            </div>
            <Button icon={Pencil} onClick={()=>edit('episodes',{...episode,detected:generationAspect(null,clips)})}>编辑剧集</Button>
          </div>
          <div className="tabs">
            {nav('片段列表',Clapperboard,'片段')}{nav('剧集资产',FolderOpen)}{!nas&&nav('成片',Film)}
            <Button title="删除剧集" icon={Trash2} onClick={()=>remove('episodes',episode)}/>
          </div>
          {page==='成片'?<EpisodeCuts key={episode.id} episode={episode} clips={clips} videos={data.videos} request={request} notify={notify} dirty={cutDirty}/>:page==='剧集资产'?<>
            <div className="row"><h3>本集素材 · {assets.length}</h3>
              <div className="promptButtons">
                <Button icon={Upload} disabled={uploading||busy||!assets.some(v=>v.file)} onClick={uploadEpisode}>{uploading&&!upload?.done&&upload?'上传中…':'一键上传到即梦'}</Button>
                <Button primary icon={Plus} onClick={()=>setModal({type:'picker',table:'episodes',item:episode})}>选择资产版本</Button>
              </div>
            </div>
            {upload&&<div className="jimengHint" role="status"><p>{upload.message}</p>{upload.details?.map((line,i)=><p key={i}>{line}</p>)}</div>}
            {categories.map(kind=><section key={kind}><h3>{kind}</h3><div className="assetGrid">{assets.filter(v=>v.kind===kind).map(tile)}</div></section>)}
          </>:<>
            <div className="tools">
              <div className="search"><Search size={16}/><input placeholder="搜索片段、提示词或对白" value={query} onChange={e=>setQuery(e.target.value)}/></div>
              <select aria-label="筛选状态" value={filter} onChange={e=>setFilter(e.target.value)}>
                <option value="全部">全部状态</option>
                {nas&&<optgroup label="视频版本"><option>已上传</option><option>未上传</option><option>已选定</option></optgroup>}
                {statuses.map(s=><option key={s}>{s}</option>)}</select>
              <div className="switch">
                <Button icon={LayoutGrid} title="网格" aria-pressed={grid} onClick={()=>setGrid(true)}/><Button icon={List} title="列表" aria-pressed={!grid} onClick={()=>setGrid(false)}/>
              </div>
              <Button icon={Play} disabled={!uploaded||busy} title={uploaded?'按片段顺序预览本集已上传的视频':'本集暂无已上传的视频'}
                onClick={()=>setModal({type:'playback',queue:previewQueue(clips,videosByClip)})}>视频预览</Button>
              <Button primary icon={Plus} onClick={()=>edit('clips',{seconds:10,status:'待生成'})}>新增片段</Button>
            </div>
            <div className={grid?'cards':'cards list'}>{filtered.map(card)}</div>
            {!filtered.length&&<div className="empty">{clips.length?'没有匹配的片段':'点击新增片段开始编排'}</div>}
          </>}
        </>}
      </div>
    </main>
    {clip&&clipEditor()}
    {modal?.type==='playback'?<Modal wide title={'视频预览 · 第 '+pad(episode.number)+' 集　'+episode.title} close={close}>
      <EpisodePreview queue={modal.queue} fileUrl={fileUrl} clock={clock} notify={notify}
        episode={episode} request={request} dirty={subtitleDirty}/>
    </Modal>:modal&&<Modal title={modal.type==='jimeng'?'连接即梦扩展':modal.type==='edit'?(modal.item.id?'编辑':'新增')+types[modal.table]:modal.type==='picker'?'选择素材':modal.type==='stop'?'关闭系统':'删除'+types[modal.table]} close={close}>
      {modal.type==='jimeng'&&<>
        <p>在 Chrome 或 Edge 打开扩展管理页，开启开发者模式，选择「加载已解压的扩展程序」，选中 DoermeVideo 的 {nas?'NAS 专用扩展':'drama/jimeng-extension'} 文件夹。</p>
        <p>刷新片场和即梦页面，登录即梦个人空间后再次点击上传。</p>
        <footer><Button onClick={close}>关闭</Button></footer>
      </>}
      {modal.type==='edit'&&<Form {...modal} save={submit} close={close} busy={busy}/>}
      {modal.type==='picker'&&<Picker choices={modal.table==='clips'?assets:versions} ids={modal.table==='clips'?clipIds:episodeIds}
        close={close} busy={busy} open={setPreview} save={ids=>act(modal.table,modal.item.id,{action:'associate',versions:ids})}/>}
      {modal.type==='delete'&&<><p>确认删除「{modal.item.title||modal.item.name||'镜头 '+modal.item.position}」？{modal.details}</p>
        <footer><Button onClick={close}>取消</Button><Button disabled={busy} className="danger" onClick={()=>act(modal.table,modal.item.id,{action:'delete'})}>确认删除</Button></footer></>}
      {modal.type==='stop'&&<><p>关闭本地网页服务和数据库。请先保存正在编辑的内容。</p><footer><Button onClick={close}>取消</Button>
        <Button primary onClick={()=>request('/api/stop',{}).then(()=>setStopped(true)).catch(e=>notify(e.message))}>关闭系统</Button></footer></>}
    </Modal>}
    {preview&&<Modal wide title={preview.assetName+' · '+preview.name} close={()=>setPreview(null)}><img className="large" src={fileUrl(preview)} alt={preview.assetName}/></Modal>}
    {notice&&!modal&&!clip&&!preview&&<div className="toast" role="status">{notice}</div>}
  </Notices.Provider>
}
createRoot(document.getElementById('root')).render(<App/>)
