import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {once} from 'node:events'
import {randomBytes} from 'node:crypto'
import express from 'express'
import {connect,prepare,readManifest} from './nas/edit.mjs'
import {imageInfo} from './changes.js'

test('增量接口与 NAS 客户端：修改、图像、并发保护、回滚和旧版兼容', {
  skip:process.platform!=='win32',timeout:90000
},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'studio-edits-'))
  process.env.DRAMA_DATA=dir
  process.env.DRAMA_DB_PORT=process.env.DRAMA_EDIT_PORT || '55979'
  const {startDatabase,media}=await import('./database.js')
  const {api}=await import('./api.js')
  const {pool,stop}=await startDatabase()
  let server,client
  t.after(async()=>{
    await client?.close()
    if(server) await new Promise(done=>server.close(done))
    await stop()
    await rm(dir,{recursive:true,force:true,maxRetries:3})
  })
  await pool.query(`
    INSERT INTO scripts(name) VALUES('测试'),('另一个剧本');
    INSERT INTO episodes(script_id,number,title) VALUES(1,1,'第一集'),(1,2,'第二集'),(2,1,'另一集');
    INSERT INTO clips(episode_id,position,title,seconds,prompt,dialogue) VALUES
      (1,1,'甲',7,'原提示','原对白'),(1,2,'乙',8,'第二段','对白'),(1,3,'丙',5,'下一段',''),
      (2,1,'另集',6,'',''),(3,1,'另一剧本',7,'','');
    INSERT INTO shots(clip_id,position,seconds) SELECT id,1,seconds FROM clips;
    INSERT INTO assets(script_id,kind,name) VALUES(1,'角色','猫');
    INSERT INTO versions(asset_id,name) VALUES(1,'默认');
    INSERT INTO episode_assets VALUES(1,1);
  `)
  const app=express(),token='dramaNas='+randomBytes(32).toString('hex')
  let legacy=false
  app.use(express.urlencoded({extended:false}),express.json())
  app.post('/login',(req,res)=>{
    if(req.body.password==='test')res.set('Set-Cookie',token+'; HttpOnly')
    res.redirect(303,'/')
  })
  app.post('/logout',(_,res)=>res.redirect(303,'/'))
  app.use((req,res,next)=>{
    if(req.headers.cookie!==token)return res.status(401).json({error:'请先登录 NAS 片场'})
    if(req.method==='POST' && req.get('X-Drama')!=='local')return res.sendStatus(403)
    if(legacy){
      if(req.path.endsWith('/changes'))return res.sendStatus(404)
      const json=res.json.bind(res)
      res.json=value=>{delete value.revision;return json(value)}
    }
    next()
  })
  app.use('/media',express.static(media))
  app.use('/api',api(pool))
  server=app.listen(0,'127.0.0.1')
  await once(server,'listening')
  const url='http://127.0.0.1:'+server.address().port
  await assert.rejects(connect(url,()=> 'wrong'),/登录失败/)
  client=await connect(url,()=> 'test')
  const base={script:1,name:'测试'}
  const post=async(spec,rev)=>
    client.request('/api/scripts/1/changes',{...base,revision:rev??(await client.state(1)).revision,...spec})
  const edit=(id,prompt)=>({table:'clips',id,set:{prompt}})
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
  const img={key:'cat',kind:'角色',name:'猫',episode:1,version:'默认',file:'小猫.png',clips:[1]}
  const manifest=join(dir,'任务.json')
  await writeFile(join(dir,img.file),png)
  const prep=async spec=>{
    await writeFile(manifest,JSON.stringify({...base,...spec}))
    return prepare(client,await readManifest(manifest))
  }
  const old=await client.state(1)
  await assert.rejects(post({updates:[edit(1,'甲')]},''),/revision/)
  await assert.rejects(post({updates:[edit(5,'错剧本')]}),/找不到/)
  await assert.rejects(post({updates:[{table:'scripts',id:2,set:{name:'另一个'}}]}),/找不到/)
  await assert.rejects(post({updates:[{table:'clips',id:1,set:{episode_id:2}}]}),/未知字段/)
  await assert.rejects(post({links:[{clip:4,versions:[1]}]}),/关联/)
  await assert.rejects(prep({images:[{...img,clips:[4]}]}),/其他集/)
  assert.throws(()=>imageInfo(Buffer.from('not really a png image')),/支持/)
  const body={updates:[edit(1,'新提示')],images:[img,{...img,name:'树',kind:'场景',key:'tree',clips:[2]}]}
  const task=await prep(body)
  assert.equal((await client.state(1)).revision,old.revision)
  assert.equal(task.summary.images,2)
  const result=await task.apply()
  assert.deepEqual(result.versions,{cat:1,tree:2})
  assert.equal(result.links,3)
  const now=await client.state(1)
  assert.equal(result.revision,now.revision)
  assert.deepEqual(now.clips.find(c=>c.id===1),{...old.clips.find(c=>c.id===1),prompt:'新提示'})
  await assert.rejects(task.apply(),/已有变化/)
  const repeat=await prep(body)
  assert.equal(repeat.summary.images,0)
  assert.equal((await repeat.apply()).links,0)
  await assert.rejects(post({images:[{...img,file:undefined,digest:'0'.repeat(64)}]}),/新版本/)
  const more={...img,key:'bird',name:'鸟',clips:[3]}
  const fail=await prep({images:[more],updates:[edit(1,'不能保存'),{table:'episodes',id:2,set:{number:1}}]})
  await assert.rejects(fail.apply(),/不能重复/)
  assert.equal((await client.state(1)).revision,now.revision)
  assert.equal((await readdir(media)).length,2)
  assert.deepEqual(await readdir(join(dir,'changes-incoming')),[])
  const merges={updates:[{table:'clips',id:1,set:{seconds:15,title:'合并',prompt:'甲乙',dialogue:'对白',sound:'',reference:''}}],
    merges:[{into:1,from:2}]}
  await pool.query("INSERT INTO videos(clip_id,name,file) VALUES(2,'旧视频','test.mp4')")
  await assert.rejects(post(merges),/已有视频/)
  await pool.query('DELETE FROM videos')
  legacy=true
  await assert.rejects((await prep(merges)).apply(),/不支持/)
  const legacyChanges={updates:[edit(3,'修改丙')],images:[more,{...img,version:'版本2'}]}
  const before=await prep(legacyChanges)
  assert.equal(before.summary.mode,'旧版逐项保存')
  await before.apply()
  assert.equal((await (await prep(legacyChanges)).apply()).saved,0)
  legacy=false
  assert.equal((await post(merges)).merges,1)
  const final=await client.state(1)
  assert.deepEqual(final.clips.filter(c=>c.episode_id===1).map(c=>c.position),[1,2])
  assert.deepEqual(final.shots.filter(s=>s.clip_id===1).map(s=>s.id),[1,2])
  assert.equal(final.clip_assets.filter(l=>l.clip_id===1).length,3)
  assert.equal(final.clips.find(c=>c.id===3).prompt,'修改丙')
  assert.deepEqual(await readFile(join(media,final.versions[0].file)),png)
})
