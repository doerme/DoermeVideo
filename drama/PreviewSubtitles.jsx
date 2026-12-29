import React,{useState,useRef,useEffect,useLayoutEffect,useCallback} from 'react'
import {Captions,Download,Film,PencilLine,Plus,RotateCcw,Save,Sparkles,Trash2,X} from 'lucide-react'
import './subtitles.css'

const title=item=>String(item.position).padStart(2,'0')+' · '+item.title
const blank=[]
const ready=row=>row && row.status!=='failed'
const ranges={size:['字号',24,88],outline:['描边',0,8],bottom:['距底部 %',2,40]}

export function useSubtitles(episode,request,items,dirty,notify) {
  const url='/api/subtitles/'+episode.id
  const [data,setData]=useState(null)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [edits,edit]=useState({})
  const [style,changeStyle]=useState(null)
  const [panel,open]=useState('')
  const [visible,show]=useState(true)
  const changed=!!style || Object.keys(edits).length>0
  const locked=busy||!!data?.task||!data
  const serial=useRef(0)
  const refresh=useCallback(async()=>{
    const version=++serial.current
    try {
      const state=await request(url)
      if(version===serial.current){setData(state);setError('')}
    }catch(e){if(version===serial.current)setError('字幕加载失败，'+e.message)}
  },[request,url])
  useEffect(()=>{
    refresh()
    return ()=>{serial.current++}
  },[refresh])
  useEffect(()=>{
    if(!data?.task)return
    let timer
    let cancelled=false
    async function poll(){
      await refresh()
      if(!cancelled)timer=setTimeout(poll,4000)
    }
    timer=setTimeout(poll,error?4000:1600)
    return ()=>{cancelled=true;clearTimeout(timer)}
  },[data,refresh,error])
  useLayoutEffect(()=>{
    dirty.current=changed
    if(!changed)return
    const protect=e=>{e.preventDefault();e.returnValue=''}
    window.addEventListener('beforeunload',protect)
    return ()=>{dirty.current=false;window.removeEventListener('beforeunload',protect)}
  },[dirty,changed])
  const rows=new Map(data?.videos.map(row=>[row.video_id,row]))
  const cues=id=>edits[id]??rows.get(id)?.cues??blank
  const pending=items.filter(v=>!ready(rows.get(v.id))).length
  const count=items.reduce((n,v)=>n+cues(v.id).length,0)

  async function send(action,options={}){
    if(locked)return
    if(changed&&action!=='save')return notify('请先保存字幕修改。')
    setBusy(true)
    setError('')
    try{
      await request(url,{action,revision:data.revision,ids:items.map(v=>v.id),...options})
      if(action==='save'){
        changeStyle(null)
        edit({})
        notify('字幕已保存')
      }
      if(action==='generate'||action==='retry')show(true)
      await refresh()
    }catch(e){setError(e.message)}
    finally{setBusy(false)}
  }

  function save(){
    const changes=[]
    for(const [key,lines] of Object.entries(edits)){
      const id=Number(key)
      const item=items.find(v=>v.id===id)
      const limit=rows.get(id)?.ms || Math.round(item?.duration*1000)
      const bad=lines.findIndex((line,i)=>!line.text.trim()||!Number.isInteger(line.start)||!Number.isInteger(line.stop)||
        line.start<(lines[i-1]?.stop||0)||line.stop<=line.start||line.stop>limit)
      if(bad>=0)return setError('请检查片段 '+(item?.position??id)+' 的第 '+(bad+1)+' 条字幕文字、时间范围及重叠。')
      changes.push({id,cues:lines})
    }
    send('save',{style:style||data.style,edits:changes})
  }
  function reset(){
    if(changed&&!confirm('放弃未保存的字幕修改，重新加载已保存的版本？'))return
    edit({})
    changeStyle(null)
    refresh()
  }
  return {data,rows,cues,style:style||data?.style,changeStyle,edit,save,reset,changed,error,setError,send,
    panel,open,visible,show,locked,pending,count,busy,episode}
}

// Size the overlay to the contained image, excluding letterbox bars.
export function SubtitleOverlay({video,cues,style}){
  const [box,setBox]=useState(null)
  const [line,setLine]=useState('')
  useLayoutEffect(()=>{
    const el=video.current
    function measure(){
      if(!el.videoWidth || !el.videoHeight)return
      const ratio=Math.min(el.clientWidth/el.videoWidth,el.clientHeight/el.videoHeight)
      const width=el.videoWidth*ratio,height=el.videoHeight*ratio
      setBox({width,height,scale:Math.min(width,height)/1080})
    }
    const observer=new ResizeObserver(measure)
    observer.observe(el)
    el.addEventListener('resize',measure)
    measure()
    return ()=>{observer.disconnect();el.removeEventListener('resize',measure)}
  },[video])
  useLayoutEffect(()=>{
    const el=video.current
    let frame
    function tick(){
      cancelAnimationFrame(frame)
      const ms=el.currentTime*1000
      setLine(cues.find(c=>c.start<=ms&&ms<c.stop)?.text||'')
      if(!el.paused&&!el.ended)frame=requestAnimationFrame(tick)
    }
    const events=['play','pause','seeked','loadedmetadata','ended']
    for(const event of events)el.addEventListener(event,tick)
    tick()
    return ()=>{
      cancelAnimationFrame(frame)
      for(const event of events)el.removeEventListener(event,tick)
    }
  },[video,cues])
  if(!box||!line)return null
  const widthInChars=Math.max(...line.split('\n').map(l=>[...l].length))
  const fontSize=Math.max(style.size*box.scale,Math.min(12,box.width*.87/widthInChars))
  return <div className="subtitleFrame" style={{width:box.width,height:box.height}}>
    <div style={{bottom:style.bottom+'%',fontSize,color:style.color,
      WebkitTextStroke:style.outline*2*fontSize/style.size+'px black'}}>{line}</div>
  </div>
}

export function SubtitleControls({subs,items,pause}){
  const {data,locked,pending,visible,show,send,panel,open}=subs
  const toggle=name=>{if(panel!==name)pause();open(panel===name?'':name)}
  return <div className="subtitleActions">
    <button type="button" disabled={locked||!items.length||!!(subs.changed&&pending)} className="subtitleGenerate"
      title={pending?'按语音识别当前队列中缺少字幕的片段':'已全部处理，打开字幕面板'}
      onClick={()=>pending?send('generate'):toggle('edit')}><Sparkles size={16}/>智能字幕</button>
    <button type="button" disabled={!data} aria-pressed={visible} aria-label="显示字幕" title={visible?'关闭字幕':'显示字幕'}
      onClick={()=>show(!visible)}><Captions size={20}/></button>
    <button type="button" disabled={!data} aria-pressed={panel==='edit'} aria-label="编辑字幕" title="编辑字幕和样式"
      onClick={()=>toggle('edit')}><PencilLine size={16}/><span>编辑字幕</span></button>
    <button type="button" disabled={!data} aria-pressed={panel==='export'} onClick={()=>toggle('export')}>
      <Film size={16}/>导出成片</button>
  </div>
}

export function SubtitleStatus({subs}) {
  const {data,error,reset,changed,busy,open}=subs
  const task=data?.task
  if(error)return <div className="subtitleNotice problem" role="alert">
    <span>{error}</span><button disabled={busy} onClick={reset}>重新加载</button>
  </div>
  if(!data)return <div className="subtitleNotice" role="status">正在读取字幕…</div>
  const exported=!changed&&!data.message&&data.movie
  if(!task&&!data.message&&!changed&&!exported)return null
  return <div className="subtitleNotice" role="status">
    <span>{task?.phase || (changed?'字幕修改尚未保存':exported?'已有成片可下载':data.message)}</span>
    {task ? <progress aria-label="字幕处理进度" value={task.action==='export'?undefined:task.done} max={task.ids.length}/> :
      <button onClick={()=>open(exported?'export':'edit')}>{exported?'查看成片':'查看字幕'}</button>}
  </div>
}

function ExportPanel({subs,items}){
  const [aspect,setAspect]=useState('auto')
  const {data,episode,changed,pending,count,locked,send}=subs
  const name='第'+episode.number+'集-'+episode.title.replace(/[\\/:*?"<>|]/g,'_')
  const same=JSON.stringify(items.map(v=>v.id))===JSON.stringify(data.exported_ids)
  return <>
    <p>按当前预览顺序合并 {items.length} 个片段，烧录 {count} 条字幕。不同画幅将等比缩放并补黑边。</p>
    <label>输出画幅<select aria-label="导出画幅" value={aspect} onChange={e=>setAspect(e.target.value)}>
      <option value="auto">跟随第一段</option><option value="tall">竖屏 9:16</option><option value="wide">横屏 16:9</option>
    </select></label>
    {changed?<p>请先保存字幕修改。</p>:pending?<p>还有 {pending} 段待处理，请先生成字幕或手动编辑。</p>:
      !count?<p>本集暂无可导出的字幕。</p>:null}
    <button className="primary" disabled={locked||changed||!!pending||!count} onClick={()=>send('export',{aspect})}>
      <Film size={16}/>生成 MP4 + SRT</button>
    <small>任务在服务器后台运行，可关闭预览。生成成功后替换本集上一次智能字幕成片。</small>
    {data.movie&&<div className="subtitleDownloads">
      <b>最近一次导出</b>
      <small>{new Date(data.exported_at).toLocaleString('zh-CN')}{!same?' · 与当前队列不同':
        changed||data.exported_revision!==data.revision?' · 当前字幕可能已更改':''}</small>
      <div><a href={'/media/'+data.movie} download={name+'.mp4'}><Download size={15}/>下载 MP4</a>
        <a href={'/media/'+data.sub} download={name+'.srt'}><Download size={15}/>下载 SRT</a></div>
    </div>}
  </>
}

function Editor({subs,items,index,time,go,pause}){
  const {rows,cues,style,changeStyle,edit,changed,locked,send,save,setError}=subs
  const active=Math.min(index,items.length-1)
  const item=items[active]
  const row=rows.get(item.id)
  const lines=cues(item.id)
  const ms=Math.round(time*1000)
  const limit=row?.ms||Math.round(item.duration*1000)
  function replace(next){
    edit(prev=>({...prev,[item.id]:next}))
    setError('')
  }
  function modify(i,key,value){
    replace(lines.map((line,j)=>i===j?{...line,[key]:value}:line))
  }
  function insert(){
    pause()
    const start=index===active?ms:0
    const i=lines.filter(c=>c.start<=start).length
    const stop=Math.min(limit,start+2000,lines[i]?.start??limit)
    if(lines[i-1]?.stop>start||stop<=start)return setError('请先定位到没有字幕的时间段。')
    replace([...lines.slice(0,i),{start,stop,text:''},...lines.slice(i)])
    if(index!==active)go(active,0,false)
  }
  function retry(){
    if(ready(row)&&!confirm('重新识别将替换本段已保存的字幕，包括人工修改。是否继续？'))return
    send('retry',{ids:[item.id]})
  }
  return <>
    <select aria-label="选择字幕片段" value={item.id} onChange={e=>go(items.findIndex(v=>v.id===Number(e.target.value)),0,false)}>
      {items.map(v=><option key={v.id} value={v.id}>{title(v)} · {rows.get(v.id)?.error?'识别失败':ready(rows.get(v.id))?cues(v.id).length+' 条':'未识别'}</option>)}
    </select>
    <details className="subtitleStyles">
      <summary>整集字幕样式</summary>
      <label>文字颜色<input type="color" disabled={locked} value={style.color}
        onChange={e=>changeStyle({...style,color:e.target.value})}/></label>
      {Object.entries(ranges).map(([key,[name,min,max]])=><label key={key}>{name}
        <input type="range" disabled={locked} min={min} max={max} value={style[key]} aria-label={name}
          onChange={e=>changeStyle({...style,[key]:Number(e.target.value)})}/><b>{style[key]}</b></label>)}
    </details>
    <div className="subtitleTools">
      <button disabled={locked||!limit} onClick={insert}><Plus size={14}/>当前时间添加</button>
      <button disabled={locked||changed} onClick={retry}><RotateCcw size={14}/>{ready(row)?'重新识别':row?.error?'重试本段':'识别本段'}</button>
    </div>
    {row?.error&&<p role="alert">{row.error}</p>}
    <div className="subtitleLines" key={item.id}>
      {!lines.length&&<p>{ready(row)?'本段无字幕，可手动添加。':'点击「智能字幕」识别整集，或单独识别本段。'}</p>}
      {lines.map((line,i)=><div className={index===active&&ms>=line.start&&ms<line.stop?'selected':''} key={i}>
        <div>
          <button title="定位字幕" onClick={()=>go(active,(line.start||0)/1000,false)}>{String(i+1).padStart(2,'0')}</button>
          {['start','stop'].map((key,j)=><label key={key}>{j?'止':'起'}
            <input type="number" min={0} step=".001" aria-label={'第'+(i+1)+'条'+(j?'结束秒数':'开始秒数')}
              disabled={locked} value={Number.isFinite(line[key])?line[key]/1000:''} onFocus={pause}
              onChange={e=>modify(i,key,Math.round(e.target.valueAsNumber*1000))}/></label>)}
          <button disabled={locked} title="删除字幕" onClick={()=>replace(lines.filter((_,j)=>i!==j))}><Trash2 size={15}/></button>
        </div>
        <textarea rows="2" maxLength={500} aria-label={'字幕 '+(i+1)} disabled={locked} value={line.text}
          onFocus={()=>go(active,Math.min(limit,Math.max(0,line.start||0))/1000,false)}
          onChange={e=>modify(i,'text',e.target.value)}/>
      </div>)}
    </div>
    <button className="primary" disabled={locked||!changed} onClick={save}><Save size={16}/>保存字幕</button>
  </>
}

export function SubtitlePanel(props){
  const {subs,items}=props
  if(!subs.panel||!subs.data)return null
  return <div className="subtitlePanel">
    <div className="subtitleHeading"><b>{subs.panel==='export'?'导出成片':'编辑字幕'}</b>
      <button aria-label="收起面板" onClick={()=>subs.open('')}><X size={17}/></button></div>
    {subs.panel==='export'?<ExportPanel subs={subs} items={items}/>:items.length?<Editor {...props}/>:<>
      <p>暂无可编辑的片段。</p>
      {subs.changed&&<button className="primary" disabled={subs.locked} onClick={subs.save}>保存字幕</button>}
    </>}
  </div>
}
