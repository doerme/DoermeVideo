const jimeng = 'https://jimeng.jianying.com'
const byId = id=>document.getElementById(id)
const script = byId('script')
const episode = byId('episode')
const clips = byId('clips')
const insert = byId('insert')
const refresh = byId('refresh')
const statusLine = byId('status')
let scripts = []
let selected
let pending = false

// 只复用片场弹窗，保留原窗口里的即梦草稿和当前标签页。
const studioButton = byId('studio')
let studioWindowId
let refreshQueued = false

async function openStudio() {
  studioButton.disabled = true
  try {
    const popups = await chrome.windows.getAll({windowTypes:['popup'], populate:true})
    const existing = popups.find(win=>win.tabs?.some(tab=>{
      const url = tab.url || tab.pendingUrl
      return url && new URL(url).origin === local
    }))
    if (existing) {
      studioWindowId = existing.id
      if (existing.state === 'minimized') await chrome.windows.update(existing.id,{state:'normal'})
      await chrome.windows.update(existing.id,{focused:true})
      return
    }
    const width = Math.min(1440,screen.availWidth)
    const height = Math.min(960,screen.availHeight)
    const popup = await chrome.windows.create({
      type:'popup', url:local+'/', focused:true, width, height,
      left:screen.availLeft+Math.floor((screen.availWidth-width)/2),
      top:screen.availTop+Math.floor((screen.availHeight-height)/2)
    })
    studioWindowId = popup.id
  } catch {
    status('无法打开片场窗口，请重试。','error')
  } finally {
    studioButton.disabled = false
  }
}

function refreshCatalog() {
  if (pending || hasQueue()) refreshQueued = true
  else load()
}
studioButton.onclick = openStudio
chrome.windows.onRemoved.addListener(id=>{
  if (id !== studioWindowId) return
  studioWindowId = undefined
  refreshCatalog()
})

async function request(path,body={}) {
  const headers=await studioHeaders()
  const response = await fetch(local+'/api/jimeng/panel/'+path,{
    method:'POST', credentials:'omit', redirect:'error', signal:AbortSignal.timeout(30000),
    headers:{'Content-Type':'application/json',...headers}, body:JSON.stringify(body)
  }).catch(()=>{throw Error('连接不到片场，请检查服务后点右上角刷新。')})
  if(response.status===401) throw Error('登录已过期，请点「打开片场」重新登录。')
  const data = await response.json().catch(()=>null)
  if (!response.ok || !data) throw Error(data?.error || '请重启片场服务以加载新版接口。')
  return data
}
function status(message,state='') {
  statusLine.textContent=message
  statusLine.dataset.state=state
}
function lock(value) {
  pending=value
  renderQueue()
  value=!!(value || hasQueue())
  if (!value && refreshQueued) {
    refreshQueued=false
    queueMicrotask(load)
  }
  refresh.disabled=value
  script.disabled=value || !scripts.length
  episode.disabled=value || !episode.options.length
  clips.inert=value
  insert.disabled=value || !selected || !!selected.issue
  byId('scanReturns').disabled=value || !episode.value
}
function options(select,rows,preferred,label) {
  select.replaceChildren(...rows.map(row=>new Option(label(row),row.id)))
  if (rows.some(row=>row.id===preferred)) select.value=preferred
}
const number = value=>String(value).padStart(2,'0')
function choose(clip) {
  selected=clip
  for (const button of clips.children) button.setAttribute('aria-pressed',String(button.value===String(clip?.id)))
  byId('details').hidden=!clip
  if (clip) {
    byId('title').textContent=number(clip.position)+'　'+clip.title
    byId('settings').textContent=[clip.aspect || '沿用即梦画幅',clip.seconds+' 秒',clip.count+' 张参考图',clip.status].join('  ·  ')
    byId('preview').textContent=clip.preview
    status(clip.issue || '开启「0积分畅用」且报价为 0 时，插入完成后自动发送。',clip.issue?'error':'')
  } else status(!scripts.length?'片场暂无剧本。':!episode.value?'该剧本暂无剧集。':'本集暂无片段。')
  insert.disabled=pending || hasQueue() || !clip || !!clip.issue
  renderQueue()
  if (script.value) chrome.storage.local.set({selection:{script:+script.value,episode:+episode.value,clip:clip?.id}})
}
const episodes = ()=>scripts.find(s=>s.id===Number(script.value))?.episodes || []
function renderClips(preferred) {
  const rows=episodes().find(e=>e.id===Number(episode.value))?.clips || []
  byId('total').textContent=rows.length+' 个片段'
  clips.replaceChildren()
  for (const row of rows) {
    const button=document.createElement('button')
    button.value=row.id
    const index=document.createElement('b')
    index.textContent=number(row.position)
    const title=document.createElement('span')
    title.textContent=row.title
    const length=document.createElement('small')
    length.textContent=row.seconds+' 秒'
    button.title=row.title
    button.append(index,title,length)
    button.onclick=()=>choose(row)
    clips.append(button)
  }
  choose(rows.find(row=>row.id===preferred) || rows[0])
  clips.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest'})
}
function renderEpisodes(selection={}) {
  options(episode,episodes(),selection.episode,e=>'第 '+number(e.number)+' 集　'+e.title)
  episode.disabled=!episode.value
  renderClips(selection.clip)
}
async function load() {
  lock(true)
  status('正在读取片场…')
  try {
    const [{selection={}},catalog]=await Promise.all([chrome.storage.local.get('selection'),request('catalog')])
    scripts=catalog.scripts
    options(script,scripts,selection.script,s=>s.name)
    renderEpisodes(selection)
  } catch(error) {
    scripts=[]
    script.replaceChildren()
    renderEpisodes()
    status(error.message,'error')
  } finally { lock(false) }
}
async function activeTab() {
  const [tab]=await chrome.tabs.query({active:true,currentWindow:true})
  if (!tab?.url?.startsWith(jimeng+'/ai-tool/') || !/^\/ai-tool\/(home|generate)(\/|$)/.test(new URL(tab.url).pathname))
    throw Error('请切到即梦首页或对话页，选择「视频生成 → 全能参考」。')
  return tab
}
async function insertSelected() {
  if (pending || hasQueue() || !selected || selected.issue) return
  lock(true)
  status('正在准备素材，请保持当前即梦页面打开…')
  try {
    const tab=await activeTab()
    const task=await request('clip/'+selected.id,{revision:selected.revision})
    const current=await activeTab()
    if (tab.id!==current.id || tab.url!==current.url) throw Error('当前标签页已切换，请确认后再插入。')
    status('正在插入片段，请等素材关联完成…')
    const response=await chrome.tabs.sendMessage(tab.id,{type:'insertClip',task},{frameId:0})
      .catch(()=>{throw Error('未连接到即梦，请检查草稿并刷新即梦页面后重试。')})
    if (!response?.summary) throw Error(response?.error || '请检查即梦页面的插入结果。')
    status(response.summary,'done')
  } catch(error) {
    status(error.message,'error')
  } finally { lock(false) }
}
script.onchange=()=>renderEpisodes()
episode.onchange=()=>renderClips()
refresh.onclick=load
insert.onclick=()=>exclusiveStudio(insertSelected).catch(error=>status(error.message,'error'))


const startQueue=byId('startQueue')
const toggleQueue=byId('toggleQueue')
const stopQueue=byId('stopQueue')
const queueProgress=byId('queueProgress')
let queue
const hasQueue=()=>queue && !['stopped','done'].includes(queue.phase)
function renderQueue() {
  const active=!!hasQueue()
  const list=episodes().find(e=>e.id===Number(episode.value))?.clips || []
  const remaining=selected?list.length-list.indexOf(selected):0
  startQueue.textContent=remaining>0?'从此段连续生成（'+remaining+' 段）':'从此段连续生成'
  startQueue.hidden=active
  startQueue.disabled=pending || active || !selected || !!selected.issue
  byId('queueActions').hidden=!active
  queueProgress.hidden=!queue
  byId('details').hidden=active || !selected
  byId('status').hidden=active
  insert.hidden=active
  insert.style.display=active?'none':''
  const row=queue?.rows[queue.index]
  for (const button of clips.children) button.toggleAttribute('data-current',active && +button.value===row.id)
  if (!queue) return
  const mode=queue.paused?'已暂停':queue.phase==='done'?'已完成':queue.phase==='stopped'?'已停止':'连续生成中'
  queueProgress.dataset.paused=String(!!queue.paused)
  queueProgress.textContent=mode+' · 第 '+number(row.position)+' 段（'+(queue.index+1)+' / '+queue.rows.length+'）\n'+
    row.title+'\n'+queue.message
  toggleQueue.disabled=queue.detached || (queue.paused && queue.phase==='preparing')
  toggleQueue.textContent=queue.paused ? queue.phase==='failed'?'手动重试此段':'继续' : '暂停'
}
function showQueue(value) {
  const moved=queue?.index!==value?.index || queue?.run!==value?.run
  queue=value
  lock(pending)
  if (moved && hasQueue()) clips.querySelector('[data-current]')?.scrollIntoView({block:'nearest'})
}
async function controlQueue(action) {
  try {
    const fields={type:'clipQueue',action,run:queue?.run}
    if (action==='start') {
      if (pending || hasQueue() || !selected || selected.issue) return
      const rows=episodes().find(e=>e.id===Number(episode.value))?.clips || []
      const start=rows.findIndex(row=>row.id===selected.id)
      if (start<0) throw Error('请重新选择起始片段。')
      fields.rows=rows.slice(start).map(({id,position,title,revision,issue})=>({id,position,title,revision,issue}))
      const tab=await activeTab()
      fields.tabId=tab.id
      fields.url=tab.url
    }
    const result=await chrome.runtime.sendMessage(fields)
    if (result?.error) throw Error(result.error)
  } catch(error) {
    if (hasQueue()) queueProgress.textContent+='\n'+error.message
    else status(error.message,'error')
  }
}
startQueue.onclick=()=>controlQueue('start')
toggleQueue.onclick=()=>controlQueue(queue.paused?'resume':'pause')
stopQueue.onclick=()=>controlQueue('stop')
chrome.storage.onChanged.addListener((changes,area)=>{
  if(area==='session' && changes.panelKey?.newValue) refreshCatalog()
  if (area==='session' && changes.queue) showQueue(changes.queue.newValue)
})
chrome.storage.session.get('queue').then(data=>showQueue(data.queue))
load()
