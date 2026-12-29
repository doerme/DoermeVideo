// The worker owns the queue. A content script can report a result only for its own document.
const queueAlarm='clipQueue'
const readQueue=async()=> (await session.get('queue')).queue
const running=q=>q && !q.paused && !['done','stopped'].includes(q.phase)
const clipAt=q=>q.rows[q.index]
const bound=(q,sender)=>sender.tab?.id===q.tabId && sender.documentId===q.documentId && sender.frameId===0
const toPage=(q,fields)=>chrome.tabs.sendMessage(q.tabId,{type:'clipQueue',run:q.run,...fields},
  {documentId:q.documentId})

let writes=Promise.resolve()
function changeQueue(update) {
  // Serialize short state transitions only. Never hold this lock while waiting for the page.
  const result=writes.then(async()=>{
    const next=await update(await readQueue())
    if (next) await session.set({queue:next})
    return next
  })
  writes=result.catch(()=>{})
  return result
}
function pauseQueue(q,message) {
  return {...q,paused:true,message}
}
async function prepareClip(row) {
  const headers=await studioHeaders()
  const response=await fetch(local+'/api/jimeng/panel/clip/'+row.id,{
    method:'POST',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(25000),
    headers:{'Content-Type':'application/json',...headers},
    body:JSON.stringify({revision:row.revision})
  }).catch(()=>{throw Error('无法连接片场，请检查服务后继续。')})
  const task=await response.json().catch(()=>null)
  if (!response.ok || !task?.token) throw Error(task?.error || '无法读取片段，请检查片场素材。')
  return task
}

async function queueControl(m) {
  if (m.action==='start') {
    const tab=await chrome.tabs.get(m.tabId)
    if (tab.url!==m.url || !tab.active || new URL(tab.url).origin!==jimeng ||
        !/^\/ai-tool\/(home|generate)(\/|$)/.test(new URL(tab.url).pathname))
      throw Error('请回到原即梦生成页再启动。')
    const target=await chrome.tabs.sendMessage(tab.id,{type:'clipQueue',action:'identify'},{frameId:0})
      .catch(()=>{throw Error('请刷新即梦页面后重试。')})
    if (!target?.documentId || target.error) throw Error(target?.error || '无法识别即梦页面。')
    if (!m.rows?.length || m.rows.some(row=>!Number.isSafeInteger(row.id) || !row.revision))
      throw Error('片段信息不完整，请刷新片场。')
    await changeQueue(q=>{
      if (q && !['done','stopped'].includes(q.phase)) throw Error('已有连续生成任务，请先停止。')
      return {tabId:tab.id,url:tab.url,documentId:target.documentId,run:crypto.randomUUID(),
        rows:m.rows,index:0,retries:0,phase:'ready',message:'正在准备首段…'}
    })
  } else {
    const changed=await changeQueue(q=>{
      if (!q || q.run!==m.run || ['done','stopped'].includes(q.phase)) return
      if (m.action==='stop') return {...q,phase:'stopped',paused:false,message:'已停止连续生成。',track:null,draft:null}
      if (m.action==='pause') return pauseQueue(q,'已手动暂停。')
      if (m.action!=='resume' || !q.paused || q.detached) return
      if (q.phase==='preparing') throw Error('请等待当前素材处理结束。')
      if (q.phase==='failed') return {...q,phase:'ready',retries:1,paused:false,track:null,message:'按确认重新准备此段…'}
      return {...q,paused:false,message:'正在重新核对当前片段…'}
    })
    if (!changed) return
    if (!running(changed)) {
      await toPage(changed,{action:'cancel'}).catch(()=>{})
      if (changed.phase!=='preparing') await chrome.alarms.clear(queueAlarm)
      return
    }
  }
  await chrome.alarms.create(queueAlarm,{periodInMinutes:1})
  // The content-script timer handles normal polling, alarms cover throttled tabs.
  void tickQueue()
}

async function queueSignal(m,sender) {
  if (m.action==='identity') return {documentId:sender.documentId}
  if (m.action==='loaded') {
    await changeQueue(q=>{
      if (q?.tabId!==sender.tab.id || q.documentId===sender.documentId ||
          ['done','stopped'].includes(q.phase)) return
      return pauseQueue({...q,detached:true},'即梦页面已刷新，请确认已提交的片段后停止本轮。')
    })
    return {ok:true}
  }
  if (m.action==='pulse') {
    // Paused queues are woken by the panel when the user resumes.
    const q=await readQueue()
    if (running(q) && bound(q,sender)) void tickQueue()
    return {active:!!q && bound(q,sender) && !!running(q)}
  }
  // Commit before clicking. An interrupted response must never trigger a second click.
  const next=await changeQueue(q=>{
    if (!q || !bound(q,sender) || q.run!==m.run || q.attempt!==m.attempt)
      throw Error('连续生成任务已切换。')
    if (m.action==='unsubmitted' && q.phase==='watch' && !q.track?.key)
      return pauseQueue({...q,phase:'ready',track:null},m.reason)
    if (!running(q) || q.phase!=='preparing') throw Error('连续生成已暂停或停止。')
    if (m.action==='check') return
    if (m.action==='draft') return {...q,draft:m.draft}
    if (m.action==='commit') return {...q,phase:'watch',track:m.track,message:'已请求生成，正在定位新任务…'}
    throw Error('无效操作。')
  })
  return {ok:true,phase:next?.phase}
}

function advance(q,result) {
  if (result.state==='success') {
    if (q.index+1===q.rows.length)
      return {...q,phase:'done',track:null,draft:null,message:'本集连续生成已完成。'}
    return {...q,phase:'ready',index:q.index+1,retries:0,track:null,message:'上一段已出片，正在准备下一段…'}
  }
  if (result.state==='failed') {
    if (q.retries) return pauseQueue({...q,phase:'failed'},'重试仍失败，请核对后再手动重试。'+result.message)
    return {...q,phase:'ready',track:null,retries:1,message:'生成失败，正在准备唯一一次自动重试…'}
  }
  if (result.state==='pause') return pauseQueue(q,result.message)
  if (result.state==='waiting') {
    if (q.message===result.message && JSON.stringify(q.track)===JSON.stringify(result.track)) return
    return {...q,track:result.track,message:result.message}
  }
  return pauseQueue(q,'无法确认视频结果，请检查原任务。')
}

let ticking=false
async function tickQueue() {
  if (ticking) return
  ticking=true
  let job
  try {
    job=await readQueue()
    if (job?.phase==='preparing') {
      // A restarted worker cannot know whether a previous editor operation finished.
      if (Date.now()-job.since>300000)
        await changeQueue(q=>q?.attempt===job.attempt && q.phase==='preparing' &&
          pauseQueue({...q,phase:'ready'},'素材处理超时，请先核对输入框。') || undefined)
      return
    }
    if (!running(job)) return
    if (job.phase==='watch') {
      const result=await toPage(job,{action:'inspect',track:job.track})
      if (!result || result.error) throw Error(result?.error || '无法检测即梦任务。')
      job=await changeQueue(q=>{
        if (q?.run!==job.run || q.attempt!==job.attempt || !running(q)) return
        if (result.track?.key && result.track.url && q.url!==result.track.url) {
          q={...q,url:result.track.url,draft:q.draft && {...q.draft,url:result.track.url}}
        }
        return advance(q,result)
      })
      if (!job || !running(job) || job.phase!=='ready') return
    }
    const row=clipAt(job)
    if (row.issue) throw Error(row.issue+' 请修正后重新开始。')
    job=await changeQueue(q=>{
      if (q?.run!==job.run || !running(q) || q.phase!=='ready') return
      return {...q,phase:'preparing',attempt:crypto.randomUUID(),since:Date.now(),
        message:q.retries?'正在重试本段…':'正在准备素材和提示词…'}
    })
    if (!job) return
    const task=await prepareClip(row)
    const current=await readQueue()
    if (current?.attempt!==job.attempt || !running(current)) throw Error('准备已中断。')
    const response=await toPage(job,{action:'submit',url:job.url,attempt:job.attempt,task,draft:job.draft})
    if (!response?.clicked) throw Error(response?.error || '提交结果未确认，请检查原页面。')
  } catch(error) {
    if (!job) return
    await changeQueue(q=>{
      if (q?.run!==job.run || q.attempt!==job.attempt || ['done','stopped'].includes(q.phase)) return
      const message=/Receiving end|message channel|No tab|Could not establish|documentId|port closed/i.test(error.message)
        ? '原即梦页面连接已断开，请核对任务后停止本轮。' : error.message
      return pauseQueue({...q,detached:message!==error.message,phase:q.phase==='preparing'?'ready':q.phase},message)
    })
  } finally {
    ticking=false
    const q=await readQueue()
    if (!running(q) && q?.phase!=='preparing') await chrome.alarms.clear(queueAlarm)
    else if (running(q) && q.phase==='ready') void tickQueue()
  }
}

chrome.alarms.onAlarm.addListener(alarm=>{
  if (alarm.name===queueAlarm) void tickQueue()
})
chrome.runtime.onMessage.addListener((m,sender,respond)=>{
  if (m.type!=='clipQueue') return
  let action
  if (sender.url===chrome.runtime.getURL('panel.html')) action=m.action==='start'
    ? exclusiveStudio(()=>queueControl(m)) : queueControl(m)
  else if (sender.frameId===0 && sender.tab && new URL(sender.url).origin===jimeng) action=queueSignal(m,sender)
  else return
  action.then(value=>respond(value || {ok:true}),error=>respond({error:error.message}))
  return true
})
chrome.tabs.onRemoved.addListener(id=>{
  void changeQueue(q=>q?.tabId===id && !['done','stopped'].includes(q.phase)
    ? pauseQueue({...q,detached:true,phase:q.phase==='preparing'?'ready':q.phase},'原即梦页已关闭，请核对进度后停止本轮。') : undefined)
})
