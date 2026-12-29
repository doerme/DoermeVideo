import test from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import {randomUUID} from 'node:crypto'
import {mkdtemp,readFile,writeFile,rm,rename,access} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {once} from 'node:events'
import {defaults,paths,run} from './captions.js'

// Requires the Windows media tool installation and an unused local PostgreSQL port.
test('智能字幕 API、持久化队列、版本隔离与成片替换', {
  skip:process.env.DRAMA_SUBTITLE_TESTS!=='1',timeout:180000
},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'studio-subtitles-'))
  process.env.DRAMA_DATA=dir
  process.env.DRAMA_DB_PORT=process.env.DRAMA_TEST_PORT||'55492'
  const {startDatabase,media}=await import('./database.js')
  const {mountSubtitles}=await import('./subtitles.js')
  const {api}=await import('./api.js')
  const {probe}=await import('./render.js')
  const {pool,stop}=await startDatabase()
  const app=express()
  let server
  t.after(async()=>{
    if(server)await new Promise(resolve=>server.close(resolve))
    await app.locals.mediaQueue
    await stop()
    await rm(dir,{recursive:true,force:true,maxRetries:4})
  })
  const file=name=>join(media,name)
  const fixture=(name,size,sound)=>run(paths.ffmpeg,[
    '-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=blue:s='+size+':r=25',
    ...(sound?['-f','lavfi','-i',sound]:[]),'-t','2','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',file(name)])
  await fixture('first.mp4','320x180','anullsrc=r=48000:cl=stereo')
  await fixture('mute.mp4','180x320')
  await fixture('music.mp4','320x180','aevalsrc=0.16*sin(440*2*PI*t)+0.24*sin(330*2*PI*t)+0.12*sin(554*2*PI*t)')
  await writeFile(file('broken.mp4'),'broken')
  await pool.query("INSERT INTO scripts(name) VALUES('测试'); INSERT INTO episodes(script_id,number,title) VALUES(1,1,'样片'),(1,2,'其他')")
  for(const id of [1,2,3,4,5]){
    await pool.query("INSERT INTO clips(episode_id,position,title,seconds,dialogue) VALUES($1,$2,'片段',2,'刘备：曹操可有五万兵马？')",[id===5?2:1,id])
  }
  await pool.query("INSERT INTO videos(clip_id,name,file) VALUES(1,'初版','first.mp4'),(2,'坏','broken.mp4'),(3,'无音轨','mute.mp4'),(4,'配乐','music.mp4'),(1,'新版','mute.mp4'),(5,'跨集','music.mp4')")
  const edited=[{start:20,stop:1830,text:'已校对。'}]
  const task={id:randomUUID(),action:'generate',ids:[1,2,3,4],done:1,failures:0,phase:'已中断'}
  await pool.query("INSERT INTO video_subtitles(video_id,status,ms,cues) VALUES(1,'edited',2000,$1)",[JSON.stringify(edited)])
  await pool.query("INSERT INTO episode_subtitles(episode_id,revision,style,task) VALUES(1,1,$1,$2)",[defaults,task])
  app.use(express.json())
  let release
  app.locals.mediaQueue=new Promise(resolve=>{release=resolve})
  await mountSubtitles(app,pool)
  app.use('/api',api(pool))
  server=app.listen(0,'127.0.0.1')
  await once(server,'listening')
  const root='http://127.0.0.1:'+server.address().port+'/api/'
  const get=async()=>await (await fetch(root+'subtitles/1')).json()
  const post=async(body,status=200,path='subtitles/1')=>{
    const response=await fetch(root+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
    const result=await response.json()
    assert.equal(response.status,status,JSON.stringify(result))
    return result
  }
  try{
    assert.equal((await get()).task.done,1)
    await post({action:'delete'},400,'videos/2')
    await post({action:'generate',revision:1,ids:[3]},400)
  }finally{release()}
  await app.locals.mediaQueue
  let state=await get()
  const row=id=>state.videos.find(v=>v.video_id===id)
  assert.equal(state.task,null)
  assert.equal(row(1).revision,1)
  assert.equal(row(2).status,'failed')
  for(const id of [3,4]){
    assert.equal(row(id).status,'recognized',row(id).error)
    assert.deepEqual(row(id).cues,[])
  }
  const submit=async(action,fields={},status=200)=>{
    await post({action,revision:state.revision,...fields},status)
    await app.locals.mediaQueue
    state=await get()
  }
  await submit('generate',{ids:[1,3,4]},400)
  await submit('generate',{ids:[1,5]},400)
  await submit('generate',{ids:[6]},400)
  await submit('generate',{ids:[5,3,4]})
  assert.equal(row(5).status,'recognized')
  assert.equal(row(3).revision,1)
  assert.deepEqual(row(1).cues,edited)
  const style={...defaults,bottom:12}
  const changes={style,edits:[{id:3,cues:[{start:100,stop:1960,text:'第二句'}]}]}
  await submit('save',{...changes,revision:0},400)
  await submit('save',{style,edits:[{id:3,cues:[...edited,...edited]}]},400)
  await submit('save',changes)
  assert.deepEqual(state.style,style)
  assert.equal(row(3).status,'edited')
  await submit('generate',{ids:[1,2,3,4]})
  assert.equal(row(2).revision,2)
  assert.deepEqual(row(3).cues,changes.edits[0].cues)
  await submit('export',{ids:[1,2]},400)
  await submit('export',{ids:[1,4,3]})
  assert.ok(state.movie,state.message)
  const old=state
  assert.match(await readFile(file(state.sub),'utf8'),/00:00:04,100 --> 00:00:05,960\r\n第二句/)
  assert.equal((await probe(file(state.movie))).ms,6000)
  await rename(file('first.mp4'),file('unavailable.mp4'))
  await submit('retry',{ids:[1]})
  assert.ok(row(1).error)
  assert.deepEqual(row(1).cues,edited)
  await submit('export',{ids:[1,3]})
  assert.match(state.message,/失败/)
  assert.equal(state.movie,old.movie)
  await access(file(old.movie))
  await access(file(old.sub))
  await rename(file('unavailable.mp4'),file('first.mp4'))
  await submit('export',{ids:[3,1]})
  assert.notEqual(state.movie,old.movie,state.message)
  assert.equal((await probe(file(state.movie))).width,180)
  assert.match(await readFile(file(state.sub),'utf8'),/00:00:02,020 --> 00:00:03,830\r\n已校对/)
  await assert.rejects(access(file(old.movie)),{code:'ENOENT'})
  await assert.rejects(access(file(old.sub)),{code:'ENOENT'})
  await submit('retry',{ids:[1]})
  assert.equal(row(1).status,'recognized')
  assert.deepEqual(row(1).cues,[])
  await access(file('first.mp4'))
})
