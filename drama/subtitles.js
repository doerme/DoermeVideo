import {Router} from 'express'
import {randomUUID} from 'node:crypto'
import {mkdir,rename,rm,unlink} from 'node:fs/promises'
import {join} from 'node:path'
import {home,media,transaction} from './database.js'
import {defaults,validate} from './captions.js'
import {exportSubtitles,probe,recognizeVideo} from './render.js'
import {enqueueMedia} from './cuts.js'

function check(ok,message) {
  if(!ok) throw Error(message)
}

async function readState(db,episode) {
  check((await db.query('SELECT 1 FROM episodes WHERE id=$1',[episode])).rowCount,'剧集不存在，请刷新。')
  const {rows:[row]}=await db.query(
    'SELECT revision,style,task,message,movie,sub,exported_at,exported_revision,exported_ids FROM episode_subtitles WHERE episode_id=$1',[episode])
  const {rows:videos}=await db.query(
    'SELECT s.* FROM video_subtitles s JOIN videos v ON v.id=s.video_id JOIN clips c ON c.id=v.clip_id WHERE c.episode_id=$1',[episode])
  return {style:defaults,revision:0,task:null,...row,videos}
}

async function sources(db,episode,ids) {
  check(Array.isArray(ids)&&ids.length>0&&ids.every(Number.isSafeInteger),'请先选择要处理的视频。')
  const {rows}=await db.query(
    'SELECT v.id,v.clip_id,v.file,c.position,c.title,c.dialogue,s.status,s.cues,s.ms FROM videos v JOIN clips c ON c.id=v.clip_id '+
    'LEFT JOIN video_subtitles s ON s.video_id=v.id WHERE c.episode_id=$1 AND v.id=ANY($2::int[])',[episode,ids])
  check(rows.length===ids.length && new Set(rows.map(r=>r.clip_id)).size===ids.length,'片段版本已变化，请重新打开预览。')
  const byId=new Map(rows.map(v=>[v.id,v]))
  return ids.map(id=>byId.get(id))
}

async function saveVideo(db,id,ms,cues,status) {
  const {rows}=validate(cues,defaults,ms)
  await db.query(
    'INSERT INTO video_subtitles(video_id,ms,cues,status) VALUES($1,$2,$3,$4) ON CONFLICT(video_id) DO UPDATE SET '+
    "ms=excluded.ms,cues=excluded.cues,status=excluded.status,revision=video_subtitles.revision+1,error=''",
    [id,ms,JSON.stringify(rows),status])
}

// Probe outside the transaction so a large source cannot block unrelated edits.
async function save(pool,episode,body) {
  const {style}=validate([],body.style,0)
  check(Array.isArray(body.edits)&&body.edits.every(edit=>Number.isSafeInteger(edit?.id)),'字幕修改无效。')
  const ids=body.edits.map(edit=>edit.id)
  const parts=ids.length ? await sources(pool,episode,ids) : []
  for(const part of parts) if(!part.ms) part.ms=(await probe(join(media,part.file))).ms
  await transaction(pool,async db=>{
    await writable(db,episode,body.revision)
    if(ids.length)await sources(db,episode,ids)
    for(const [i,part] of parts.entries())await saveVideo(db,part.id,part.ms,body.edits[i].cues,'edited')
    await db.query("UPDATE episode_subtitles SET style=$2, revision=revision+1, message='' WHERE episode_id=$1",[episode,style])
  })
}

async function writable(db,episode,revision) {
  await db.query('INSERT INTO episode_subtitles(episode_id,style) VALUES($1,$2) ON CONFLICT DO NOTHING',[episode,defaults])
  const {rows:[row]}=await db.query('SELECT revision,task FROM episode_subtitles WHERE episode_id=$1 FOR UPDATE',[episode])
  check(!row.task,'本集已有任务正在处理。')
  check(row.revision===revision,'其他窗口已更新字幕，请重新加载后再操作。')
}

async function submit(db,episode,{action,revision,ids,aspect='auto'}) {
  await writable(db,episode,revision)
  const parts=await sources(db,episode,ids)
  if(action==='export'){
    check(['auto','wide','tall'].includes(aspect),'请选择画幅。')
    check(parts.every(v=>v.status&&v.status!=='failed'),'请先完成整集字幕识别，或手动保存缺失片段的字幕。')
    check(parts.some(v=>v.cues.length),'没有可导出的字幕。')
  }else if(action==='retry'){
    check(ids.length===1,'请单独选择一个视频重新识别。')
  }else{
    check(action==='generate','未知的字幕操作。')
    ids=parts.filter(v=>!v.status||v.status==='failed').map(v=>v.id)
    check(ids.length,'当前队列已有字幕，可在编辑面板中单独重新识别。')
  }
  const task={id:randomUUID(),action,ids,aspect,done:0,failures:0,phase:'正在排队'}
  await db.query("UPDATE episode_subtitles SET task=$2,queued_at=now(),message='',revision=revision+1 WHERE episode_id=$1",[episode,task])
  return task
}

async function report(db,episode,task,phase) {
  task.phase=phase
  const result=await db.query("UPDATE episode_subtitles SET task=$2 WHERE episode_id=$1 AND task->>'id'=$3",[episode,task,task.id])
  check(result.rowCount,'任务已失效。')
}

function reason(error) {
  return error.message.replaceAll(media,'媒体目录').slice(-260)
}

async function generate(pool,episode,task,parts,dir) {
  // Commit a video's result and its cursor together, including empty/silent results.
  while(task.done<parts.length){
    const part=parts[task.done]
    await report(pool,episode,task,'正在识别片段 '+(task.done+1)+' / '+parts.length+' · '+part.title)
    const work=join(dir,String(task.done))
    await mkdir(work,{recursive:true})
    let result,error
    try{
      result=await recognizeVideo(part,work)
      validate(result.cues,defaults,result.ms)
    }catch(e){error=reason(e)||'识别失败'}
    await transaction(pool,async db=>{
      if(error){
        // A failed re-run must never replace a previously saved transcript.
        await db.query("INSERT INTO video_subtitles(video_id,status,error) VALUES($1,'failed',$2) "+
          'ON CONFLICT(video_id) DO UPDATE SET error=excluded.error,revision=video_subtitles.revision+1',[part.id,error])
        task.failures++
      }else await saveVideo(db,part.id,result.ms,result.cues,'recognized')
      task.done++
      await report(db,episode,task,'已处理 '+task.done+' / '+parts.length+' 个片段')
    })
    await rm(work,{recursive:true,force:true,maxRetries:3}).catch(console.error)
  }
  return task.failures ? task.failures+' 段识别失败，已保留其他结果，请在字幕面板中重试。' : '已完成 '+parts.length+' 段识别'
}

const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const discard=file=>unlink(join(media,file)).catch(error=>{if(error.code!=='ENOENT')console.error(error)})

async function publish(pool,episode,task,parts,dir) {
  const {rows:[previous]}=await pool.query('SELECT style,movie,sub FROM episode_subtitles WHERE episode_id=$1',[episode])
  const files=await exportSubtitles(parts,task.aspect,previous.style,dir,phase=>report(pool,episode,task,phase))
  const movie='subtitles-'+task.id+'.mp4',sub='subtitles-'+task.id+'.srt'
  try{
    await rename(join(dir,files.movie),join(media,movie))
    await rename(join(dir,files.sub),join(media,sub))
    const result=await pool.query("UPDATE episode_subtitles SET movie=$2,sub=$3,exported_ids=$4,exported_at=now(),"+
      "task=null,message='',revision=revision+1,exported_revision=revision+1 WHERE episode_id=$1 AND task->>'id'=$5",
      [episode,movie,sub,JSON.stringify(task.ids),task.id])
    check(result.rowCount,'任务已失效。')
  }catch(error){
    // A lost database response does not prove the update was rolled back.
    const current=await pool.query('SELECT movie FROM episode_subtitles WHERE episode_id=$1',[episode])
    if(current.rows[0]?.movie!==movie)await Promise.all([discard(movie),discard(sub)])
    throw error
  }
  if(previous.movie)await Promise.all([discard(previous.movie),discard(previous.sub)])
}

async function processTask(pool,episode,task) {
  check(uuid.test(task.id),'字幕任务编号无效。')
  const dir=join(home,'subtitle-'+task.id)
  let message
  try{
    await rm(dir,{recursive:true,force:true,maxRetries:3})
    await mkdir(dir)
    const parts=await sources(pool,episode,task.ids)
    if(task.action==='export')return await publish(pool,episode,task,parts,dir)
    message=await generate(pool,episode,task,parts,dir)
  }catch(error){
    message='处理失败：'+reason(error)
  }finally{
    await rm(dir,{recursive:true,force:true,maxRetries:3}).catch(console.error)
  }
  await pool.query("UPDATE episode_subtitles SET task=null,message=$2,revision=revision+1 WHERE episode_id=$1 AND task->>'id'=$3",
    [episode,message,task.id])
}

export async function mountSubtitles(app,pool) {
  const run=(episode,task)=>enqueueMedia(app,()=>processTask(pool,episode,task))
  const pending=await pool.query('SELECT episode_id,task FROM episode_subtitles WHERE task IS NOT NULL ORDER BY queued_at')
  for(const row of pending.rows)run(row.episode_id,row.task)

  const router=Router()
  router.get('/:episode',async(req,res)=>{
    const episode=Number(req.params.episode)
    check(Number.isSafeInteger(episode)&&episode>0,'剧集编号无效。')
    const state=await transaction(pool,db=>readState(db,episode))
    res.set('Cache-Control','no-store').json(state)
  })
  router.post('/:episode',async(req,res)=>{
    const episode=Number(req.params.episode)
    check(Number.isSafeInteger(episode)&&episode>0,'剧集编号无效。')
    check(req.body&&typeof req.body.action==='string','字幕操作无效。')
    if(req.body.action==='save')await save(pool,episode,req.body)
    else{
      const task=await transaction(pool,db=>submit(db,episode,req.body))
      run(episode,task)
    }
    res.json({ok:true})
  })
  router.use((error,req,res,next)=>res.status(400).json({error:error.code==='23503'?'剧集或视频不存在。':error.message}))
  app.use('/api/subtitles',router)
}
