import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,writeFile,readdir,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {once} from 'node:events'
import express from 'express'
import {paths,run} from './captions.js'

test('即梦回传：实际视频、历史版本、冲突、重试和清理', {
  skip:process.env.DRAMA_RETURN_TESTS!=='1', timeout:90000
},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jimeng-import-'))
  process.env.DRAMA_DATA=dir
  process.env.DRAMA_DB_PORT=process.env.DRAMA_RETURN_PORT || '55493'
  const {startDatabase,media}=await import('./database.js')
  const {api}=await import('./api.js')
  const {pool,stop}=await startDatabase()
  let server
  t.after(async()=>{
    if(server) await new Promise(done=>server.close(done))
    await stop()
    await rm(dir,{recursive:true,force:true,maxRetries:3})
  })
  const make=async color=>{
    const file=join(dir,color+'.mp4')
    await run(paths.ffmpeg,['-v','error','-f','lavfi','-i','color=c='+color+':s=96x128:d=1','-c:v','libx264',file],dir)
    return readFile(file)
  }
  const a=await make('red'),b=await make('blue'),c=await make('green')
  await writeFile(join(media,'manual.mp4'),a)
  await pool.query("INSERT INTO scripts(name) VALUES('测试'); INSERT INTO episodes(script_id,number,title) VALUES(1,1,'样片'),(1,2,'隔离'); INSERT INTO clips(episode_id,position,title,seconds,prompt) VALUES(1,1,'一',1,repeat('拍',300)),(1,2,'二',1,'乙'),(2,1,'三',1,'丙'); INSERT INTO videos(clip_id,name,file,selected) VALUES(1,'人工','manual.mp4',true)")
  const app=express()
  app.use(express.json())
  app.use('/api',api(pool))
  server=app.listen(0,'127.0.0.1')
  await once(server,'listening')
  const post=async(path,body,code=200)=>{
    const json=!(body instanceof FormData)
    const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/jimeng/panel/'+path,{
      method:'POST',body:json?JSON.stringify(body):body,headers:json?{'Content-Type':'application/json'}:{}
    })
    const data=await r.json()
    assert.equal(r.status,code,JSON.stringify(data))
    return data
  }
  const plan=()=>post('returns/plan',{episodeId:1})
  const {clips}=await plan()
  assert.equal(clips.length,2)
  assert.equal(clips[0].prompt.length,300)
  const normal=await post('catalog',{})
  assert.equal(normal.scripts[0].episodes[0].clips[0].prompt,undefined)
  const upload=(file,key,overrides={},code=200)=>{
    const form=new FormData()
    for(const [name,value] of Object.entries({episodeId:1,clipId:1,revision:clips[0].revision,
      sourceKey:key.repeat(64),watermark:'confirmed',...overrides})) form.append(name,value)
    form.append('file',new Blob([file],{type:'video/mp4'}),'video.mp4')
    return post('returns/import',form,code)
  }
  await upload(a,'1',{watermark:''},400)
  await upload(a,'1',{episodeId:2},400)
  await upload(Buffer.from('invalid video'),'a',{},400)
  assert.equal((await upload(a,'1')).videoId,1)
  const batch=await Promise.all([upload(b,'2'),upload(b,'2')])
  assert.equal(batch[0].videoId,batch[1].videoId)
  assert.equal(batch.filter(r=>r.duplicate).length,1)
  assert.equal((await upload(b,'3')).duplicate,true)
  await upload(b,'2',{clipId:2,revision:clips[1].revision},400)
  assert.equal((await upload(c,'4')).duplicate,false)
  assert.equal((await plan()).imported.length,4)
  await pool.query("UPDATE clips SET title='改名' WHERE id=1")
  await upload(c,'5',{},400)
  const {rows}=await pool.query('SELECT * FROM videos ORDER BY id')
  assert.deepEqual(rows.map(r=>r.selected),[true,false,false])
  assert.equal((await readdir(media)).length,3)
  assert.deepEqual(await readdir(join(dir,'jimeng-incoming')),[])
  await pool.query('DELETE FROM videos WHERE id=$1',[batch[0].videoId])
  assert.equal((await plan()).imported.length,2)
})
