import {Router} from 'express'
import {join} from 'node:path'
import {mkdtemp,rename,rm,unlink} from 'node:fs/promises'
import {media,home,transaction} from './database.js'
import {defaults,validate,proofread} from './captions.js'
import {combine,recognize,render} from './render.js'

function check(ok,message){
  if(!ok) throw Error(message)
}
const waiting='正在等待处理'
const resultFields=['parts','base','width','height','ms','cues','proof','suggestions','sub','movie','phase','message']
const jsonFields=['parts','cues','suggestions']

async function update(pool,id,values){
  const keys=Object.keys(values)
  check(keys.every(key=>resultFields.includes(key)),'成片字段无效')
  const assignments=keys.map((key,i)=>key+'=$'+(i+2))
  const args=keys.map(k=>jsonFields.includes(k)?JSON.stringify(values[k]):values[k])
  const result=await pool.query('UPDATE episode_cuts SET revision=revision+1,'+assignments.join(',')+' WHERE id=$1',[id,...args])
  check(result.rowCount,'成片已删除')
}

async function processCut(pool,cut,action){
  const id=cut.id
  const report=phase=>update(pool,id,{phase})
  const work=await mkdtemp(join(home,'work-'))
  const persist=async(files,data)=>{
    const moved=[]
    try{
      for(const name of files){
        await rename(join(work,name),join(media,name))
        moved.push(name)
      }
      await update(pool,id,data)
    } catch(err){
      for(const name of moved)await unlink(join(media,name)).catch(console.error)
      throw err
    }
  }
  try{
    if(action==='export'){
      await report('正在烧录字幕')
      const files=await render(cut,work)
      await persist([files.movie,files.sub],{...files,phase:''})
      return
    }
    if(action==='merge'){
      const info=await combine(cut.parts,cut.aspect,work,report)
      await persist([info.base],info)
      cut={...cut,...info}
    }
    if(action!=='proof'){
      await report('正在提取音轨')
      const cues=await recognize(cut.base,cut.parts,work,report)
      cut.cues=validate(cues,cut.style,cut.ms).rows
      await update(pool,id,{cues:cut.cues,proof:'初稿'})
    }
    if(!cut.cues.length){
      await update(pool,id,{phase:'',message:'未识别到对白，可手动添加字幕或导出无字幕视频。'})
      return
    }
    await report('Codex 正在校对字幕')
    try {
      const checked=await proofread(cut.cues,work)
      const review=action==='proof'&&checked.some((c,i)=>c.text!==cut.cues[i].text)
      await update(pool,id,{phase:'',proof:review?'待采纳':'已校对',suggestions:review?checked:null,
        cues:review?cut.cues:checked})
    } catch(error){
      console.warn('Codex 校对失败：',error.name)
      await update(pool,id,{phase:'',proof:'未完成',message:'Codex 校对未完成，已保留本机字幕。请检查网络和 Codex 登录状态，可重试或手动修改。'})
    }
  } finally {
    await rm(work,{recursive:true,force:true,maxRetries:3}).catch(console.error)
  }
}

async function createMerge(db,episode,body){
  check(['auto','wide','tall'].includes(body.aspect),'请选择画幅')
  const ids=body.ids
  check(Array.isArray(ids)&&ids.length&&ids.every(Number.isSafeInteger),'请至少选取一条片段视频')
  const {rows}=await db.query(
    'SELECT c.id AS clip,c.title,c.position,v.name,v.id AS video,v.file FROM clips c JOIN videos v ON v.clip_id=c.id WHERE c.episode_id=$1 AND v.id=ANY($2::int[]) ORDER BY c.position',
    [episode,ids])
  check(rows.length===ids.length&&new Set(rows.map(v=>v.clip)).size===ids.length,'每个片段只能使用本集的一个视频版本，请刷新检查。')
  return (await db.query('INSERT INTO episode_cuts(episode_id,aspect,parts,style,phase) VALUES($1,$2,$3,$4,$5) RETURNING *',
    [episode,body.aspect,JSON.stringify(rows),defaults,waiting])).rows[0]
}

async function modify(db,episode,body,discard){
  const {action,id,revision}=body
  const cut=(await db.query('SELECT * FROM episode_cuts WHERE episode_id=$1 AND id=$2 FOR UPDATE',[episode,id])).rows[0]
  check(cut,'版本不存在，请刷新。')
  check(!cut.phase,'当前任务正在处理。')
  check(cut.revision===revision,'版本已更新，请刷新后重试。')
  if(action==='delete'){
    await db.query('DELETE FROM episode_cuts WHERE id=$1',[id])
    discard.push(cut.movie,cut.sub)
    if(cut.base&&!(await db.query('SELECT 1 FROM episode_cuts WHERE base=$1',[cut.base])).rowCount)discard.push(cut.base)
    return
  }
  if(action==='retry'){
    check(!cut.base,'合并已完成')
    await update(db,id,{phase:waiting,message:''})
    return cut
  }
  check(cut.base,'请先完成视频合并。')
  const {rows,style}=validate(body.cues,body.style,cut.ms)
  if(action==='export'){
    const proof=JSON.stringify(cut.cues.map(c=>c.text))===JSON.stringify(rows.map(c=>c.text))?cut.proof:'已编辑'
    return (await db.query(
      'INSERT INTO episode_cuts(episode_id,phase,aspect,parts,base,width,height,ms,cues,style,proof) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *',
      [episode,waiting,cut.aspect,JSON.stringify(cut.parts),cut.base,cut.width,cut.height,cut.ms,JSON.stringify(rows),style,proof])).rows[0]
  }
  check(!cut.movie,'请从已导出的版本新建草稿')
  check(['proof','save','transcribe'].includes(action),'未知操作')
  if(action==='proof')check(rows.length,'请先添加字幕。')
  if(action==='transcribe')check(!cut.cues.length&&!rows.length,'已有字幕，请保留当前草稿。')
  return (await db.query(
    'UPDATE episode_cuts SET revision=revision+1,cues=$2,style=$3,suggestions=null,phase=$4,message=$5,proof=$6 WHERE id=$1 RETURNING *',
    [id,JSON.stringify(rows),style,action==='save'?'':waiting,action==='save'?cut.message:'',
      action==='save'&&cut.suggestions?(JSON.stringify(rows)===JSON.stringify(cut.suggestions)?'已校对':'已编辑'):
        action==='save'&&JSON.stringify(cut.cues.map(c=>c.text))!==JSON.stringify(rows.map(c=>c.text))?'已编辑':cut.proof])).rows[0]
}

// Both workflows share one CPU-intensive lane in the studio process.
export function enqueueMedia(app,work){
  app.locals.cutJobs=(app.locals.cutJobs||0)+1
  app.locals.mediaQueue=(app.locals.mediaQueue||Promise.resolve()).then(work)
    .catch(console.error).finally(()=>{app.locals.cutJobs--})
}

export async function mountCuts(app,pool){
  await pool.query("UPDATE episode_cuts SET revision=revision+1,phase='', message='任务中断，已保留已保存的内容，请重试。' WHERE phase<>''")
  const router=Router()
  router.get('/:episode',async(req,res)=>{
    const result=await pool.query('SELECT * FROM episode_cuts WHERE episode_id=$1 ORDER BY id DESC',[req.params.episode])
    res.set('Cache-Control','no-store').json(result.rows)
  })
  router.post('/:episode',async(req,res)=>{
    const episode=Number(req.params.episode)
    const {action}=req.body
    const discard=[]
    const cut=await transaction(pool,async db=>{
      if(action==='merge')return createMerge(db,episode,req.body)
      return modify(db,episode,req.body,discard)
    })
    for(const file of discard.filter(Boolean))await unlink(join(media,file)).catch(console.error)
    if(cut?.phase){
      enqueueMedia(app,()=>processCut(pool,cut,action==='retry'?'merge':action)
        .catch(error=>update(pool,cut.id,{phase:'',message:'处理失败：'+error.message.slice(-420)})))
    }
    res.json({id:cut?.id})
  })
  router.use((error,req,res,next)=>res.status(400).json({error:error.message}))
  app.use('/api/cuts',router)
}
