import { Router } from 'express'
import multer from 'multer'
import { randomUUID } from 'node:crypto'
import { extname, join } from 'node:path'
import { unlink } from 'node:fs/promises'
import { media, transaction } from './database.js'
import { jimeng } from './jimeng.js'

const fields = {
  scripts: ['name', 'summary', 'body'],
  episodes: ['number', 'title', 'summary', 'generation_aspect'],
  clips: ['title', 'seconds', 'prompt', 'dialogue', 'sound', 'reference', 'status'],
  shots: ['seconds', 'description', 'framing', 'movement'],
  assets: ['kind', 'name', 'description'],
  versions: ['name']
}
const parents = { episodes:'script_id', clips:'episode_id', shots:'clip_id', assets:'script_id', versions:'asset_id' }
const tables = [...Object.keys(fields), 'episode_assets', 'clip_assets', 'videos']
const filters = {
  scripts: 'TRUE', episodes: 'script_id=$1', clips: 'episode_id IN (SELECT id FROM episodes WHERE script_id=$1)',
  shots: 'clip_id IN (SELECT id FROM clips WHERE episode_id IN (SELECT id FROM episodes WHERE script_id=$1))',
  assets: 'script_id=$1', versions: 'asset_id IN (SELECT id FROM assets WHERE script_id=$1)',
  episode_assets: 'episode_id IN (SELECT id FROM episodes WHERE script_id=$1)',
  clip_assets: 'clip_id IN (SELECT id FROM clips WHERE episode_id IN (SELECT id FROM episodes WHERE script_id=$1))'
}
filters.videos = filters.shots
const images = ['.jpg','.jpeg','.png','.webp','.gif']
const movies = ['.mp4','.webm','.mov','.m4v']
const upload = multer({
  storage: multer.diskStorage({
    destination: media,
    filename: (req, file, done) => done(null, randomUUID() + extname(file.originalname).toLowerCase())
  }),
  fileFilter(req, file, done) {
    const allowed = req.params.table === 'videos' ? movies : images
    done(allowed.includes(extname(file.originalname).toLowerCase()) ? null : new Error('请选择支持的图片或视频格式。'), true)
  },
  limits: { files: 1, fileSize: 1024 ** 3, fieldSize: 8 * 1024 ** 2 }
})
function ensure(condition, message) {
  if (!condition) throw new Error(message)
}
async function state(db, script) {
  const result = {}
  for (const table of tables) {
    const order = table === 'episodes' ? 'number' : ['clips','shots'].includes(table) ? 'position' :
      table.endsWith('_assets') ? 'version_id' : 'id'
    const args = table === 'scripts' ? [] : [script]
    result[table] = (await db.query('SELECT * FROM ' + table + ' WHERE ' + filters[table] + ' ORDER BY ' + order, args)).rows
  }
  return result
}

async function save(db, table, id, body, file, discarded) {
  const columns = fields[table].filter(key=>key!=='generation_aspect' || Object.hasOwn(body,key))
  if (!id && parents[table]) columns.push(parents[table])
  if (table === 'versions' && file) {
    columns.push('file')
    body.file = file.filename
  }
  const values = columns.map(key => {
    const value = body[key]
    if (key === 'seconds' || key === 'number' || key.endsWith('_id')) {
      const num = Number(value)
      ensure(num > 0 && Number.isFinite(num) && (key === 'seconds' ? num <= 9999999 && num === Number(num.toFixed(2)) : Number.isSafeInteger(num)), '请检查时长、集号或所属项目。')
      return num
    }
    const text = String(value ?? '').trim()
    if (['title','name','status','kind'].includes(key)) ensure(text, '请填写名称、标题和必填项。')
    return text
  })
  if (id) {
    if (table === 'versions' && file) {
      const previous = await db.query('SELECT file FROM versions WHERE id=$1', [id])
      if (previous.rows[0]?.file) discarded.push(previous.rows[0].file)
    }
    const assignments = columns.map((key, i) => key + '=$' + (i+1)).join(',')
    const result = await db.query('UPDATE ' + table + ' SET ' + assignments + ' WHERE id=$' + (values.length+1), [...values,id])
    ensure(result.rowCount, '该条目已删除，请刷新。')
    return id
  }
  if (table === 'clips' || table === 'shots') {
    const parent = parents[table]
    const next = await db.query('SELECT coalesce(max(position),0)+1 AS pos FROM ' + table + ' WHERE ' + parent + '=$1', [body[parent]])
    columns.push('position')
    values.push(next.rows[0].pos)
  }
  const params = values.map((_, i) => '$' + (i+1)).join(',')
  const result = await db.query('INSERT INTO ' + table + '(' + columns.join(',') + ') VALUES(' + params + ') RETURNING id', values)
  const created = result.rows[0].id
  if (table === 'clips') await db.query('INSERT INTO shots(clip_id,position,seconds) VALUES($1,1,$2)', [created,body.seconds])
  if (table === 'assets') {
    await db.query('INSERT INTO versions(asset_id,name,file) VALUES($1,$2,$3)', [created,body.version?.trim() || '默认',file?.filename])
  }
  return created
}

async function associate(db, table, id, versions) {
  ensure(Array.isArray(versions) && versions.every(v => Number.isInteger(v) && v > 0), '请选择有效的素材版本。')
  const episode = table === 'episodes'
  const links = episode ? 'episode_assets' : 'clip_assets'
  const key = episode ? 'episode_id' : 'clip_id'
  const allowed = episode
    ? 'SELECT v.id FROM versions v JOIN assets a ON a.id=v.asset_id JOIN episodes e ON e.script_id=a.script_id WHERE e.id=$1'
    : 'SELECT ea.version_id FROM episode_assets ea JOIN clips c ON c.episode_id=ea.episode_id WHERE c.id=$1'
  const check = await db.query(allowed, [id])
  const valid = new Set(check.rows.map(row => row.id ?? row.version_id))
  ensure(versions.every(v => valid.has(v)), '只能选择当前范围内的素材。')
  if (episode) {
    const used = await db.query('SELECT 1 FROM clip_assets ca JOIN clips c ON c.id=ca.clip_id WHERE c.episode_id=$1 AND NOT (ca.version_id=ANY($2::int[]))', [id,versions])
    ensure(!used.rowCount, '该素材仍被片段使用，请先在片段中解除关联。')
  }
  await db.query('DELETE FROM ' + links + ' WHERE ' + key + '=$1', [id])
  await db.query('INSERT INTO ' + links + ' SELECT $1,unnest($2::int[])', [id,versions])
}

async function remove(db, table, id, discarded) {
  if (['scripts','episodes','clips','videos'].includes(table)) {
    const scope={
      scripts:'SELECT id FROM episodes WHERE script_id=$1', episodes:'SELECT $1::int',
      clips:'SELECT episode_id FROM clips WHERE id=$1',
      videos:'SELECT c.episode_id FROM clips c JOIN videos v ON v.clip_id=c.id WHERE v.id=$1'
    }[table]
    const {rows}=await db.query('SELECT task,movie,sub FROM episode_subtitles WHERE episode_id IN ('+scope+')',[id])
    ensure(!rows.some(row=>row.task),'请等智能字幕任务结束后再删除。')
    if (table==='scripts'||table==='episodes') {
      for(const {movie,sub} of rows) if(movie)discarded.push(movie,sub)
    }
  }
  if (table === 'shots') {
    const count = await db.query('SELECT count(*) FROM shots WHERE clip_id=(SELECT clip_id FROM shots WHERE id=$1)', [id])
    ensure(Number(count.rows[0].count) > 1, '每段至少保留一个分镜。')
  }
  if (table === 'assets' || table === 'versions') {
    const key = table === 'assets' ? 'asset_id' : 'id'
    const references = await db.query('SELECT 1 FROM episode_assets ea JOIN versions v ON v.id=ea.version_id WHERE v.' + key + '=$1', [id])
    ensure(!references.rowCount, '该素材仍被剧集引用，请先解除关联。')
  }
  if (table === 'scripts' || table === 'episodes') {
    const scope = table === 'episodes' ? 'episode_id=$1' : 'episode_id IN (SELECT id FROM episodes WHERE script_id=$1)'
    const cuts = (await db.query('SELECT phase,base,movie,sub FROM episode_cuts WHERE '+scope,[id])).rows
    ensure(!cuts.some(c=>c.phase), '请等成片任务结束后再删除。')
    for (const file of new Set(cuts.flatMap(c=>[c.base,c.movie,c.sub]))) if (file) discarded.push(file)
  }
  const files = {
    videos:'SELECT file FROM videos WHERE id=$1',
    clips:'SELECT file FROM videos WHERE clip_id=$1',
    episodes:'SELECT file FROM videos WHERE clip_id IN (SELECT id FROM clips WHERE episode_id=$1)',
    assets:'SELECT file FROM versions WHERE asset_id=$1',
    versions:'SELECT file FROM versions WHERE id=$1',
    scripts:'SELECT file FROM versions WHERE asset_id IN (SELECT id FROM assets WHERE script_id=$1) UNION ALL SELECT file FROM videos WHERE clip_id IN (SELECT id FROM clips WHERE episode_id IN (SELECT id FROM episodes WHERE script_id=$1))'
  }
  if (files[table]) {
    const result = await db.query(files[table], [id])
    discarded.push(...result.rows.map(row => row.file).filter(Boolean))
  }
  const result = await db.query('DELETE FROM ' + table + ' WHERE id=$1 RETURNING *', [id])
  ensure(result.rowCount, '条目不存在。')
  if (table === 'clips' || table === 'shots') {
    const parent = parents[table]
    const row = result.rows[0]
    await db.query('UPDATE ' + table + ' SET position=position-1 WHERE ' + parent + '=$1 AND position>$2', [row[parent],row.position])
  }
}

async function move(db, table, id, direction) {
  const parent = parents[table]
  ensure(['clips','shots'].includes(table) && [1,-1].includes(direction), '无法调整顺序。')
  const result = await db.query('SELECT * FROM ' + table + ' WHERE id=$1', [id])
  const row = result.rows[0]
  ensure(row, '条目不存在。')
  const other = row.position + direction
  const changed = await db.query('UPDATE ' + table + ' SET position=CASE WHEN position=$1 THEN $2 ELSE $1 END WHERE ' + parent + '=$3 AND position IN ($1,$2)', [row.position,other,row[parent]])
  ensure(changed.rowCount === 2, '已到列表边界。')
}

export function api(pool) {
  const router = Router()
  router.use('/jimeng', jimeng(pool))
  router.get('/state', async (req, res) => {
    const script = Number(req.query.script || 0)
    ensure(Number.isSafeInteger(script), '剧本编号错误。')
    res.json(await transaction(pool, db => state(db, script)))
  })
  router.post('/:table/:id', upload.single('file'), async (req, res) => {
    const {table} = req.params
    const id = Number(req.params.id)
    const body = req.body
    const discarded = []
    let created
    try {
      ensure(Object.hasOwn(fields,table) || table === 'videos', '未知类型。')
      ensure(Number.isSafeInteger(id) && id >= 0, '编号不正确。')
      ensure(!req.file || ['videos','assets','versions'].includes(table), '此处无法上传文件。')
      created = await transaction(pool, async db => {
        if (body.action === 'delete' && id) return remove(db,table,id,discarded)
        if (body.action === 'move') return move(db,table,id,body.direction)
        if (body.action === 'associate' && ['clips','episodes'].includes(table)) return associate(db,table,id,body.versions)
        if (table === 'videos') {
          if (body.action === 'select') {
            const row = await db.query('SELECT clip_id FROM videos WHERE id=$1', [id])
            ensure(row.rowCount, '视频不存在。')
            await db.query('UPDATE videos SET selected=false WHERE clip_id=$1', [row.rows[0].clip_id])
            await db.query('UPDATE videos SET selected=true WHERE id=$1', [id])
            return
          }
          ensure(!id && req.file, '请选择视频。')
          const name = Buffer.from(req.file.originalname,'latin1').toString('utf8')
          await db.query('INSERT INTO videos(clip_id,name,file) VALUES($1,$2,$3)', [body.clip_id,name,req.file.filename])
          return
        }
        return save(db,table,id,body,req.file,discarded)
      })
    } catch (error) {
      if (req.file) await unlink(req.file.path).catch(console.error)
      throw error
    }
    for (const file of discarded) await unlink(join(media,file)).catch(console.error)
    res.json({id:created})
  })
  router.use((error,req,res,next) => {
    const messages = {
      '23505':'同一范围内的集号、资产名称或版本名称不能重复。',
      '23514':'请检查必填项和数值。','23503':'关联的条目不存在，请刷新。',
      'LIMIT_FILE_SIZE':'文件不能超过 1 GB。'
    }
    res.status(400).json({error:messages[error.code] || error.message})
  })
  return router
}
