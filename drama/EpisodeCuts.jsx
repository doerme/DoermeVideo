import React,{useState,useEffect,useRef} from 'react'
import {Plus,Film,Download,Trash2,Pause,Play,Scissors,Save,ArrowDownToLine} from 'lucide-react'
import './cuts.css'

const pad=n=>String(n).padStart(2,'0')
const stamp=ms=>pad(Math.floor(ms/60000))+':'+pad(Math.floor(ms/1000)%60)+'.'+String(Math.floor(ms%1000)).padStart(3,'0')
const media=file=>'/media/'+file
const timeLabel=cut=>new Date(cut.created_at).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})
const label=cut=>(cut.movie?'成片':'草稿')+' #'+cut.id

function Choose({clips,videos,create,busy}){
  const rows=clips.map(c=>({...c,options:videos.filter(v=>v.clip_id===c.id)}))
  const [picks,setPicks]=useState(()=>Object.fromEntries(rows.map(c=>[c.id,c.options.find(v=>v.selected)?.id||0])))
  const [aspect,setAspect]=useState('auto')
  const ids=rows.map(c=>picks[c.id]).filter(Boolean)
  return <section className="cutBox">
    <div className="cutHead"><h3>选择片段 · {ids.length} / {rows.length}</h3>
      <select aria-label="输出画幅" value={aspect} onChange={e=>setAspect(e.target.value)}>
        <option value="auto">沿用第一段画幅</option><option value="wide">横屏 16:9</option><option value="tall">竖屏 9:16</option>
      </select>
    </div>
    <p>按片段顺序合并，画面等比缩放并补黑边。本次选择仅用于新版本。</p>
    <div className="cutList">{rows.map(c=><div className="cutLine" key={c.id}>
      <span>{pad(c.position)}</span><b>{c.title}</b>
      <small>{!c.options.length?'缺少视频':!picks[c.id]?c.options.some(v=>v.selected)?'本次跳过':'尚未选定':'已加入'}</small>
      <select aria-label={'片段 '+c.position+' 视频'} disabled={!c.options.length} value={picks[c.id]||0}
        onChange={e=>setPicks({...picks,[c.id]:Number(e.target.value)})}>
        <option value={0}>跳过</option>
        {c.options.map((v,i)=><option key={v.id} value={v.id}>{v.selected?'✓ ':''}V{pad(i+1)} · {v.name}</option>)}
      </select>
    </div>)}</div>
    {!rows.length&&<p>本集还没有片段。请先在片段列表中添加片段和视频。</p>}
    <small>本机转写后仅将字幕文字发送给 Codex 在线校对。若缺少视频工具或语音模型，请运行「安装成片工具.ps1」。</small>
    <div className="cutFoot"><button className="primary" disabled={!ids.length||busy} onClick={()=>create({ids,aspect,action:'merge'})}><Scissors size={16}/>合并视频并生成字幕</button></div>
  </section>
}

function Preview({cut,cues,style,video,playing,setPlaying}){
  const box=useRef()
  const [paused,pause]=useState(true)
  const [scale,setScale]=useState(1)
  useEffect(()=>{
    const observer=new ResizeObserver(([entry])=>setScale(Math.min(entry.contentRect.width,entry.contentRect.height)/1080))
    observer.observe(box.current)
    return ()=>observer.disconnect()
  },[])
  useEffect(()=>{
    if(paused)return
    let frame
    function tick(){
      if(video.current)setPlaying(Math.round(video.current.currentTime*1000))
      frame=requestAnimationFrame(tick)
    }
    tick()
    return ()=>cancelAnimationFrame(frame)
  },[paused])
  const line=cues.find(c=>c.start<=playing&&c.stop>playing)
  function toggle(){
    if(video.current.paused)video.current.play().catch(()=>pause(true))
    else video.current.pause()
  }
  return <><div className="cutScreen">
    <div className="cutFrame" ref={box} style={{aspectRatio:cut.width+'/'+cut.height,width:'min(100%, '+(54*cut.width/cut.height)+'vh)'}}>
      <video ref={video} src={media(cut.base)} onClick={toggle} preload="auto" playsInline
        onPlay={()=>pause(false)} onPause={()=>pause(true)}
        onTimeUpdate={e=>setPlaying(Math.round(e.target.currentTime*1000))}/>
      {line&&<div className="cutText" style={{color:style.color,fontSize:style.size*scale,bottom:style.bottom+'%',
        WebkitTextStroke:style.outline*scale*2+'px black'}}>{line.text}</div>}
    </div>
  </div>
  <div className="cutPlayback">
    <button aria-label={paused?'播放预览':'暂停预览'} onClick={toggle}>{paused?<Play size={16}/>:<Pause size={16}/>}</button>
    <input type="range" aria-label="预览进度" min="0" max={cut.ms} step="1" value={playing}
      onChange={e=>{video.current.currentTime=Number(e.target.value)/1000;setPlaying(Number(e.target.value))}}/>
    <small>{stamp(playing)}</small>
  </div></>
}

function SubtitleEditor({cut,act,busy,dirty}){
  const [cues,setCues]=useState(cut.cues)
  const [style,setStyle]=useState(cut.style)
  const [playing,setPlaying]=useState(0)
  const [showMovie,show]=useState(!!cut.movie)
  const video=useRef()
  const [changed,change]=useState(false)
  const [problem,setProblem]=useState('')
  function mark(){dirty.current=true;change(true)}
  useEffect(()=>{
    const protect=e=>{if(dirty.current){e.preventDefault();e.returnValue=true}}
    window.addEventListener('beforeunload',protect)
    return ()=>window.removeEventListener('beforeunload',protect)
  },[])
  function save(action,lines=cues){
    const invalid=lines.findIndex((c,i)=>!c.text.trim()||c.start<0||c.stop<=c.start||c.stop>cut.ms||c.start<(lines[i-1]?.stop||0)||!Number.isInteger(c.start)||!Number.isInteger(c.stop))
    if(invalid>=0)return setProblem('请检查第 '+(invalid+1)+' 条的文字和起止时间，确保字幕按序排列、互不重叠且在视频时长内。')
    if(action==='export'&&!lines.length&&!confirm('当前没有字幕，确认导出无字幕视频和空 SRT？'))return
    if(action==='proof'&&cut.suggestions&&!confirm('重试会替换上次的校对建议，继续吗？'))return
    setProblem('')
    act({action,id:cut.id,revision:cut.revision,cues:lines,style})
  }
  function replace(index,patch){
    setCues(cues.map((c,i)=>i===index?{...c,...patch}:c))
    mark()
  }
  function seek(ms){
    if(!video.current)return
    if(!Number.isFinite(ms))return
    video.current.pause()
    video.current.currentTime=Math.min(Math.max(ms,0),cut.ms)/1000
    setPlaying(ms)
  }
  function insert(){
    const start=Math.min(Math.max(0,playing),cut.ms-1)
    const index=cues.filter(c=>c.start<=start).length
    if(cues[index-1]?.stop>start)return setProblem('请将视频暂停在没有字幕的时间点，再添加字幕。')
    const next=cues.slice()
    next.splice(index,0,{start,stop:Math.min(start+2000,cues[index]?.start??cut.ms),text:''})
    setCues(next)
    mark()
    setProblem('')
  }
  const selected=cues.findIndex(c=>c.start<=playing&&playing<c.stop)
  const name=label(cut)
  return <>
    <div className="cutHead"><h3>{name} · {stamp(cut.ms)}　{cut.width} × {cut.height}</h3>
      {cut.movie&&<><a href={media(cut.movie)} download={name+'.mp4'}><Download size={15}/>下载 MP4</a>
        <a href={media(cut.sub)} download={name+'.srt'}><ArrowDownToLine size={15}/>下载 SRT</a></>}
    </div>
    <div className="cutLayout">
      <section>
        {showMovie?<video ref={video} className="finalFilm" src={media(cut.movie)} controls/>:
          <Preview {...{video,cut,cues,style,playing,setPlaying}}/>}
        {cut.movie&&<button onClick={()=>{setPlaying(0);show(!showMovie)}}>{showMovie?'修改字幕并另存新版':'查看原成片'}</button>}
        {!showMovie&&<div className="cutStyles">
          <b>整集字幕样式</b>
          <label>颜色<input aria-label="颜色" type="color" value={style.color} onChange={e=>{setStyle({...style,color:e.target.value});mark()}}/></label>
          {Object.entries({size:['字号',24,88],outline:['描边',0,8],bottom:['距底部',2,40]}).map(([key,[name,min,max]])=>
            <label key={key}>{name}<input type="range" aria-label={name} min={min} max={max} value={style[key]}
              onChange={e=>{setStyle({...style,[key]:Number(e.target.value)});mark()}}/><span>{style[key]}{key==='bottom'?'%':''}</span></label>)}
        </div>}
        <details><summary>源视频 · {cut.parts.length} 段</summary>
          {cut.parts.map(p=><p key={p.video}>{pad(p.position)}　{p.title} / {p.name} · {p.ms/1000} 秒</p>)}
        </details>
      </section>
      <section>
        <div className="cutHead"><h3>字幕 · {cues.length} 条</h3><small>{cut.proof} {changed?'· 未保存':''}</small>
          {!showMovie&&<button onClick={insert}><Plus size={14}/>在当前时间添加</button>}
        </div>
        {cut.suggestions&&!changed&&<div className="cutNote">
          <p>校对建议已就绪。请核对下方差异，采纳后会替换当前文字。</p>
          <button disabled={busy} onClick={()=>save('save',cut.suggestions)}>采纳校对建议</button>
          <button disabled={busy} onClick={()=>save('save')}>保留当前文字</button>
        </div>}
        <div className="cutScroll">
          {cues.map((c,i)=><div key={i} className={'cue '+(selected===i?'on':'')} onClick={e=>{if(!e.target.closest('button,input,textarea')&&!showMovie)seek(c.start)}}>
            <div className="cueTimes">
              <button title="定位字幕" onClick={()=>{if(showMovie)video.current.currentTime=c.start/1000;else seek(c.start)}}><Play size={13}/>{pad(i+1)}</button>
              {['start','stop'].map((k,j)=><label key={k}>{j?'止':'起'}<input type="number" min="0" step=".01" title={stamp(c[k])}
                aria-label={'第'+(i+1)+'条'+(j?'结束秒数':'开始秒数')} disabled={showMovie}
                value={Number.isFinite(c[k])?c[k]/1000:''} onChange={e=>replace(i,{[k]:Math.round(e.target.valueAsNumber*1000)})}/></label>)}
              {!showMovie&&<button title="删除字幕" onClick={()=>{setCues(cues.filter((_,j)=>i!==j));mark()}}><Trash2 size={14}/></button>}
            </div>
            <textarea aria-label={'字幕 '+(i+1)} rows={2} readOnly={showMovie} value={c.text} onFocus={()=>{if(!showMovie)seek(c.start)}} onChange={e=>replace(i,{text:e.target.value})}/>
            {!changed&&cut.suggestions&&cut.suggestions[i]?.text!==c.text&&<p>建议：{cut.suggestions[i]?.text}</p>}
          </div>)}
          {!cues.length&&<p>暂无字幕。可在视频中选择时间，手动添加对白。</p>}
        </div>
        {!showMovie&&<>
          {problem&&<p className="cutNote">{problem}</p>}
          <div className="cutFoot">
            {!cut.movie&&<button disabled={busy} onClick={()=>save(cues.length?'proof':'transcribe')}>{cues.length?'重新校对':'重新识别'}</button>}
            {!cut.movie&&<button disabled={busy} onClick={()=>save('save')}><Save size={15}/>保存草稿</button>}
            <button className="primary" disabled={busy} onClick={()=>save('export')}>{cut.movie?'另存新版':'确认烧录'} · MP4 + SRT</button>
          </div>
          <small>校对时仅将字幕文字发送至 Codex。时间单位为秒，SRT 保留文字和时间码。</small>
        </>}
      </section>
    </div>
  </>
}

export default function EpisodeCuts({episode,clips,videos,request,notify,dirty}){
  const url='/api/cuts/'+episode.id
  const [rows,setRows]=useState([])
  const [current,setCurrent]=useState(null)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  useEffect(()=>()=>{dirty.current=false},[dirty])
  const active=rows.find(r=>r.id===current)
  const working=rows.some(r=>r.phase)
  useEffect(()=>{
    let live=true
    async function refresh(){
      try{
        const result=await request(url)
        if(live){setRows(result);setError('')}
      }catch(e){if(live)setError(e.message)}
    }
    refresh()
    const timer=working?setInterval(refresh,1600):null
    return ()=>{live=false;clearInterval(timer)}
  },[url,working])
  function choose(id){
    if(dirty.current&&!confirm('放弃未保存的字幕修改？'))return
    dirty.current=false
    setCurrent(id)
    setError('')
  }
  async function act(body){
    if(busy)return
    setBusy(true)
    setError('')
    try{
      const {id}=await request(url,body)
      dirty.current=false
      setRows(await request(url))
      setCurrent(id||'list')
      if(body.action==='save')notify('草稿已保存')
    }catch(e){setError(e.message)}
    finally{setBusy(false)}
  }
  const picking=current==='new'||!rows.length
  return <div className="cuts">
    <div className="cutHead">
      <h2>本集成片</h2>
      <select disabled={busy} aria-label="成片版本" value={picking?'new':active?.id||'list'} onChange={e=>choose(Number(e.target.value)||'list')}>
        {picking&&<option value="new">选择片段</option>}
        <option value="list">所有版本 · {rows.length}</option>
        {rows.map(v=><option key={v.id} value={v.id}>{label(v)}　{timeLabel(v)}</option>)}
      </select>
      <button className="primary" disabled={busy||picking} onClick={()=>choose('new')}><Plus size={16}/>合并视频</button>
    </div>
    {error&&<div role="alert" className="cutNote">{error}</div>}
    {picking?<Choose key={episode.id} {...{clips,videos,busy}} create={act}/>:active?<article className="cutBox">
      {active.phase?<div className="cutWait" role="status"><Film size={24}/>{active.phase}<progress/></div>:<>
        {active.message&&<p className="cutNote" role="status">{active.message}</p>}
        {active.base?<SubtitleEditor key={active.id+'-'+active.revision} cut={active} {...{act,busy,dirty}}/>:
          <button disabled={busy} onClick={()=>act({...active,action:'retry'})}>重试合并</button>}
      </>}
    </article>:<div className="cutHistory">
      {rows.map(v=><div key={v.id} className="cutEntry">
        {v.base?<video src={media(v.movie||v.base)} muted preload="metadata"/>:<Film size={25}/>}
        <div><b>{label(v)}　{timeLabel(v)}</b><p>{v.parts.length} 段 · {v.ms?stamp(v.ms):'等待合并'} · {v.cues.length} 条字幕</p><small>{v.phase||v.message||v.proof}</small></div>
        <button onClick={()=>choose(v.id)}>{v.movie?'预览与下载':'打开草稿'}</button>
        <button disabled={busy||!!v.phase} title="删除版本" onClick={()=>{if(confirm('确认删除'+label(v)+'及其导出文件？'))act({action:'delete',id:v.id,revision:v.revision})}}><Trash2 size={15}/></button>
      </div>)}
    </div>}
  </div>
}
