if(isNas){
  const scanButton=byId('scanReturns'),area=byId('returns'),list=byId('returnList')
  const go=byId('returnGo'),all=byId('returnAll'),retry=byId('returnRetry')
  const back=byId('returnBack'),stop=byId('returnStop'),meter=byId('returnProgress')
  const notes=byId('returnStatus')
  const message=(text,error=false)=>{
    notes.textContent=text
    notes.dataset.error=String(error)
  }
  const skip={pending:'排队或生成中',failed:'生成失败',cancelled:'生成已取消',unknown:'未识别到成片'}
  let session
  const done=row=>!!row.saved || row.state!=='success'
  const eligible=row=>!done(row) && !!row.clip
  const chosen=row=>eligible(row) && row.check.checked
  function reviewSummary(){
    const {rows}=session
    const n=rows.filter(eligible).length,need=rows.filter(r=>!done(r)&&!r.clip).length
    const saved=rows.filter(r=>r.saved).length,unknown=rows.filter(r=>!r.saved && r.state==='unknown').length
    const skipped=rows.length-n-need-saved-unknown
    message(rows.length?'已确认去除 AI 生成水印 · 保留即梦品牌水印\n已匹配 '+n+' 条，待手选 '+need+' 条，已上传 '+saved+' 条。'+
      (unknown?'\n未识别到成片 '+unknown+' 条。':'')+(skipped?' 其他跳过 '+skipped+' 条。':''):'当前对话暂无成片。')
  }
  function update(){
    const {rows,working,blocked}=session
    const ready=rows.filter(eligible),selected=rows.filter(chosen)
    all.checked=ready.length>0 && ready.length===selected.length
    all.indeterminate=selected.length>0 && !all.checked
    all.disabled=working || blocked || !ready.length
    go.disabled=working || blocked || !selected.length
    go.textContent='确认回传'+(selected.length?'（'+selected.length+'）':'')
    back.disabled=working
    stop.hidden=!working
    retry.hidden=working || blocked || !selected.some(row=>row.failed)
    list.inert=working || blocked
    for(const row of rows){
      const finished=done(row)
      row.check.disabled=!eligible(row)
      row.target.disabled=finished
      row.label.textContent=row.saved || skip[row.state] || row.failed || (row.clip?'待回传':'待手选片段')
      row.el.dataset.tone=row.saved?'ok':row.failed?'error':!row.clip?'warn':''
    }
  }
  function end(s){
    if(session!==s) return
    session=null
    s.controller.abort()
    s.port?.disconnect()
    s.reject?.(Error('已停止回传。'))
    s.unlock()
    area.hidden=true
    for(const el of [clips,byId('clipHeading'),document.querySelector('footer')]) el.hidden=false
    list.replaceChildren()
    lock(false)
  }
  function failed(s,error){
    if(session!==s) return
    s.blocked=true
    s.working=false
    meter.hidden=true
    message(error.message+' 请返回片段后重新扫描。',true)
    update()
  }
  async function connect(s){
    const tab=await activeTab()
    if(session!==s) return
    const port=s.port=chrome.tabs.connect(tab.id,{frameId:0,name:'studio-returns'})
    let id=0
    port.onDisconnect.addListener(()=>{
      if(session!==s) return
      const error=Error('即梦页面连接已断开。')
      s.reject?.(error)
      failed(s,error)
    })
    port.onMessage.addListener(m=>{
      if(session!==s) return
      if(m.progress){message(m.progress);return}
      if(m.id!==id && m.id!==undefined) return
      if(m.error) s.reject?.(Object.assign(Error(m.error),{stop:m.stop}))
      else s.resolve?.(m.value)
    })
    s.ask=async(action,fields={})=>{
      if(session!==s || s.blocked) throw Object.assign(Error('操作中断。'),{stop:true})
      return new Promise((resolve,reject)=>{
        s.reject=reject
        s.resolve=resolve
        port.postMessage({id:++id,action,...fields})
      })
    }
    s.check=async()=>{
      const current=await activeTab().catch(()=>null)
      if(session!==s || s.blocked || current?.id!==tab.id || current?.url!==tab.url)
        throw Object.assign(Error('已切换标签页或对话。'),{stop:true})
    }
  }
  const element=(tag,text)=>{
    const el=document.createElement(tag)
    if(text) el.textContent=text
    return el
  }
  function buildRow(s,item,index,saved){
    const el=element('article'),top=element('div'),label=element('small')
    const check=element('input'),target=element('select')
    const clip=saved?s.catalog.find(c=>c.id===saved.clipId):matchReturn(item,s.catalog)
    const row={...item,el,label,check,target,clip,saved:saved?'已上传':''}
    check.type='checkbox'
    check.checked=!!clip && !saved
    check.setAttribute('aria-label','选择成片 '+(index+1))
    check.onchange=update
    const title='成片 '+number(index+1)+(item.seconds?' · '+item.seconds+' 秒':'')
    top.append(check,element('strong',title),label)
    const excerpt=clip?.prompt || item.prompt.slice(Math.max(0,item.prompt.search(/片段\s*\d+\s*[「『“]/)))
    const detail=element('p',excerpt || '未读到提示词')
    detail.title=item.prompt
    if(item.state==='success'){
      const preview=element('button','定位预览')
      preview.onclick=async()=>{
        s.working=true
        update()
        try{
          await s.check()
          const playing=await s.ask('preview',{sourceKey:item.sourceKey})
          message(playing?'已在原对话中播放 '+title+'。':'已定位 '+title+'，请在即梦页面点击播放。')
        }catch(error){if(session===s) message(error.message,true)}
        finally{if(session===s){s.working=false;update()}}
      }
      top.append(preview)
      target.setAttribute('aria-label',title+' 对应片段')
      target.append(new Option('请选择本集片段',''),...s.catalog.map(c=>new Option(number(c.position)+'　'+c.title+' · '+c.seconds+' 秒',c.id)))
      target.value=clip?.id || ''
      target.onchange=()=>{
        row.clip=s.catalog.find(c=>c.id===Number(target.value))
        row.failed=''
        check.checked=!!row.clip
        reviewSummary()
        update()
      }
      el.append(top,detail,target)
    }else el.append(top,detail)
    list.append(el)
    return row
  }
  async function scan(){
    if(pending || hasQueue() || session || !episode.value) return
    const s=session={controller:new AbortController(),working:true,rows:[],episodeId:Number(episode.value)}
    const untilClosed=new Promise(resolve=>{s.unlock=resolve})
    lock(true)
    for(const el of [clips,byId('clipHeading'),document.querySelector('footer')]) el.hidden=true
    area.hidden=false
    meter.hidden=true
    byId('returnAllRow').hidden=true
    byId('returnHeading').textContent='回传视频到片场'
    message('正在核对当前对话和水印设置…')
    update()
    try{
      const current=await chrome.storage.session.get('queue')
      if(current.queue && !['done','stopped'].includes(current.queue.phase)) throw Error('请先停止连续生成。')
      const plan=await request('returns/plan',{episodeId:s.episodeId})
      if(plan.episodeId!==s.episodeId || !plan.clips.length) throw Error('本集暂无片段。')
      if(session!==s) return
      s.catalog=plan.clips
      await connect(s)
      if(session!==s) return
      const rows=await s.ask('scan')
      await s.check()
      const saved=new Map(plan.imported.map(i=>[i.sourceKey,i]))
      s.rows=rows.map((item,i)=>buildRow(s,item,i,saved.get(item.sourceKey)))
      byId('returnAllRow').hidden=!s.rows.length
      reviewSummary()
      s.working=false
      update()
    }catch(error){failed(s,error)}
    await untilClosed
  }
  async function upload(s,row,progress){
    const sourceKey=row.sourceKey
    const headers=await studioHeaders().catch(e=>{throw Object.assign(e,{stop:true})})
    await s.check()
    const {size,type}=await s.ask('download',{sourceKey})
    const parts=[]
    try{
      let offset=0
      while(offset<size){
        const data=await s.ask('chunk',{sourceKey,offset})
        const raw=atob(data)
        if(!raw.length || offset+raw.length>size) throw Error('视频分块异常。')
        const bytes=new Uint8Array(raw.length)
        for(let i=0;i<raw.length;i++) bytes[i]=raw.charCodeAt(i)
        parts.push(new Blob([bytes]))
        offset+=bytes.length
        progress(offset/size*0.65)
      }
    }finally{
      if(session===s && !s.blocked) await s.ask('release')
    }
    await s.check()
    const form=new FormData()
    for(const [key,value] of Object.entries({sourceKey,episodeId:s.episodeId,clipId:row.clip.id,
      revision:row.clip.revision,watermark:'confirmed'})) form.append(key,value)
    form.append('file',new Blob(parts,{type}),'jimeng.mp4')
    progress(0.7)
    const response=await fetch(local+'/api/jimeng/panel/returns/import',{
      method:'POST',headers,body:form,redirect:'error',credentials:'omit',
      signal:AbortSignal.any([s.controller.signal,AbortSignal.timeout(240000)])
    }).catch(()=>{throw Object.assign(Error('上传中断，请检查 NAS 连接。'),{stop:true})})
    const data=await response.json().catch(()=>null)
    if(!response.ok || !data?.videoId || data.clipId!==row.clip.id)
      throw Object.assign(Error(data?.error || '未收到片场保存确认。'),{stop:[401,403,404].includes(response.status)})
    row.saved=data.duplicate?'已上传 · 跳过重复':'已回传'
    row.check.checked=false
  }
  async function submit(failedOnly){
    const s=session
    if(!s || s.working || s.blocked) return
    const rows=s.rows.filter(row=>chosen(row) && (!failedOnly || row.failed))
    if(!rows.length) return
    s.working=true
    meter.hidden=false
    meter.max=rows.length
    meter.value=0
    update()
    let count=0
    for(const [i,row] of rows.entries()){
      if(session!==s || s.blocked) return
      row.failed=''
      row.el.scrollIntoView({block:'nearest'})
      const prefix=(i+1)+' / '+rows.length+' · 第 '+number(row.clip.position)+' 段'
      message(prefix+' · 检查水印并下载…')
      try{
        await upload(s,row,n=>{
          if(session!==s) return
          meter.value=i+n
          message(prefix+(n<0.7?' · 正在读取视频…':' · 正在上传到 NAS…'))
        })
        count++
      }catch(error){
        row.failed=error.message
        if(error.stop){failed(s,error);return}
      }
      if(session!==s || s.blocked) return
      meter.value=i+1
      update()
    }
    s.working=false
    message('回传完成 · 新增 '+rows.filter(r=>r.saved==='已回传').length+' 条，重复 '+rows.filter(r=>r.saved?.includes('重复')).length+' 条，失败 '+(rows.length-count)+' 条。',count!==rows.length)
    update()
  }
  scanButton.hidden=false
  scanButton.onclick=()=>exclusiveStudio(scan).catch(error=>status(error.message,'error'))
  stop.onclick=back.onclick=()=>{end(session);status('已返回片段。已保存的视频会在下次扫描时自动跳过。')}
  go.onclick=()=>submit(false)
  retry.onclick=()=>submit(true)
  all.onchange=()=>{for(const row of session.rows) row.check.checked=eligible(row)&&all.checked;update()}
}
