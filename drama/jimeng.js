import { Router } from 'express'
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { media, transaction } from './database.js'
import { generationAspect, references } from './references.js'
import { mountReturns } from './jimengReturns.js'

const digest = value => createHash('sha256').update(value).digest('hex')
const key = () => randomBytes(32).toString('hex')

async function fingerprint(item) {
  if (!item.file) return
  if (basename(item.file) !== item.file) throw Error('图片文件名无效。')
  const hash = createHash('sha256')
  for await (const bytes of createReadStream(join(media, item.file))) hash.update(bytes)
  item.digest = hash.digest('hex')
  const suffix = 'DV' + digest(item.id + ':' + item.digest).slice(0,10)
  item.remoteName = (item.assetName.replace(/[^\p{L}\p{N}]/gu,'').slice(0,8) || '素材') + suffix
}

function revision(row, items) {
  const assets = items.map(v=>[v.id,v.file,v.name,v.assetName,v.kind])
  return digest(JSON.stringify([row.id,row.episode_id,row.position,row.title,row.prompt,Number(row.seconds),row.aspect,assets]))
}

async function catalog(pool, episodeId) {
  const {rows} = await pool.query(`
    SELECT s.id AS script_id,s.name,e.id AS episode_id,e.number,e.title AS episode_title,e.generation_aspect,
           c.id,c.position,c.title,c.seconds,c.status,c.prompt,
           COALESCE((
             SELECT json_agg(json_build_object('id',v.id,'file',v.file,'name',v.name,'assetName',a.name,'kind',a.kind))
             FROM clip_assets ca JOIN versions v ON v.id=ca.version_id JOIN assets a ON a.id=v.asset_id
             JOIN episode_assets ea ON ea.version_id=v.id AND ea.episode_id=e.id WHERE ca.clip_id=c.id
           ),'[]') AS assets
    FROM scripts s LEFT JOIN episodes e ON e.script_id=s.id LEFT JOIN clips c ON c.episode_id=e.id
    WHERE ($1::int IS NULL OR e.id=$1)
    ORDER BY s.id,e.number,c.position`,[episodeId ?? null])
  const scripts = new Map()
  const episodes = new Map()
  for (const row of rows) {
    if (!scripts.has(row.script_id)) scripts.set(row.script_id,{id:row.script_id,name:row.name,episodes:[]})
    if (!row.episode_id) continue
    if (!episodes.has(row.episode_id)) {
      const episode = {id:row.episode_id,number:row.number,title:row.episode_title,generation_aspect:row.generation_aspect,clips:[]}
      episodes.set(episode.id,episode)
      scripts.get(row.script_id).episodes.push(episode)
    }
    if (row.id) episodes.get(row.episode_id).clips.push(row)
  }
  for (const episode of episodes.values()) {
    const aspect = generationAspect(episode,episode.clips)
    episode.clips = episode.clips.map(row=>{
      const {id,position,title,seconds,status,prompt} = row
      const {items,count,issues} = references(row.assets,prompt)
      return {id,position,title,status,seconds:Number(seconds),aspect,count,preview:prompt.trim().slice(0,180),
        ...(episodeId ? {prompt} : {}),
        issue:prompt.trim() ? issues[0] : '请先在片场填写提示词。', revision:revision({...row,aspect},items)}
    })
  }
  return [...scripts.values()]
}

async function manifest(pool, type, id) {
  const clip = type === 'clip'
  const result = await transaction(pool, async db => {
    const query = clip
      ? 'SELECT c.id,c.episode_id,c.position,c.title,c.prompt,c.seconds,e.generation_aspect FROM clips c JOIN episodes e ON e.id=c.episode_id WHERE c.id=$1'
      : 'SELECT id,id AS episode_id,number,title FROM episodes WHERE id=$1'
    const row = (await db.query(query,[id])).rows[0]
    if (!row) throw Error('找不到对应的剧集或片段。')
    if (clip) {
      const prompts = row.generation_aspect ? [] : (await db.query('SELECT prompt FROM clips WHERE episode_id=$1',[row.episode_id])).rows
      row.aspect = generationAspect(row,prompts)
      row.seconds = Number(row.seconds)
    }
    const filter = clip ? 'JOIN clip_assets ca ON ca.version_id=v.id AND ca.clip_id=$2' : ''
    const versions = await db.query('SELECT v.id,v.file,v.name,a.name AS "assetName",a.kind FROM episode_assets ea JOIN versions v ON ea.version_id=v.id JOIN assets a ON a.id=v.asset_id ' + filter + ' WHERE ea.episode_id=$1',clip ? [row.episode_id,id] : [id])
    return { row, ...references(versions.rows,row.prompt || '') }
  })
  if (clip ? !result.row.prompt || result.issues.length : !result.count) throw Error(result.issues[0] || '没有可引用的图片或提示词。')
  for (const item of result.items) {
    try { await fingerprint(item) }
    catch { item.error = '图片缺失或无法读取' }
  }
  return result
}

export function jimeng(pool) {
  const router = Router()
  const tasks = new Map()
  router.use((req,res,next) => {
    res.set('Cache-Control','no-store')
    next()
  })
  router.post('/panel/catalog', async (req,res) => {
    res.json({scripts:await catalog(pool)})
  })
  mountReturns(router,pool,async (db,episodeId)=>{
    const episode=(await catalog(db,episodeId))[0]?.episodes[0]
    if (!episode) throw Error('剧集已删除，请刷新片场。')
    return episode.clips
  })
  router.post(['/prepare/:type/:id','/panel/clip/:id'], async (req,res) => {
    const {type='clip',id} = req.params
    if (!['clip','episode'].includes(type) || !/^[1-9]\d*$/.test(id)) throw Error('请求无效。')
    const {items,row,text} = await manifest(pool,type,Number(id))
    if (!req.params.type) {
      if (revision(row,items) !== req.body.revision) throw Error('片段或素材已更新，请刷新面板后再插入。')
    } else if (type === 'clip' && text !== req.body.text) throw Error('提示词或素材已更新，请刷新片段。')
    const token = key()
    const expires = Date.now() + (type === 'clip' ? 5 : 30) * 60000
    tasks.set(token,{type,items,row,expires})
    setTimeout(() => tasks.delete(token),expires-Date.now()).unref()
    res.json({token,expires})
  })

  router.post('/task/:action', async (req,res) => {
    const token = req.get('Authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1]
    const task = tasks.get(token)
    if (!task || Date.now() >= task.expires) return res.status(403).json({error:'任务已过期，请重新操作。'})
    const {account,id} = req.body
    const {action} = req.params
    if (typeof account !== 'string' || !/^[a-f0-9]{64}$/.test(account)) throw Error('请确认即梦个人账号。')
    if (action === 'open') {
      if (task.account) throw Error('此任务已使用，请重新操作。')
      task.account = account
      const saved = await pool.query('SELECT version_id,digest,state,remote_name FROM jimeng_subjects WHERE account=$1 AND version_id=ANY($2::int[])',[account,task.items.map(item=>item.id)])
      const items = task.items.map(({file,...item}) => {
        const match = saved.rows.find(row=>row.version_id===item.id && row.digest===item.digest)
        return match ? {...item,state:match.state,remoteName:match.remote_name} : item
      })
      return res.json({items,row:task.row,type:task.type})
    }
    if (task.account !== account) throw Error('账号已切换，请重新操作。')
    const item = task.items.find(v => v.id === id && v.digest)
    if (!item) throw Error('图片不在当前任务内。')
    if (action === 'image') {
      const file = await pool.query('SELECT file FROM versions WHERE id=$1',[id])
      if (file.rows[0]?.file !== item.file) throw Error('参考图已更换，请重新操作。')
      res.set('X-Content-Type-Options','nosniff')
      // Express sendFile serves GET/HEAD only. This endpoint uses an authenticated POST.
      res.type(extname(item.file))
      return pipeline(createReadStream(join(media,item.file)),res)
    }
    if (task.type !== 'episode') throw Error('当前任务只能读取片段素材。')
    const args = [account,id,item.digest,item.remoteName]
    if (action === 'reserve') {
      const result = await pool.query("INSERT INTO jimeng_subjects(account,version_id,digest,remote_name,state) VALUES($1,$2,$3,$4,'pending') ON CONFLICT DO NOTHING",args)
      if (!result.rowCount) throw Error('已有上传记录，请先核对远端主体。')
    } else if (action === 'saved') {
      await pool.query("INSERT INTO jimeng_subjects(account,version_id,digest,remote_name,state) VALUES($1,$2,$3,$4,'saved') ON CONFLICT(account,version_id,digest) DO UPDATE SET state='saved',remote_name=EXCLUDED.remote_name",args)
    } else throw Error('未知操作。')
    res.json({ok:true})
  })
  return router
}
