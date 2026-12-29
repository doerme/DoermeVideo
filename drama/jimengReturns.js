import multer from 'multer'
import {createHash,randomUUID} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {mkdir,open,rename,stat,unlink} from 'node:fs/promises'
import {join} from 'node:path'
import {home,media,transaction} from './database.js'
import {paths,run} from './captions.js'

// Stage outside the public /media tree. The browser never supplies a path or URL.
const incoming=join(home,'jimeng-incoming')
const upload=multer({
  storage:multer.diskStorage({
    destination(req,file,done){mkdir(incoming,{recursive:true}).then(()=>done(null,incoming),done)},
    filename(req,file,done){done(null,randomUUID())}
  }),
  limits:{files:1,fields:6,fileSize:1024**3,fieldSize:256}
}).single('file')
const id=value=>{
  if(!/^[1-9]\d{0,9}$/.test(String(value)) || +value>2147483647) throw Error('剧集或片段编号无效。')
  return +value
}
const hex=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value)
async function sha(file){
  const h=createHash('sha256')
  for await (const chunk of createReadStream(file)) h.update(chunk)
  return h.digest('hex')
}
async function inspect(file){
  const head=Buffer.alloc(12)
  const fd=await open(file,'r')
  try{await fd.read(head)}finally{await fd.close()}
  const mov=head.toString('ascii',4,8)==='ftyp'
  if(!mov && head.readUInt32BE()!==0x1a45dfa3) throw Error('导出内容不是支持的视频文件。')
  // Only allow self-contained video containers, not playlists or remote resources.
  const output=await run(paths.ffprobe,['-v','error','-protocol_whitelist','file',
    '-f',mov?'mov':'matroska','-show_streams','-show_format','-of','json',file],incoming,'',30000)
    .catch(()=>{throw Error('导出视频损坏或无法读取，请重新下载。')})
  const info=JSON.parse(output)
  const video=info.streams.find(s=>s.codec_type==='video' && !s.disposition?.attached_pic && s.width && s.height)
  if(!video || !(Number(video.duration || info.format.duration)>0)) throw Error('未找到有效视频画面或时长。')
  return mov?'.mp4':'.webm'
}

async function existing(db,clipId,sourceKey,digest,size){
  const source=(await db.query('SELECT v.id,v.clip_id FROM jimeng_video_returns r JOIN videos v ON v.id=r.video_id WHERE r.source_key=$1',[sourceKey])).rows[0]
  if(source){
    if(source.clip_id!==clipId) throw Error('该成片已关联其他片段，请刷新并核对。')
    return source.id
  }
  const {rows}=await db.query('SELECT v.id,v.file,r.digest FROM videos v LEFT JOIN jimeng_video_returns r ON r.video_id=v.id WHERE v.clip_id=$1',[clipId])
  for(const row of rows){
    if(row.digest===digest) return row.id
    if(row.digest) continue
    // Legacy manual uploads have no stored fingerprint. Hash only same-size candidates.
    const path=join(media,row.file)
    const meta=await stat(path).catch(error=>{if(error.code!=='ENOENT') throw error})
    if(meta?.size===size && await sha(path)===digest) return row.id
  }
}

export function mountReturns(router,pool,clipsFor){
  router.post('/panel/returns/plan',async(req,res)=>{
    const episodeId=id(req.body?.episodeId)
    const clips=await clipsFor(pool,episodeId)
    const {rows:imported}=await pool.query('SELECT r.source_key AS "sourceKey",v.clip_id AS "clipId",v.id AS "videoId" FROM jimeng_video_returns r JOIN videos v ON v.id=r.video_id JOIN clips c ON c.id=v.clip_id WHERE c.episode_id=$1',[episodeId])
    res.json({episodeId,clips,imported})
  })
  router.post('/panel/returns/import',upload,async(req,res)=>{
    if(!req.file) throw Error('请提供即梦导出视频。')
    let clean=req.file.path
    try{
      const {revision,sourceKey,watermark}=req.body
      const episodeId=id(req.body.episodeId),clipId=id(req.body.clipId)
      if(!hex(sourceKey)||!hex(revision)||watermark!=='confirmed') throw Error('缺少来源、片段版本或水印检查结果。')
      const suffix=await inspect(clean)
      const digest=await sha(clean)
      const result=await transaction(pool,async db=>{
        const clip=(await clipsFor(db,episodeId)).find(c=>c.id===clipId)
        if(!clip || clip.revision!==revision) throw Error('片段或素材已变化，请重新扫描。')
        const previous=await existing(db,clipId,sourceKey,digest,req.file.size)
        let videoId=previous
        if(!previous){
          const file=randomUUID()+suffix
          const name='即梦 · '+String(clip.position).padStart(2,'0')+' '+clip.title+' · '+sourceKey.slice(0,8)+suffix
          const saved=await db.query('INSERT INTO videos(clip_id,name,file) VALUES($1,$2,$3) RETURNING id',[clipId,name,file])
          videoId=saved.rows[0].id
          await rename(clean,join(media,file))
          clean=join(media,file)
        }
        await db.query('INSERT INTO jimeng_video_returns(source_key,digest,video_id) VALUES($1,$2,$3) ON CONFLICT(source_key) DO NOTHING',[sourceKey,digest,videoId])
        return {videoId,clipId,duplicate:!!previous}
      })
      if(!result.duplicate) clean=null
      res.json(result)
    }finally{
      if(clean) await unlink(clean).catch(error=>{if(error.code!=='ENOENT') console.error(error)})
    }
  })
}
