// Isolated world. One long-lived port binds the whole review to one document.
(()=>{
  const players='[data-generated-record-body] [class*="video-card-"] video:not([class*="loading-animation"])'
  const sha=async text=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
    new TextEncoder().encode(text))),v=>v.toString(16).padStart(2,'0')).join('')
  const hover=el=>{
    const rect=el.getBoundingClientRect()
    const init={bubbles:true,view:window,clientX:rect.left+rect.width/2,clientY:rect.top+rect.height/2}
    for(const name of ['pointerover','pointerenter','mouseover','mouseenter','mousemove']){
      const Ctor=name.startsWith('pointer')?PointerEvent:MouseEvent
      el.dispatchEvent(new Ctor(name,{...init,bubbles:!name.endsWith('enter')}))
    }
  }
  const stop=message=>{throw Object.assign(Error(message),{stop:true})}
  // Jimeng keeps its collapsed account panel mounted with layout boxes.
  const shown=el=>el && getComputedStyle(el).visibility!=='hidden' && !el.closest?.('[aria-hidden="true"]')
  const menuButton=label=>find('button,[role="button"]').find(el=>
    (caption(el)===label || el.getAttribute('aria-label')===label) && shown(el))
  function activate(el){
    if(typeof el.click==='function') el.click()
    else el.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,view:window}))
  }
  function watermarkDialog(){
    return find('[role="dialog"],dialog').find(d=>shown(d) && canonical(d.innerText).includes('AI生成水印设置'))
  }
  function switchIn(d){
    const options=find('[role="switch"]',d).filter(s=>canonical(s.parentElement.innerText).includes('导出内容去除AI生成水印'))
    return options.length===1 && enable(options[0]) && options[0]
  }
  async function verify(ctx){
    ctx.assert()
    try{
      for(let attempt=0;attempt<2;attempt++){
        if(watermarkDialog()) stop('请先保存或关闭已打开的水印设置，然后重试。')
        const avatar=await get(()=>button('个人主页'),'个人主页，请先登录')
        if(!button('个人空间')) stop('请确认已登录即梦个人空间。')
        if(avatar.getAttribute('aria-expanded')==='false' || !menuButton('复制 UID')) avatar.click()
        const uid=await get(()=>menuButton('复制 UID'),'账号信息')
        const id=accountId(uid,avatar)
        if(!id) stop('无法确认当前账号，请检查即梦个人资料。')
        const account=await sha(id)
        if(ctx.account && ctx.account!==account) stop('即梦账号已切换，请返回原账号并重新扫描。')
        ctx.account=account
        ctx.assert()
        const settings=await get(()=>menuButton('系统设置'),'系统设置')
        hover(settings)
        const entry=await get(()=>menuButton('AI生成水印设置'),'AI生成水印设置')
        ctx.assert()
        entry.click()
        const d=await get(watermarkDialog,'水印设置弹窗')
        const toggle=await get(()=>switchIn(d),'「导出内容去除AI生成水印」开关')
        await sleep(350)
        ctx.assert()
        const state=switchIn(d)?.getAttribute('aria-checked')
        if(state==='true' && toggle.isConnected){
          const close=button('关闭',d)
          if(!close) stop('请关闭设置并重新检查。')
          activate(close)
          await wait(()=>!watermarkDialog(),'请先关闭水印设置。')
          return
        }
        if(state!=='false' || attempt) stop('未能确认水印设置已保存，请检查后重试。')
        ctx.progress('已暂停。请阅读即梦提示，开启「导出内容去除AI生成水印」并保存。')
        let saved=false
        const save=await get(()=>button('保存设置',d),'保存设置')
        const confirm=e=>{if(e.isTrusted && switchIn(d)?.getAttribute('aria-checked')==='true') saved=true}
        save.addEventListener('click',confirm,true)
        try{
          await wait(()=>{ctx.assert();return !watermarkDialog()},'等待保存超时，请重新检查。',300000)
        }finally{save.removeEventListener('click',confirm,true)}
        if(!saved) stop('没有确认保存，已停止回传。')
        await sleep(550)
      }
    }catch(error){stop(error.message)}
  }

  function viewport(card){
    for(let p=card.parentElement;p;p=p.parentElement){
      if(/auto|scroll/.test(getComputedStyle(p).overflowY) && p.clientHeight>80) return p
    }
    return document.scrollingElement
  }
  const cards=()=>find(recordSelector).filter(card=>card.getAttribute('data-generated-record-key'))
  const lookup=key=>cards().find(card=>card.getAttribute('data-generated-record-key')===key)
  const visiblePlayers=card=>find(players,card).filter(v=>!v.error)
  async function scan(ctx){
    const first=await wait(()=>cards()[0],'当前对话没有可识别的生成记录。',4000)
    const view=ctx.view=viewport(first)
    const initial=ctx.originalTop=view.scrollTop
    const map=new Map()
    const collect=()=>{
      const page=cards()
      for(const card of page){
        const row=recordOf(card)
        const videos=visiblePlayers(card)
        const rect=card.getBoundingClientRect()
        const top=view.scrollTop+rect.top-view.getBoundingClientRect().top
        const prompt=card.querySelector('[class*="prompt-value-container-"]')?.innerText || row.text
        const old=map.get(row.key)
        if(old?.state==='success' && row.state==='unknown') continue
        const seconds=videos.map(v=>Number.isFinite(v.duration)?Math.round(v.duration):0)
        map.set(row.key,{...row,prompt,top,seconds,count:videos.length})
      }
      ctx.progress('正在扫描当前对话，已发现 '+map.size+' 条生成记录…')
      return page.map(c=>c.getAttribute('data-generated-record-key')).join(',')
    }
    // Move to the oldest page first. The virtualizer may prepend earlier records
    // and move scrollTop while it fetches history.
    try{
      for(const direction of [-1,1]){
        let stable=0,previous='',stuck=0
        for(let step=0;step<1500;step++){
          ctx.assert()
          if(!view.isConnected || view.clientHeight<1) stop('对话列表已改变，请重新扫描。')
          const before=view.scrollTop
          view.scrollTop+=direction*Math.max(70,view.clientHeight*0.65)
          await sleep(250)
          ctx.assert()
          const rows=collect()
          const edge=direction<0?view.scrollTop<2:view.scrollHeight-view.scrollTop-view.clientHeight<2
          const signature=[view.scrollHeight,rows,map.size].join('|')
          stable=edge && rows && previous===signature?stable+1:0
          stuck=!edge && Math.abs(view.scrollTop-before)<1?stuck+1:0
          previous=signature
          if(stable>=4) break
          if(step===1499 || stuck>8) stop('无法确认已扫描完整对话，请检查页面后重试。')
          if(edge) await sleep(200)
        }
        if(direction<0){
          map.clear()
          collect()
        }
      }
      const result=[]
      for(const row of [...map.values()].sort((a,b)=>a.top-b.top)){
        const {key,state,prompt,count,seconds}=row
        for(let index=0;index<Math.max(1,count);index++){
          const sourceKey=await sha(JSON.stringify(['jimeng',ctx.account,key,index]))
          const item={sourceKey,state,prompt,seconds:seconds[index]||0,index}
          if(state==='success' && count) ctx.items.set(sourceKey,{...row,index})
          else if(state==='success') item.state='unknown'
          result.push(item)
        }
      }
      return result
    }finally{if(view.isConnected && location.href===ctx.url) view.scrollTop=initial}
  }
  async function locate(ctx,sourceKey){
    ctx.assert()
    const row=ctx.items.get(sourceKey)
    if(!row || !ctx.view.isConnected) stop('成片列表已失效，请重新扫描。')
    let card=lookup(row.key)
    if(!card){
      ctx.view.scrollTop=Math.max(0,row.top-ctx.view.clientHeight*0.2)
      card=await wait(()=>lookup(row.key),'找不到原视频卡片，请重新扫描。',4000)
    }
    card.scrollIntoView({block:'center',behavior:'instant'})
    await sleep(350)
    ctx.assert()
    card=lookup(row.key)
    const videos=card && visiblePlayers(card)
    const now=card && recordOf(card)
    if(!now || now.state!=='success' || now.text!==row.text || videos.length!==row.count)
      throw Error('原卡片或提示词已变化，请重新扫描。')
    return {row,card,video:videos[row.index]}
  }
  async function download(ctx,sourceKey){
    ctx.file=null
    await verify(ctx)
    const {row,card,video}=await locate(ctx,sourceKey)
    const box=video.closest('[class*="video-card-"]')
    hover(box)
    hover(video)
    const control=await wait(()=>button('下载',box) || (row.count===1 && button('下载',card)),
      '未找到该成片的官方下载按钮。',4000)
    const nonce=crypto.randomUUID()
    const {port1,port2}=new MessageChannel()
    control.setAttribute('data-doerme-export',nonce)
    try{
      const file=await new Promise((resolve,reject)=>{
        const fail=message=>reject(Object.assign(Error(message),{stop:true}))
        const timer=setTimeout(()=>fail('官方下载未响应，请检查即梦页面并重试。'),95000)
        ctx.cancel=()=>fail('已停止回传。')
        ctx.cleanup=()=>clearTimeout(timer)
        let clicked=false
        port1.onmessage=({data})=>{
          try{
            ctx.assert()
            if(data.ready && !clicked){
              if(!control.isConnected || !box.contains(video) || lookup(row.key)!==card ||
                recordOf(card).text!==row.text || watermarkDialog()) return fail('页面已变化，已取消下载。')
              clicked=true
              control.click()
              return
            }
            if(data.error) return fail(data.error)
            if(!clicked || !(data.file instanceof Blob) || !data.file.size || data.file.size>1024**3)
              return fail('导出文件无效或超过 1 GB。')
            resolve(data.file)
          }catch(error){reject(error)}
        }
        window.postMessage({type:'doerme:export',key:row.key,nonce},location.origin,[port2])
      })
      ctx.assert()
      if(lookup(row.key)!==card) stop('即梦卡片已移出页面，请重新扫描。')
      ctx.file={sourceKey,file}
      return {size:file.size,type:file.type}
    }finally{
      ctx.cleanup?.()
      ctx.cancel=null
      control.removeAttribute('data-doerme-export')
      port1.postMessage('close')
      port1.close()
    }
  }

  async function action(ctx,m){
    ctx.assert()
    if(m.action==='scan'){
      if(!/^\/ai-tool\/generate(\/|$)/.test(location.pathname)) stop('请先打开一条即梦创作对话。')
      await verify(ctx)
      return scan(ctx)
    }
    if(m.action==='preview'){
      const {video}=await locate(ctx,m.sourceKey)
      video.muted=true
      await video.play().catch(()=>{throw Error('已定位成片，请在即梦页面点击播放。')})
      return true
    }
    if(m.action==='download') return download(ctx,m.sourceKey)
    if(m.action==='release'){ctx.file=null;return true}
    if(m.action==='chunk' && ctx.file?.sourceKey===m.sourceKey){
      const {file}=ctx.file
      const reader=new FileReader()
      return new Promise((resolve,reject)=>{
        reader.onload=()=>resolve(reader.result.split(',')[1])
        reader.onerror=()=>reject(Error('无法读取视频分块。'))
        reader.readAsDataURL(file.slice(m.offset,m.offset+768*1024))
      })
    }
    stop('回传数据已过期。')
  }
  chrome.runtime.onConnect.addListener(port=>{
    if(port.name!=='studio-returns' || port.sender?.url!==chrome.runtime.getURL('panel.html')) return
    if(busy || operation){port.postMessage({error:'当前页面正在处理其他任务。',stop:true});return}
    busy=true
    let closed=false,working=false
    const ctx={url:location.href,items:new Map(),assert(){
      if(closed || document.hidden || location.href!==ctx.url) stop('请回到原即梦对话，重新扫描后回传。')
    },progress(message){if(!closed) port.postMessage({progress:message})}}
    port.onDisconnect.addListener(()=>{
      closed=true
      ctx.file=null
      ctx.cancel?.()
      if(ctx.view?.isConnected && location.href===ctx.url) ctx.view.scrollTop=ctx.originalTop
      if(!working) busy=false
    })
    port.onMessage.addListener(async m=>{
      if(working || closed) return
      working=true
      try{
        const value=await action(ctx,m)
        if(!closed) port.postMessage({id:m.id,value})
      }catch(error){
        if(!closed) port.postMessage({id:m.id,error:error.message,stop:!!error.stop})
      }finally{working=false;if(closed) busy=false}
    })
  })
})()
