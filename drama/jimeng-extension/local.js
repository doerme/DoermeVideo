const local = 'http://127.0.0.1:4317'
if (location.origin === local) {
  const notify = data => window.postMessage({source:'jimeng-extension',...data},local)
  chrome.runtime.onMessage.addListener(notify)
  window.addEventListener('message', async event => {
    if (event.origin !== local || event.source !== window || event.data?.source !== 'doerme') return
    const {type,episodeId} = event.data
    if (!['ping','copy','upload'].includes(type)) return
    try {
      const response = await chrome.runtime.sendMessage(event.data)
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
