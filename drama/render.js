import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {writeFile} from 'node:fs/promises'
import {paths,run,transcribe,subtitleFiles} from './captions.js'
import {media} from './database.js'

const ff=(cwd,...args)=>run(paths.ffmpeg,['-hide_banner','-nostdin','-loglevel','error','-y',...args],cwd)
export async function probe(file){
  const result=JSON.parse(await run(paths.ffprobe,['-v','error','-show_streams','-show_format','-of','json',file]))
  const v=result.streams.find(s=>s.codec_type==='video'&&!s.disposition?.attached_pic)
  if(!v) throw Error('视频中缺少可用画面。')
  const rotation=v.side_data_list?.find(s=>s.rotation!=null)?.rotation??v.tags?.rotate??0
  const rotated=Math.abs(rotation)%180===90
  const ms=Math.round(1000*Number(v.duration||result.format.duration))
  if(!Number.isSafeInteger(ms)||ms<1) throw Error('无法获取实际时长。')
  return {ms,width:rotated?v.height:v.width,height:rotated?v.width:v.height,
    sound:result.streams.some(s=>s.codec_type==='audio'),index:v.index}
}

export async function combine(sources,aspect,cwd,progress){
  const parts=[]
  let width,height,offset=0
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
      const {ms}=await probe(join(cwd,name))
      parts.push({...src,ms,offset,sound:info.sound})
      offset+=ms
    }catch(e){throw Error('片段 '+src.position+'「'+src.title+'」：'+e.message)}
  }
  await progress('正在拼接画面和音轨')
  await writeFile(join(cwd,'list.txt'),parts.map((_,i)=>"file part"+i+".mov").join('\n'))
  const base=randomUUID()+'.mp4'
  await ff(cwd,'-f','concat','-safe','1','-i','list.txt','-c:v','copy','-c:a','aac','-b:a','192k','-movflags','+faststart',base)
  const {ms}=await probe(join(cwd,base))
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

export async function render(cut,cwd){
  const movie=randomUUID()+'.mp4',sub=randomUUID()+'.srt'
  const {srt,ass}=subtitleFiles(cut.cues,cut.style,cut.width,cut.height)
  await writeFile(join(cwd,sub),'\uFEFF'+srt)
  await writeFile(join(cwd,'captions.ass'),ass)
  await ff(cwd,'-i',join(media,cut.base),...(cut.cues.length?
    ['-vf','ass=captions.ass','-c:v','libx264','-preset','veryfast','-crf','18']:['-c:v','copy']),
    '-c:a','copy','-movflags','+faststart',movie)
  const output=await probe(join(cwd,movie))
  if(Math.abs(output.ms-cut.ms)>80)throw Error('导出时长与合并视频不一致。')
  return {movie,sub}
}
