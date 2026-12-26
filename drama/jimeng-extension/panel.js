const local = 'http://127.0.0.1:4317'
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

async function request(path,body={}) {
  const response = await fetch(local+'/api/jimeng/panel/'+path,{
    method:'POST', credentials:'omit', redirect:'error', signal:AbortSignal.timeout(30000),
    headers:{'Content-Type':'application/json','X-Drama':'local'}, body:JSON.stringify(body)
  }).catch(()=>{throw Error('连接不到本机片场，请启动 DoermeVideo 后点右上角刷新。')})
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
  refresh.disabled=value
  script.disabled=value || !scripts.length
  episode.disabled=value || !episode.options.length
  clips.inert=value
  insert.disabled=value || !selected || !!selected.issue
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
    status(clip.issue || '插入到当前标签页的空白草稿，生成需手动确认。',clip.issue?'error':'')
  } else status(!scripts.length?'片场暂无剧本。':!episode.value?'该剧本暂无剧集。':'本集暂无片段。')
  insert.disabled=pending || !clip || !!clip.issue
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
  if (pending || !selected || selected.issue) return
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
insert.onclick=insertSelected
load()
