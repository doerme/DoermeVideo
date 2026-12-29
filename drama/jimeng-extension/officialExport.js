// Runs in MAIN because Jimeng may use a detached <a download> and immediately
// revoke its blob URL. Only arm for the particular button in the selected card.
// Never send studio data to the page, and do not touch the player or its URL.
(()=>{
  let active
  window.addEventListener('message',event=>{
    const m=event.data
    if(event.source!==window || event.origin!==location.origin || m?.type!=='doerme:export'
      || !event.ports[0] || !/^[a-f0-9-]{36}$/.test(m.nonce) || active) return
    const port=event.ports[0]
    const target=document.querySelector('[data-doerme-export="'+m.nonce+'"]')
    const card=target?.closest('[data-generated-record-key]')
    if(!card || card.getAttribute('data-generated-record-key')!==m.key ||
      (target.getAttribute('aria-label')||target.title||target.innerText)?.trim()!=='下载') return
    const url=location.href
    const proto=HTMLAnchorElement.prototype
    const click=proto.click,dispatch=proto.dispatchEvent
    const priorClick=Object.getOwnPropertyDescriptor(proto,'click')
    const priorDispatch=Object.getOwnPropertyDescriptor(proto,'dispatchEvent')
    let armed=false,captured=false
    active=port
    const controller=new AbortController()
    const expire=setTimeout(()=>finish({error:'未收到该成片的官方下载文件，请核对即梦下载提示后重试。'}),90000)
    function finish(message){
      if(active!==port) return
      active=null
      clearTimeout(expire)
      controller.abort()
      window.removeEventListener('click',watch,true)
      window.removeEventListener('pagehide',cancel)
      if(proto.click===intercept) restore('click',priorClick)
      if(proto.dispatchEvent===dispatchClick) restore('dispatchEvent',priorDispatch)
      port.postMessage(message)
      port.close()
    }
    function restore(key,old){
      if(old) Object.defineProperty(proto,key,old)
      else delete proto[key]
    }
    function cancel(){finish({error:'下载已中断，请回到原对话重试。'})}
    function take(anchor){
      if(!armed || active!==port || captured || !(anchor instanceof HTMLAnchorElement)) return false
      if(location.href!==url || !target.isConnected && !card.isConnected ||
        card.getAttribute('data-generated-record-key')!==m.key){cancel();return false}
      const href=anchor.href
      const blob=href.startsWith('blob:'+location.origin+'/')
      const file=anchor.download || ''
      const movie=/\.(mp4|webm|mov|m4v)$/i.test(file)
      if(!movie && !(blob && anchor.hasAttribute('download') && !/\.\w{1,7}$/.test(file))) return false
      if(!blob && !href.startsWith('https://')) return false
      captured=true
      // Start reading synchronously, while the page's blob is still live.
      fetch(href,{credentials:'omit',signal:controller.signal,referrerPolicy:'no-referrer'})
        .then(async r=>{
          if(!r.ok || Number(r.headers.get('content-length'))>1024**3) throw Error()
          const data=await r.blob()
          if(!data.size || data.size>1024**3 || !/^(?:video\/|application\/octet-stream|$)/i.test(data.type)) throw Error()
          if(location.href!==url) return cancel()
          finish({file:data})
        }).catch(()=>finish({error:'无法读取即梦官方下载文件，请检查下载权限或文件大小。'}))
      return true
    }
    function watch(e){
      if(!armed && e.composedPath().includes(target)){armed=true;return}
      if(e.isTrusted){cancel();return}
      if(take(e.target?.closest?.('a'))){e.preventDefault();e.stopImmediatePropagation()}
    }
    function intercept(...args){
      if(!take(this)) return click.apply(this,args)
    }
    function dispatchClick(e){
      if(e.type==='click' && take(this)) return false
      return dispatch.call(this,e)
    }
    port.onmessage=cancel
    window.addEventListener('click',watch,true)
    window.addEventListener('pagehide',cancel,{once:true})
    proto.click=intercept
    proto.dispatchEvent=dispatchClick
    port.postMessage({ready:true})
  })
})()
