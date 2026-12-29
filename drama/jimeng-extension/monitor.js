// Isolated content script. Only the originating document receives queue commands.
const recordSelector='[data-generated-record-key]'
const canonical=text=>text.replace(/[\s\u200b\ufeff]/g,'')
function recordOf(card) {
  const body=card.querySelector('[data-generated-record-body]')
  const prompt=card.querySelector('[class*="prompt-value-container-"]') ||
    card.querySelector('[class*="prompt-"]:not([class*="suffix-labels"])')
  const status=body?.innerText || ''
  const player=body?.querySelector('[class*="video-card-"] video:not([class*="loading-animation"])')
  let state='unknown'
  if (/生成已取消|已取消生成|任务已取消/.test(status)) state='cancelled'
  else if (/生成失败|生成出错|生成未通过|审核未通过|未通过审核|生成异常/.test(status)) state='failed'
  else if (/\d+(?:\.\d+)?\s*%|等待提交|排队|生成中|队列中|正在生成|取消生成|处理中/.test(status)) state='pending'
  else if (player && !player.error) state='success'
  return {key:card.getAttribute('data-generated-record-key'),
    handoff:card.getAttribute('data-generated-record-handoff-key'),
    text:canonical(prompt?.innerText || ''), state}
}
const records=()=>find(recordSelector).map(recordOf).filter(r=>r.key)
function inspectRecords(track,rows,now) {
  const elapsed=now-track.since
  const matches=rows.filter(row=>track.key
    ? row.key===track.key || (track.handoff && row.handoff===track.handoff)
    : !track.before.includes(row.key) && (!row.handoff || !track.before.includes(row.handoff)) &&
      row.text===track.text)
  if (matches.length>1 || matches.some(row=>row.text && row.text!==track.text))
    return {state:'pause',message:'任务与提示词无法唯一对应，请核对原页面。'}
  const row=matches[0]
  if (!row || !row.text) {
    if (track.completeAt) track={...track,completeAt:0}
    if (elapsed>90000) return {state:'pause',message:'未找到本段任务，请回到原页核对任务卡片后继续。'}
    return {state:'waiting',track,message:'正在查找与本段提示词一致的新任务…'}
  }
  // Scrolling can reveal older clips with the exact same prompt. Only bind a new
  // task after seeing it in the submission queue or in progress.
  if (!track.key && ['success','failed'].includes(row.state)) {
    if (elapsed>90000) return {state:'pause',message:'仅找到已结束的同名任务，无法确认本次提交，已暂停。'}
    return {state:'waiting',track,message:'等待本次新任务进入队列…'}
  }
  const next={...track,key:row.key,handoff:row.handoff || track.handoff,before:[],since:now}
  if (row.state==='cancelled') return {state:'pause',message:'即梦任务已取消，请核对后停止本轮。'}
  if (row.state==='failed') return {state:'failed',message:'即梦显示生成失败。'}
  if (row.state==='success') {
    // Require the same finished record on consecutive checks.
    if (track.completeAt && now-track.completeAt>=2000) return {state:'success'}
    return {state:'waiting',track:{...next,completeAt:track.completeAt || now},message:'已检测到成片，正在复核…'}
  }
  if (row.state==='unknown' && now-(track.unknownAt || now)>90000)
    return {state:'pause',message:'暂时读不到任务状态，请核对即梦任务卡片。'}
  return {state:'waiting',track:{...next,completeAt:0,unknownAt:row.state==='unknown'?track.unknownAt || now:0},
    message:row.state==='pending'?'已提交，等待即梦出片…':'正在确认视频结果…'}
}

function queueField() {
  const fields=find('[contenteditable="true"],[contenteditable="plaintext-only"]').map(videoEditor).filter(Boolean)
  if (fields.length!==1) throw Error('请在原即梦页只保留一个「视频生成 → 全能参考」编辑框。')
  return fields[0]
}

function promptSignature(editor) {
  const tags=find('[contenteditable="false"],button,[role="button"]',editor)
    .map(el=>el.getAttribute('aria-label') || el.innerText || el.title).filter(Boolean)
  const images=find('img,video,audio',editor).map(mediaSource)
  return JSON.stringify([editor.innerText,tags,images])
}

const traySignature=({media,images,present})=>JSON.stringify([media,images,present])
const hasMaterials=(tray,draft)=>tray.present || draft?.thumbnails?.some(src=>tray.images.includes(src))
function queueDraft(field,url,emptyImages) {
  const tray=referenceTray(field)
  // The toolbar can contain permanent icons. Only wait for images added by this clip.
  const thumbnails=tray.images.filter(src=>!emptyImages.includes(src))
  return {url,prompt:promptSignature(field.editor),tray:traySignature(tray),thumbnails}
}

function clearPrompt(editor,draft) {
  editor.focus()
  const range=document.createRange()
  range.selectNodeContents(editor)
  const selection=getSelection()
  selection.removeAllRanges()
  selection.addRange(range)
  if (selection.anchorNode && editor.contains(selection.anchorNode) && editor.contains(selection.focusNode)) {
    if (document.execCommand('delete')) return
    if (document.hidden && promptSignature(editor)===draft.prompt) {
      // ProseMirror handles a selected range through its own Backspace keymap.
      editor.dispatchEvent(new KeyboardEvent('keydown',{key:'Backspace',code:'Backspace',
        keyCode:8,which:8,bubbles:true,cancelable:true}))
      return
    }
  }
  throw Error('无法清理上一段原稿，请手动核对输入框。')
}

async function clearPrevious(field,draft,guard) {
  const {editor}=field
  const changed='发现手动草稿或参考素材变化，已保留。请处理并清空输入框后继续。'
  const remaining='顶部仍有上一段参考素材，请核对并点击「清空素材」后继续。'
  let tray=referenceTray(field)
  const prompt=promptIssue(editor)
  if (!prompt && !hasMaterials(tray,draft)) return
  // The site may already have cleared the prompt while retaining the entire strip.
  // Never take an empty prompt or a generic clear button as proof of ownership.
  if (!draft || draft.url!==location.href || traySignature(tray)!==draft.tray) throw Error(changed)
  if (tray.clear.length>1) throw Error(remaining)
  if (prompt) {
    if (promptSignature(editor)!==draft.prompt) throw Error(changed)
    clearPrompt(editor,draft)
    await wait(()=>{
      guard.assert()
      return !promptIssue(editor)
    },'上一段提示词未清空，请核对输入框后继续。',3000)
    await sleep(350)
  } else if (!draft.thumbnails.length && !tray.media.length) throw Error(changed)
  guard.assert()
  tray=referenceTray(field)
  if (promptIssue(editor)) throw Error(changed)
  if (!hasMaterials(tray,draft)) return
  if (traySignature(tray)!==draft.tray) throw Error(changed)
  if (tray.clear.length!==1 || !enable(tray.clear[0])) throw Error(remaining)
  tray.clear[0].click()
  await wait(()=>{
    guard.assert()
    if (promptIssue(editor)) throw Error(changed)
    return !hasMaterials(referenceTray(field),draft)
  },remaining,5000)
}

let operation
let pollTimer
function monitorQueue() {
  clearInterval(pollTimer)
  pollTimer=setInterval(async()=>{
    try {
      const reply=await send('clipQueue',{action:'pulse'})
      if (!reply?.active) clearInterval(pollTimer)
    } catch { clearInterval(pollTimer) }
  },5000)
}

function guardQueue(message,field) {
  const url=message.url || location.href
  const guard={cancelled:false}
  operation=guard
  guard.assert=()=>{
    if (guard.cancelled || location.href!==url || !field.editor.isConnected ||
        videoEditor(field.editor)?.box!==field.box)
      throw Error('操作已中断，或页面、草稿已变化。请核对当前片段。')
  }
  guard.signal=async(action,fields={})=>{
    guard.assert()
    const response=await send('clipQueue',{action,run:message.run,attempt:message.attempt,...fields})
    if (!response?.ok) throw Error('队列连接已中断，请检查进度。')
    guard.assert()
  }
  guard.submit=async(row,labels)=>{
    const {editor,box}=field
    const draft=queueDraft(field,url,guard.emptyImages)
    await guard.signal('draft',{draft})
    const validate=()=>{
      guard.assert()
      if (promptSignature(editor)!==draft.prompt || traySignature(referenceTray(field))!==draft.tray ||
          !labels.every(label=>tag(editor,label)) ||
          (row.aspect && readAspect(box)!==row.aspect) || readSeconds(box)!==row.seconds)
        throw Error('草稿、引用或参数已变化，已暂停。')
      const result=freeGenerateButton(box)
      if (!result.submit) throw Error(result.reason+'。请核对报价后继续。')
      return result.submit
    }
    await sleep(800)
    const first=validate()
    await sleep(400)
    if (validate()!==first) throw Error('生成按钮已变化，请核对。')
    const baseline=records()
    const before=baseline.flatMap(r=>[r.key,r.handoff]).filter(Boolean)
    const track={before,text:canonical(editor.innerText),since:Date.now(),url}
    if (!track.text) throw Error('提示词为空，请核对。')
    if (baseline.some(r=>r.text===track.text && ['pending','unknown'].includes(r.state)))
      throw Error('已有相同提示词的任务在排队或生成，请核对后继续。')
    await guard.signal('commit',{track})
    try {
      if (validate()!==first) throw Error('生成按钮已变化，请核对。')
    } catch(error) {
      // We still know that no click happened. Only this path may undo a commit.
      await send('clipQueue',{action:'unsubmitted',run:message.run,attempt:message.attempt,
        reason:error.message}).catch(()=>{})
      throw error
    }
    first.click()
    return '已按 0 积分提交，等待本段出片。'
  }
  return guard
}

async function runClip(message) {
  if (location.href!==message.url) throw Error('页面已切换，请回到启动时的即梦页面后继续。')
  if (busy || operation) throw Error('当前页面正在处理其他素材，请稍后继续。')
  const field=queueField()
  const guard=guardQueue(message,field)
  guard.run=message.run
  const interrupt=event=>{
    if (event.isTrusted && field.box.contains(event.target)) guard.cancelled=true
  }
  const events=['beforeinput','pointerup','paste','drop','pointerdown','keydown','compositionstart','cut']
  for (const name of events) document.addEventListener(name,interrupt,true)
  try {
    await guard.signal('check')
    await clearPrevious(field,message.draft,guard)
    await sleep(350)
    guard.assert()
    const tray=referenceTray(field)
    if (hasMaterials(tray,message.draft) || promptIssue(field.editor))
      throw Error('仍有草稿或参考素材，请手动核对后继续。')
    guard.emptyImages=tray.images
    const result=await insertClip(field,{panelTask:message.task,guard})
    if (result.error) throw Error(result.error)
    return {clicked:true}
  } finally {
    for (const name of events) document.removeEventListener(name,interrupt,true)
    operation=null
  }
}

async function queueMessage(message) {
  if (message.action==='identify') {
    queueField()
    return send('clipQueue',{action:'identity'})
  }
  if (message.action==='cancel') {
    if (operation?.run===message.run) operation.cancelled=true
    return {ok:true}
  }
  monitorQueue()
  if (message.action==='inspect') {
    const {track}=message
    const changed=track.url!==location.href
    // The first submission may route home to a conversation in the same document.
    if (changed && (track.key || !new URL(track.url).pathname.endsWith('/home') ||
        !location.pathname.includes('/generate'))) throw Error('页面已变化，请回到原对话后继续。')
    const result=inspectRecords(track,records(),Date.now())
    if (changed && result.track?.key) result.track.url=location.href
    return result
  }
  if (message.action==='submit') return runClip(message)
  throw Error('无法识别连续生成指令。')
}
chrome.runtime.onMessage.addListener((message,sender,respond)=>{
  if (message.type!=='clipQueue' || sender.id!==chrome.runtime.id) return
  queueMessage(message).then(respond,error=>respond({error:error.message}))
  return true
})

document.addEventListener('DOMContentLoaded',()=>{
  void send('clipQueue',{action:'loaded'}).catch(()=>{})
},{once:true})
