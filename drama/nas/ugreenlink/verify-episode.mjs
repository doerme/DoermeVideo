// Offline installation check. No writes to the studio, no transcript/media in Docker logs.
import pg from 'pg'
import {readFile,mkdtemp,mkdir,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'
import {join} from 'node:path'
import {defaults,validate} from './captions.js'
import {recognizeVideo,exportSubtitles,probe} from './render.js'
import {secrets} from './database.js'

const [number,title]=process.argv.slice(2)
if(!title||!Number.isInteger(+number))throw Error('请指定集号和标题。')
const client=new pg.Client({host:process.env.PGHOST||'db',port:Number(process.env.PGPORT||5432),
  user:'studio',database:'studio',options:'-c default_transaction_read_only=on',
  password:(await readFile(join(secrets,'db-password'),'utf8')).trim()})
await client.connect()
let parts
try{
  const episodes=await client.query('SELECT id FROM episodes WHERE number=$1 AND title=$2',[number,title])
  if(episodes.rowCount!==1)throw Error('未找到唯一的目标集。')
  const result=await client.query(
    'SELECT c.position,c.title,c.dialogue,v.file FROM clips c JOIN LATERAL '+
    '(SELECT file FROM videos WHERE clip_id=c.id ORDER BY selected DESC,id DESC LIMIT 1) v ON true '+
    'WHERE c.episode_id=$1 ORDER BY c.position',[episodes.rows[0].id])
  parts=result.rows
}finally{await client.end()}
if(!parts.length)throw Error('没有已上传的视频。')

const work=await mkdtemp(join(tmpdir(),'episode-check-'))
const start=Date.now()
const log=msg=>console.log(Math.round((Date.now()-start)/1000)+'s',msg)
const clean=text=>text.replace(/[^\p{L}\p{N}]/gu,'')
try{
  let count=0
  for(const part of parts){
    const dir=join(work,String(part.position))
    await mkdir(dir)
    const {ms,cues}=await recognizeVideo(part,dir)
    part.cues=validate(cues,defaults,ms).rows
    count+=cues.length
    const exact=cues.filter(c=>clean(part.dialogue).includes(clean(c.text))).length
    log('片段 '+part.position+' / '+parts.length+' · '+ms+'ms · '+cues.length+' 条，剧本连续原文命中 '+exact+' 条')
  }
  log('识别完成，共 '+count+' 条')
  if(!process.argv.includes('--export'))process.exitCode=count?0:1
  else{
    const files=await exportSubtitles(parts,'auto',defaults,work,log)
    const video=await probe(join(work,files.movie))
    const srt=await readFile(join(work,files.sub),'utf8')
    if(srt.includes('\uFFFD'))throw Error('字幕包含异常字符，请检查分句。')
    log('成片校验通过 '+video.width+'x'+video.height+' '+video.ms+'ms '+video.videoCodec+' '+video.audioCodec+
      ' '+video.rate+' · SRT '+(srt.split(' --> ').length-1)+' 条')
    if(process.argv.includes('--review')){
      log('可在临时目录核对成片和字幕，5 分钟后自动清理 '+work)
      await wait(300000)
    }
  }
}finally{
  await rm(work,{recursive:true,force:true})
}
