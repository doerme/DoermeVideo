import pg from 'pg'
import {resolve,join,basename} from 'node:path'
import {mkdirSync,readFileSync,existsSync,copyFileSync} from 'node:fs'
export const home=resolve(process.env.DRAMA_DATA||'/data')
export const media=join(home,'media')
export const secrets=resolve(process.env.STUDIO_SECRETS||'.')
export async function transaction(pool, work) {
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    await db.query('SELECT pg_advisory_xact_lock(715308)')
    const result = await work(db)
    await db.query('COMMIT')
    return result
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  } finally {
    db.release()
  }
}
async function restore(db,folder) {
  await db.query('CREATE TABLE IF NOT EXISTS nas_install (installed_at timestamptz DEFAULT now())')
  if((await db.query('SELECT 1 FROM nas_install LIMIT 1')).rowCount)return
  if(process.env.STUDIO_EXISTING==='1')throw Error('未找到原有片场安装记录，已停止启动。请核对数据库卷。')
  if((await db.query('SELECT 1 FROM scripts LIMIT 1')).rowCount) throw Error('目标库已有项目，停止首次导入')
  const data=JSON.parse(readFileSync(join(folder,'data.json'),'utf8'))
  const tables=['imports','scripts','episodes','clips','shots','assets','versions','episode_assets','clip_assets','jimeng_subjects','videos','episode_cuts']
  for(const table of tables) {
    const rows=data[table]
    if (!rows.length) continue
    await db.query('INSERT INTO '+table+' OVERRIDING SYSTEM VALUE SELECT * FROM jsonb_populate_recordset(NULL::'+table+',$1::jsonb)',[JSON.stringify(rows)])
    if(Object.hasOwn(rows[0],'id')) {
      await db.query("SELECT setval(pg_get_serial_sequence($1,'id'),max(id)) FROM "+table,[table])
    }
  }
  const files=[...data.versions,...data.videos].map(v=>v.file).concat(data.episode_cuts.flatMap(c=>[c.base,c.movie,c.sub]))
  for (const file of new Set(files.filter(Boolean))) {
    if (basename(file)!==file || file.includes('..')) throw Error('非法文件名')
    copyFileSync(join(folder,'media',file),join(media,file))
  }
  await db.query('INSERT INTO nas_install DEFAULT VALUES')
  console.log('导入完成',data.scripts.length,'个剧本',data.clips.length,'个片段')
}
export async function startDatabase() {
  mkdirSync(media,{recursive:true})
  const pool=new pg.Pool({host:process.env.PGHOST||'db',port:Number(process.env.PGPORT||5432),
    database:'studio',user:'studio',password:readFileSync(join(secrets,'db-password'),'utf8').trim(),connectionTimeoutMillis:6000,max:6})
  pool.on('error',e=>console.error(e.message))
  try {
    await transaction(pool,async db=>{
      await db.query(readFileSync('schema.sql','utf8'))
      await restore(db,resolve('../initial'))
    })
    return {pool,stop:()=>pool.end()}
  } catch(error){await pool.end();throw error}
}
