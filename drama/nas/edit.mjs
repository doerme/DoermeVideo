import {readFile,realpath,stat,writeFile,mkdir} from 'node:fs/promises'
import {dirname,isAbsolute,join,relative,resolve,sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createInterface} from 'node:readline/promises'
import {Writable} from 'node:stream'
import {check,planChanges,imageInfo,revision} from '../changes.js'

async function password() {
  if(process.env.STUDIO_PASSWORD) return process.env.STUDIO_PASSWORD
  check(process.stdin.isTTY,'请在交互终端输入片场密码，或使用进程环境变量 STUDIO_PASSWORD。')
  const rl=createInterface({input:process.stdin,output:new Writable({write(chunk,enc,done){done()}}),terminal:true,historySize:0})
  process.stderr.write('NAS 片场访问密码（不回显） ')
  try { return await rl.question('') }
  finally { rl.close(); process.stderr.write('\n') }
}

export async function connect(address,getPassword=password) {
  const url=new URL(address)
  check(['http:','https:'].includes(url.protocol) && !url.username && !url.password &&
    url.pathname==='/' && !url.search && !url.hash,'请提供片场服务根地址。')
  const origin=url.origin
  let cookie
  async function send(path,body) {
    const headers={...cookie && {cookie}}
    if(body) {
      headers['X-Drama']='local'
      if(!(body instanceof FormData || body instanceof URLSearchParams)) {
        headers['Content-Type']='application/json'
        body=JSON.stringify(body)
      }
    }
    try {
      return await fetch(origin+path,{method:body?'POST':'GET',body,headers,
        signal:AbortSignal.timeout(body?180000:15000),redirect:'manual'})
    } catch(e) {
      throw Error('无法连接 '+origin+'，请检查局域网或已授权的连接。'+(e.cause?.code||e.name))
    }
  }
  async function request(path,body) {
    const response=await send(path,body)
    check(response.status!==401,'登录失效，请重新执行。')
    check(response.headers.get('content-type')?.includes('application/json'),'请求未到达片场 API，HTTP '+response.status)
    const result=await response.json()
    check(response.ok,result.error || 'HTTP '+response.status,response.status)
    return result
  }
  // Do not send a password to a gateway login form or follow its redirects.
  const probe=await send('/api/state')
  check(probe.status===401 && probe.headers.get('content-type')?.includes('application/json') &&
    (await probe.json()).error?.includes('NAS 片场'),
    '未能直达 NAS 片场（HTTP '+probe.status+'）。请使用局域网地址或已授权的直连通道，绿联登录页不能代替片场接口。')
  const login=await send('/login',new URLSearchParams({password:await getPassword()}))
  cookie=login.headers.get('set-cookie')?.match(/^dramaNas=[0-9a-f]{64}(?=;)/)?.[0]
  check(login.status===303 && cookie,'片场登录失败，请检查访问密码。')
  return {
    request,
    state:id=>request('/api/state?script='+id),
    async digest(file) {
      const response=await send('/media/'+encodeURIComponent(file))
      check(response.ok && Number(response.headers.get('content-length'))<=16*1024**2,'原图无法核验，请检查素材。')
      return imageInfo(Buffer.from(await response.arrayBuffer())).digest
    },
    async close(){ await send('/logout',new URLSearchParams()).catch(()=>{}); cookie=undefined }
  }
}

export async function readManifest(path) {
  const spec=JSON.parse((await readFile(path,'utf8')).replace(/^\uFEFF/,''))
  const root=await realpath(dirname(resolve(path)))
  const files=new Map()
  check(Array.isArray(spec.images??[]) && (spec.images??[]).length<=24,'一次最多上传 24 张图片。')
  for(const img of spec.images||[]) {
    check(typeof img.file==='string' && !isAbsolute(img.file),'图片应使用清单目录内的相对路径。')
    const file=await realpath(resolve(root,img.file))
    const local=relative(root,file)
    check(local && !isAbsolute(local) && !local.startsWith('..'+sep) && local!=='..','图片超出清单目录。')
    const info=await stat(file)
    check(info.isFile() && info.size<=16*1024**2,'单张图片最大 16 MB。')
    const bytes=await readFile(file)
    const {digest,ext}=imageInfo(bytes)
    if(img.digest) check(img.digest===digest,'本地图片已改变 '+img.key)
    img.digest=digest
    files.set(img.key,{blob:new Blob([bytes],{type:'image/'+(ext==='jpg'?'jpeg':ext)}),name:img.key+'.'+ext})
    delete img.file
  }
  return {spec,files}
}

export async function prepare(client,{spec,files}) {
  check(Number.isSafeInteger(spec.script) && spec.script>0,'请指定剧本 ID。')
  const data=await client.state(spec.script)
  const plan=planChanges(data,spec)
  const current=revision(data,spec.script)
  const atomic=!!data.revision
  const pending=[]
  for(const img of plan.uploads) {
    if(img.existing?.file) {
      check(await client.digest(img.existing.file)===img.digest,'该版本已有其他图片，请改用新版本名。',409)
    } else pending.push(img)
  }
  const summary={script:spec.name,mode:atomic?'整批提交':'旧版逐项保存',updates:plan.edits.length,
    images:pending.length,links:plan.associations.length,merges:plan.merges.length,revision:current}
  const manifest={...spec,revision:current}
  const backup={...data,scripts:data.scripts.filter(s=>s.id===spec.script),revision:current}
  async function apply() {
    if(!atomic) {
      check(!plan.merges.length,'旧版接口不支持无损合并片段，请先更新片场服务。')
      return applyLegacy(client,manifest,plan,files,current)
    }
    if(!pending.length) return client.request('/api/scripts/'+spec.script+'/changes',manifest)
    const form=new FormData()
    form.set('manifest',JSON.stringify(manifest))
    for(const {key} of pending) {
      const {blob,name}=files.get(key)
      form.append('files',blob,name)
    }
    return client.request('/api/scripts/'+spec.script+'/changes',form)
  }
  return {summary,backup,apply,atomic}
}

// Older NAS versions require all editable fields on each save. Re-read the
// target before each request and never use the old destructive delete route.
async function applyLegacy(client,spec,plan,files,current) {
  const ids=new Map()
  const state=()=>client.state(spec.script)
  const fresh=async()=>{
    const data=await state()
    check(revision(data,spec.script)===current,'保存期间剧本已有变化，请重新核对。',409)
    return data
  }
  let saved=0
  async function write(route,body) {
    const before=await fresh()
    const result=await client.request('/api/'+route,body)
    saved++
    const data=await state()
    // The old API has no conditional writes. Do not take a concurrent change
    // to a later target as our own new baseline.
    const [table,rawId]=route.split('/')
    const id=Number(rawId)||result.id
    const unrelated=s=>{
      if(body.action==='associate'){
        const ep=table==='episodes', links=ep?'episode_assets':'clip_assets'
        return {...s,[links]:s[links].filter(l=>l[ep?'episode_id':'clip_id']!==id)}
      }
      const rest={...s,[table]:s[table].filter(r=>r.id!==id)}
      if(route==='assets/0')rest.versions=s.versions.filter(v=>v.asset_id!==id)
      return rest
    }
    check(revision(unrelated(before),spec.script)===revision(unrelated(data),spec.script),
      '检测到其他修改，已停止后续写入。',409)
    current=revision(data,spec.script)
    return {result,data}
  }
  try {
    for(const img of plan.uploads) {
      const {key,existing,asset,name,version,kind,description}=img
      if(existing?.file){ids.set(key,existing.id);continue}
      const form=new FormData()
      const values=!asset ? {script_id:spec.script,kind,name,description:description||'',version} :
        {asset_id:asset.id,name:version}
      for(const [k,v] of Object.entries(values)) form.set(k,String(v))
      const {blob,name:filename}=files.get(key)
      form.set('file',blob,filename)
      const {result,data}=await write(asset?'versions/'+(existing?.id||0):'assets/0',form)
      const v=data.versions.find(v=>v.asset_id===(asset?.id??result.id) && v.name===version)
      check(v?.file && await client.digest(v.file)===img.digest,'上传后图片校验失败。')
      ids.set(key,v.id)
    }
    for(const {table,id,body} of plan.edits) {
      const {data}=await write(table+'/'+id,body)
      const item=data[table].find(x=>x.id===id)
      check(item && Object.keys(body).every(k=>k==='seconds'?+item[k]===+body[k]:item[k]===body[k]),'保存后记录核对失败。')
    }
    for(const {table,id,versions} of plan.associations) {
      const desired=versions.map(v=>ids.get(v)??v)
      const {data}=await write(table+'/'+id,{action:'associate',versions:desired})
      const ep=table==='episodes'
      const list=data[ep?'episode_assets':'clip_assets'].filter(r=>r[ep?'episode_id':'clip_id']===id)
      check(list.length===desired.length && list.every(r=>desired.includes(r.version_id)),'素材关联核对失败。')
    }
    return {saved,versions:Object.fromEntries(ids),revision:current}
  } catch(e) {
    throw Error('旧版接口已收到 '+saved+' 次成功响应，请重新读取状态后再试。'+e.message)
  }
}

async function main([action,path,out]) {
  if(!['state','check','apply'].includes(action) || !path) {
    console.log('npm run edit:nas -- state 剧本ID [输出.json]\nnpm run edit:nas -- check 修改清单.json\nnpm run edit:nas -- apply 修改清单.json')
    return
  }
  const input=action==='state'?null:await readManifest(path)
  if(!input) check(/^\d+$/.test(path),'剧本 ID 应为整数，0 表示列出剧本。')
  const client=await connect(process.env.STUDIO_URL||'http://192.168.5.106:4317')
  try {
    if(!input) {
      const state=await client.state(Number(path))
      const json=JSON.stringify(state,null,2)
      if(out) await writeFile(out,json,{flag:'wx',mode:0o600})
      else console.log(json)
      return
    }
    const task=await prepare(client,input)
    console.log(task.summary)
    if(action==='check') {
      if(task.summary.merges && !task.atomic) throw Error('当前服务不支持合并，请升级。')
      console.log('检查结束，未写入。')
      return
    }
    const dir=join(import.meta.dirname,'..','.data','nas-edits')
    await mkdir(dir,{recursive:true})
    const file=join(dir,input.spec.script+'-'+Date.now()+'.json')
    await writeFile(file,JSON.stringify(task.backup,null,2),{flag:'wx',mode:0o600})
    console.log('写入前数据快照',file)
    console.log('已保存',await task.apply())
  } finally { await client.close() }
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1})
}
