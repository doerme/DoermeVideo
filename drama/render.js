import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {readFile,writeFile} from 'node:fs/promises'
import {paths,run,transcribe,subtitleFiles,validate} from './captions.js'
import {media} from './database.js'
import {dialogueCues,mergeCues} from './subtitleText.js'

const ff=(cwd,...args)=>run(paths.ffmpeg,['-hide_banner','-nostdin','-loglevel','error','-y',...args],cwd)
export async function probe(file){
  const result=JSON.parse(await run(paths.ffprobe,['-v','error','-show_streams','-show_format','-of','json',file]))
  const v=result.streams.find(s=>s.codec_type==='video'&&!s.disposition?.attached_pic)
  if(!v) throw Error('视频中缺少可用画面。')
  const rotation=v.side_data_list?.find(s=>s.rotation!=null)?.rotation??v.tags?.rotate??0
  const rotated=Math.abs(rotation)%180===90
  const ms=Math.round(1000*Number(v.duration||result.format.duration))
  if(!Number.isSafeInteger(ms)||ms<1) throw Error('无法获取实际时长。')
  const audio=result.streams.find(s=>s.codec_type==='audio')
  return {ms,width:rotated?v.height:v.width,height:rotated?v.width:v.height,
    sound:!!audio,index:v.index,videoCodec:v.codec_name,audioCodec:audio?.codec_name,
    rate:v.r_frame_rate,frames:Number(v.nb_frames),audioMs:Math.round(1000*Number(audio?.duration))}
}

export async function combine(sources,aspect,cwd,progress){
  const parts=[]
  let width,height,frames=0
  for (const [i,src] of sources.entries()){
    await progress('合并片段 '+(i+1)+' / '+sources.length)
    const file=join(media,src.file)
    try{
      const info=await probe(file)
      if(i===0){
        const ratio=aspect==='wide'?16/9:aspect==='tall'?9/16:info.width/info.height
        const unit=Math.min(1080/Math.min(ratio,1),1920/Math.max(1,ratio),
          (aspect==='auto'?Math.min(info.width,info.height):1080)/Math.min(ratio,1))
        width=Math.max(2,Math.round(unit*ratio/2)*2)
        height=Math.max(2,Math.round(unit/2)*2)
      }
      const name='part'+i+'.mov'
      const t=String(Math.max(1,Math.round(info.ms*30/1000))/30)
      const vf='scale='+width+':'+height+':force_original_aspect_ratio=decrease,pad='+width+':'+height+':(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=30,format=yuv420p'
      await ff(cwd,'-i',file,...(info.sound?[]:['-f','lavfi','-i','anullsrc=r=48000:cl=stereo']),
        '-map','0:'+info.index,'-map',info.sound?'0:a:0':'1:a:0','-vf',vf,'-af','aresample=48000:async=1:first_pts=0,apad',
        '-t',t,'-c:v','libx264','-preset','veryfast','-crf','17','-c:a','pcm_s16le','-ac','2','-ar','48000',name)
      const part=await probe(join(cwd,name))
      if(!part.frames || Math.abs(part.ms-info.ms)>80)throw Error('转码后视频帧数或时长异常。')
      const offset=Math.round(frames*1000/30)
      frames+=part.frames
      const scale=Math.min(width/info.width,height/info.height)
      parts.push({...src,ms:Math.round(frames*1000/30)-offset,offset,sound:info.sound,
        image:{width:Math.round(info.width*scale),height:Math.round(info.height*scale)}})
    }catch(e){throw Error('片段 '+src.position+'「'+src.title+'」：'+e.message)}
  }
  await progress('正在拼接画面和音轨')
  await writeFile(join(cwd,'list.txt'),parts.map((_,i)=>"file part"+i+".mov").join('\n'))
  const base=randomUUID()+'.mp4'
  await ff(cwd,'-f','concat','-safe','1','-i','list.txt','-c:v','copy','-c:a','aac','-b:a','192k','-movflags','+faststart',base)
  const {ms}=await probe(join(cwd,base))
  if(Math.abs(ms-frames*1000/30)>80)throw Error('合并后视频时长异常。')
  return {base,width,height,ms,parts}
}

export async function recognize(base,parts,cwd,progress){
  const cues=[]
  for(const [i,part] of parts.entries()){
    if(!part.sound)continue
    await progress('本机识别 · 片段 '+(i+1)+' / '+parts.length)
    const wav=join(cwd,'speech.wav')
    await ff(cwd,'-ss',String(part.offset/1000),'-i',join(media,base),'-t',String(part.ms/1000),
      '-ac','1','-ar','16000','-c:a','pcm_s16le',wav)
    const lines=await transcribe(wav,cwd,part.ms)
    for(const c of lines)cues.push({start:c.start+part.offset,stop:c.stop+part.offset,text:c.text})
  }
  return cues
}

export async function recognizeVideo(part,cwd){
  const file=join(media,part.file)
  const {ms,sound}=await probe(file)
  if(!sound)return {ms,cues:[]}
  const wav=join(cwd,'speech.wav')
  await ff(cwd,'-i',file,'-map','0:a:0','-af','aresample=16000:async=1:first_pts=0',
    '-t',String(ms/1000),'-ac','1','-ar','16000','-c:a','pcm_s16le',wav)
  const raw=await transcribe(wav,cwd,ms,{vad:true})
  return {ms,cues:dialogueCues(raw,part.dialogue)}
}

export async function exportSubtitles(sources,aspect,style,cwd,progress){
  const video=await combine(sources,aspect,cwd,progress)
  const cues=validate(mergeCues(video.parts,video.ms),style,video.ms).rows
  if(!cues.length)throw Error('没有可导出的字幕。')
  await progress('正在烧录字幕并校验成片')
  return render({...video,cues,style},cwd,cwd)
}

export async function render(cut,cwd,sourceDir=media){
  const movie=randomUUID()+'.mp4',sub=randomUUID()+'.srt'
  const {srt,ass}=subtitleFiles(cut.cues,cut.style,cut.width,cut.height,cut.parts)
  await writeFile(join(cwd,sub),'\uFEFF'+srt)
  await writeFile(join(cwd,'captions.ass'),ass)
  await ff(cwd,'-i',join(sourceDir,cut.base),...(cut.cues.length?
    ['-vf','ass=captions.ass','-c:v','libx264','-preset','veryfast','-crf','18']:['-c:v','copy']),
    '-c:a','copy','-movflags','+faststart',movie)
  const output=await probe(join(cwd,movie))
  if(Math.abs(output.ms-cut.ms)>80)throw Error('导出时长与合并视频不一致。')
  if(sourceDir!==media&&(output.videoCodec!=='h264'||output.audioCodec!=='aac'||output.rate!=='30/1'||
    output.width!==cut.width||output.height!==cut.height||!(Math.abs(output.audioMs-cut.ms)<150)))
    throw Error('成片编码、尺寸或音画时长校验失败。')
  if(await readFile(join(cwd,sub),'utf8')!=='\uFEFF'+srt)throw Error('字幕文件校验失败。')
  return {movie,sub}
}
