import React, {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react'
import {Maximize, Minimize, Pause, Play, RotateCcw, SkipBack, SkipForward, Volume2, VolumeX} from 'lucide-react'
import {locateTime, timeline} from './preview.js'
import './preview.css'
import {useSubtitles,SubtitleControls,SubtitleOverlay,SubtitlePanel,SubtitleStatus} from './PreviewSubtitles.jsx'

const label = item=>'片段 '+String(item.position).padStart(2,'0')

// A preloaded video keeps its DOM node when it becomes the active clip.
function ClipVideo({item, src, preload, update, controls}) {
  const ref = useRef()
  const [waiting,setWaiting] = useState(true)
  const {target,playing,volume,muted,setPlaying} = controls || {}
  const loading = target ? waiting : !item.duration
  const fail = useCallback(error=>update(item.id,{error}),[item.id,update])

  useLayoutEffect(()=>{
    const video = ref.current
    video.src = src
    return ()=>{
      video.pause()
      video.removeAttribute('src')
      video.load()
    }
  },[src])

  useEffect(()=>{
    if (!loading) return
    const timer = setTimeout(()=>fail('视频加载超时，请检查网络连接。'),15000)
    return ()=>clearTimeout(timer)
  },[loading,fail])

  useLayoutEffect(()=>{
    if (!target) return
    const video = ref.current
    const seek = ()=>{
      if (video.currentTime!==target.offset) video.currentTime = target.offset
    }
    if (video.readyState>=1) seek()
    else video.addEventListener('loadedmetadata',seek,{once:true})
    return ()=>video.removeEventListener('loadedmetadata',seek)
  },[target])

  useLayoutEffect(()=>{
    if (!target) return
    ref.current.volume = volume
    ref.current.muted = muted
  },[target,volume,muted])

  useLayoutEffect(()=>{
    if (!playing) return
    const video = ref.current
    let cancelled = false
    video.play().catch(error=>{
      if (cancelled) return
      if (error.name==='NotAllowedError') setPlaying(false)
      else fail('浏览器无法播放此视频，请检查视频编码。')
    })
    return ()=>{
      cancelled = true
      video.pause()
    }
  },[playing,fail,setPlaying])

  return <>
    <video ref={ref} preload={preload} playsInline hidden={!target}
      onLoadedMetadata={e=>{
        const duration = e.currentTarget.duration
        if (!Number.isFinite(duration) || duration<=0) fail('无法读取视频时长。')
        else if (item.duration!==duration) update(item.id,{duration})
      }}
      onError={()=>fail('视频无法加载或解码，请检查文件和网络连接。')}
      onWaiting={()=>setWaiting(true)} onSeeking={()=>setWaiting(true)}
      onCanPlay={()=>setWaiting(false)} onPlaying={()=>setWaiting(false)}
      onSeeked={e=>setWaiting(e.currentTarget.readyState<2)}
      onClick={controls?.toggle} onEnded={controls?.next}
      onTimeUpdate={controls && (e=>controls.setTime(e.currentTarget.currentTime))}/>
    {target && controls.showCues && <SubtitleOverlay video={ref} cues={controls.cues} style={controls.style}/>}
    {target && waiting && <span className="previewLoading" role="status">正在加载视频…</span>}
  </>
}

function Control({icon:Icon,label,...props}) {
  return <button type="button" aria-label={label} title={label} {...props}><Icon size={19}/></button>
}

export default function EpisodePreview({queue,fileUrl,clock,notify,episode,request,dirty}) {
  const player = useRef()
  const [items,setItems] = useState(queue)
  const [target,setTarget] = useState({index:0,offset:0})
  const [time,setTime] = useState(0)
  const [playing,setPlaying] = useState(true)
  const [scrub,setScrub] = useState(null)
  const [volume,setVolume] = useState(1)
  const [muted,setMuted] = useState(false)
  const [fullscreen,setFullscreen] = useState(false)
  const subs=useSubtitles(episode,request,items,dirty,notify)
  const pause=()=>setPlaying(false)
  const {index} = target
  const current = items[index]
  const finished = !current
  const failed = !!current?.error
  const line = timeline(items)
  const progress = scrub ?? (finished ? line.total : line.starts[index]+time)
  const update = useCallback((id,patch)=>{
    setItems(old=>old.map(item=>item.id===id ? {...item,...patch} : item))
  },[])

  useEffect(()=>{
    const change = ()=>setFullscreen(document.fullscreenElement===player.current)
    document.addEventListener('fullscreenchange',change)
    return ()=>document.removeEventListener('fullscreenchange',change)
  },[])

  function go(index,offset=0,play=playing) {
    setTarget({index,offset})
    setTime(offset)
    setScrub(null)
    setPlaying(play)
  }
  function seek(seconds) {
    if (line.total && seconds>=line.total) return go(items.length,0,false)
    const point = locateTime(line,seconds)
    if (point) go(point.index,point.offset)
  }
  function toggle() {
    if (finished) go(0,0,true)
    else setPlaying(!playing)
  }
  function skip() {
    setItems(old=>old.filter(item=>item.id!==current.id))
    go(index,0,index<items.length-1)
  }
  async function toggleFullscreen() {
    try {
      if (fullscreen) await document.exitFullscreen()
      else await player.current.requestFullscreen()
    } catch {notify('浏览器未能切换全屏，请重试。')}
  }
  const controls = {target,playing:playing && scrub===null,volume,muted,setPlaying,
    showCues:subs.visible && !!subs.data && scrub===null,cues:subs.cues(current?.id),style:subs.style,
    toggle,setTime,next:()=>go(index+1,0,index+1<items.length)}

  // Only the next clip buffers video. Read the remaining durations two at a time.
  const sources = items.slice(index,index+2)
  const probes = items.filter(item=>!item.duration && !item.error && !sources.includes(item)).slice(0,2)
  const unavailable = items.find(item=>item.error && !item.duration)
  const progressText = line.total || !items.length ? clock(progress)+' / '+clock(line.total) :
    unavailable ? label(unavailable)+' 时长读取失败' : '读取时长 '+line.loaded+' / '+items.length

  return <div className={'episodePlayer'+(subs.panel?' withPanel':'')} ref={player}>
    <div className="previewMain">
    <div className="previewCaption" aria-live="polite">
      <strong>{current ? label(current)+' · '+current.title : items.length?'本集预览结束':'暂无可播放的视频'}</strong>
      <span>{Math.min(index+1,items.length)} / {items.length}</span>
    </div>
    <div className="previewScreen">
      {[...sources,...probes].filter(item=>!item.error).map(item=>
        <ClipVideo key={item.id} item={item} src={fileUrl(item)} preload={sources.includes(item)?'auto':'metadata'}
          update={update} controls={item===current ? controls : null}/>)}
      {failed ? <div className="previewProblem" role="alert">
        <p>{label(current)} · {current.error}</p>
        <button type="button" className="primary" onClick={()=>{update(current.id,{error:null});go(index,time)}}>重试</button>
        <button type="button" onClick={skip}>跳过</button>
      </div> : !items.length ? <p>已跳过全部片段，请关闭后重新预览。</p> :
        !playing && <Control icon={finished?RotateCcw:Play} label={finished?'重新播放':'继续播放'} onClick={toggle}/>}
    </div>
    <div className="previewTimeline">
      <input type="range" min="0" max={line.total} step="0.01" value={progress}
        aria-label="整集进度" aria-valuetext={progressText}
        disabled={!line.total || failed}
        onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);setScrub(progress)}}
        onChange={e=>scrub===null ? seek(e.target.valueAsNumber) : setScrub(e.target.valueAsNumber)}
        onPointerUp={e=>seek(e.currentTarget.valueAsNumber)}
        onPointerCancel={()=>setScrub(null)}/>
      <span>{progressText}</span>
    </div>
    <div className="previewControls">
      <Control icon={SkipBack} label="上一段" disabled={!index || failed} onClick={()=>go(index-1)}/>
      <Control className="previewPlay" icon={finished?RotateCcw:playing&&!failed?Pause:Play}
        label={finished?'从头播放':playing&&!failed?'暂停':'播放'} disabled={!items.length || failed} onClick={toggle}/>
      <Control icon={SkipForward} label="下一段" disabled={index>=items.length-1 || failed} onClick={()=>go(index+1)}/>
      <SubtitleControls subs={subs} items={items} pause={pause}/>
      <Control className="previewMute" icon={muted||!volume?VolumeX:Volume2} label={muted||!volume?'取消静音':'静音'}
        onClick={()=>{if (!volume) setVolume(1);setMuted(!muted && !!volume)}}/>
      <input type="range" aria-label="音量" min="0" max="1" step="0.01" value={muted?0:volume}
        onChange={e=>{setVolume(e.target.valueAsNumber);setMuted(false)}}/>
      {document.fullscreenEnabled && <Control icon={fullscreen?Minimize:Maximize} label={fullscreen?'退出全屏':'全屏'}
        onClick={toggleFullscreen}/>}
    </div>
    <SubtitleStatus subs={subs}/>
    </div>
    <SubtitlePanel subs={subs} items={items} index={index} time={time} go={go} pause={pause}/>
  </div>
}
