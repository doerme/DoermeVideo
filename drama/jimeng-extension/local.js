if (location.origin === local) {
  const notify = data => window.postMessage({source:'jimeng-extension',...data},local)
  chrome.runtime.onMessage.addListener((message,sender,respond)=>{
    if (message.type!=='prepareRetry') return notify(message)
    if (sender.id!==chrome.runtime.id || !Number.isSafeInteger(message.episodeId)) return
    // A fresh manifest reflects repaired files and subjects saved since the last attempt.
    fetch('/api/jimeng/prepare/episode/'+message.episodeId,{
      method:'POST',headers:{'Content-Type':'application/json','X-Drama':'local'},
      body:'{}',signal:AbortSignal.timeout(30000)
    }).then(async response=>{
      const task=await response.json().catch(()=>null)
      if (!response.ok || !task?.token) throw Error(task?.error || '请确认本机片场已启动后重试。')
      respond(task)
    }).catch(error=>respond({error:error.message}))
    return true
  })
  window.addEventListener('message', async event => {
    if (event.origin !== local || event.source !== window || event.data?.source !== 'doerme') return
    const {type,episodeId} = event.data
    if (!['ping','copy','upload'].includes(type)) return
    try {
      const message={...event.data}
      delete message.panelKey
      if (type==='ping' && isNas) {
        const session=await fetch('/api/session',{method:'POST',redirect:'error',headers:{'X-Drama':'local'}})
        if(!session.ok) throw Error('请登录 NAS 片场。')
        message.panelKey=(await session.json()).panelKey
      }
      const response = await chrome.runtime.sendMessage(message)
      if (response?.error) throw Error(response.error)
      if (type === 'copy') notify({type:'copied'})
      if (type === 'ping') {
        notify({type:'ready'})
        if (response?.progress) notify(response.progress)
      }
    } catch (error) {
      if (type === 'copy') notify({type:'copyError'})
      if (type === 'upload') notify({type:'progress',episodeId,progress:{done:true,message:error.message}})
    }
  })
}
