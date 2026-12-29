importScripts('studio.js')
const jimeng = 'https://jimeng.jianying.com'
const session = chrome.storage.session
chrome.sidePanel?.setPanelBehavior({openPanelOnActionClick:true})
const hash = async text => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
  new TextEncoder().encode(text.replaceAll('\r\n','\n')))), n=>n.toString(16).padStart(2,'0')).join('')

async function api(job, action, id) {
  const response = await fetch(local+'/api/jimeng/task/'+action,{
    method:'POST', credentials:'omit', redirect:'error',
    headers:{'Content-Type':'application/json','X-Drama':'local','Authorization':'Bearer '+job.token},
    body:JSON.stringify({account:job.account,id}), signal:AbortSignal.timeout(30000)
  })
  if (!response.ok) throw Error((await response.json()).error || '片场服务出错。')
  if (action !== 'image') return response.json()
  const blob = await response.blob()
  if (!blob.type.startsWith('image/')) throw Error('参考文件不是图片。')
  const data = await new Promise((resolve,reject)=>{
    const reader = new FileReader()
    reader.onload = ()=>resolve(reader.result)
    reader.onerror = ()=>reject(reader.error)
    reader.readAsDataURL(blob)
  })
  return {data}
}

async function report(job,progress) {
  const event = {type:'progress',episodeId:job.episodeId,progress}
  await session.set({progress:event})
  if (progress.done) await session.remove(['upload','tab'+job.tabId])
  await chrome.tabs.sendMessage(job.source,event).catch(()=>{})
}

async function localMessage(message,tab) {
  const {type,task,episodeId} = message
  if (type === 'ping') {
    if(isNas && /^[a-f0-9]{64}$/.test(message.panelKey)) await session.set({panelKey:message.panelKey})
    const data = await session.get(['progress','upload'])
    if (data.upload && data.upload.expires < Date.now()) {
      await report(data.upload,{done:true,message:'上传任务已过期，请重新操作。'})
      return session.get('progress')
    }
    return {progress:data.progress}
  }
  if (!/^[a-f0-9]{64}$/.test(task?.token) || task.expires < Date.now()) throw Error('任务已过期。')
  if (type === 'copy') {
    await session.set({copy:{...task,marker:message.marker,hash:await hash(message.text)}})
    return {}
  }
  if (type !== 'upload') throw Error('未知请求。')
  const {upload} = await session.get('upload')
  if (upload && upload.expires > Date.now()) throw Error('已有剧集上传任务，请先完成。')
  const target = await chrome.tabs.create({url:'about:blank'})
  const job = {...task,source:tab.id,tabId:target.id,episodeId}
  await session.set({upload:job})
  await report(job,{message:'请在新打开的即梦资产页确认个人账号。'})
  try {
    await chrome.tabs.update(target.id,{url:jimeng+'/ai-tool/asset'})
  } catch(error) {
    await report(job,{done:true,message:error.message})
  }
  return {}
}

async function retryUpload(tab,account) {
  const name='tab'+tab.id
  const key='retry'+tab.id
  const data=await session.get(['upload',name,key])
  const previous=data[key]
  if (!previous) throw Error('重试任务已失效，请从片场重新发起上传。')
  if (account && await hash(account)!==previous.account) throw Error('账号已切换，请切回原账号后重试。')
  if (data.upload || data[name]) throw Error('已有任务正在处理，请等待完成后重试。')
  const task=await chrome.tabs.sendMessage(previous.source,{type:'prepareRetry',episodeId:previous.episodeId}).catch(()=>null)
  if (task?.error) throw Error(task.error)
  let active=previous
  let result={}
  if (task) {
    if (!/^[a-f0-9]{64}$/.test(task.token) || !(task.expires>Date.now())) throw Error('请刷新片场后重试。')
    active={...previous,token:task.token,expires:task.expires}
    result=await api(active,'open')
  } else if (previous.expires<=Date.now()) {
    throw Error('任务已过期，请从片场重新发起上传。')
  }
  // The source window can close while the original task is still usable.
  const latest=await session.get(['upload',name,key])
  if (latest.upload || latest[name] || latest[key]?.token!==previous.token) throw Error('任务已变化，请核对后重试。')
  await session.set({upload:active,[name]:active})
  await session.remove(key)
  return result
}

async function pageMessage(message,tab) {
  if (message.type==='retryUpload') return retryUpload(tab,message.account)
  const {type,id} = message
  const name = 'tab'+tab.id
  const data = await session.get(['upload','copy',name])
  const upload = data.upload?.tabId === tab.id ? data.upload : null
  const job = data[name]
  if (type === 'ready') return {upload:!!upload,started:!!job}
  if (type === 'match') {
    const copy = data.copy
    if (!copy || copy.expires < Date.now() || copy.marker !== message.marker) return {matched:false}
    return {matched:copy.hash === await hash(message.text)}
  }
  if (type === 'open') {
    const current = message.panelTask || (message.marker ? data.copy : upload)
    if (message.panelTask && (upload || !/^[a-f0-9]{64}$/.test(current.token))) throw Error('请在即梦视频页插入片段。')
    if (!current || current.expires < Date.now() || current.marker !== message.marker) throw Error('任务已失效，请重新操作。')
    if (job && job.expires > Date.now()) throw Error('当前页面正在处理素材。')
    const active = {...current,account:await hash(message.account)}
    const result = await api(active,'open')
    if (message.marker) await session.remove('copy')
    await session.set({[name]:active})
    return result
  }
  if (type === 'progress' && upload) {
    if (message.progress.done && message.retryable && job) await session.set({['retry'+tab.id]:job})
    await report(upload,message.progress)
    return {}
  }
  if (type === 'finish') {
    await session.remove(name)
    return {}
  }
  if (!job || job.expires < Date.now()) throw Error('任务已过期。')
  // Only the explicit episode upload may fetch images or record new subjects.
  if (upload && upload.token===job.token && ['image','reserve','saved'].includes(type)) return api(job,type,id)
  throw Error('未知请求。')
}

chrome.runtime.onMessage.addListener((message,sender,respond)=>{
  if (message.type==='clipQueue' || !sender.tab || sender.frameId !== 0) return
  const origin = new URL(sender.url).origin
  const handler = origin === local ? localMessage : origin === jimeng ? pageMessage : null
  if (!handler) return
  handler(message,sender.tab).then(respond,error=>respond({error:error.message}))
  return true
})

importScripts('queue.js')

chrome.tabs.onRemoved.addListener(async id=>{
  const {upload} = await session.get('upload')
  if (upload?.tabId === id) await report(upload,{done:true,message:'即梦页已关闭，上传未完成。请核对已保存的主体后重试。'})
  await session.remove(['tab'+id,'retry'+id])
})
