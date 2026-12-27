const send = async (type,fields={}) => {
  const response = await chrome.runtime.sendMessage({type,...fields})
  if (response?.error) throw Error(response.error)
  return response
}
const sleep = ms=>new Promise(resolve=>setTimeout(resolve,ms))
async function wait(find, message, timeout=10000) {
  const end=Date.now()+timeout
  do {
    const result=find()
    if (result) return result
    await sleep(150)
  } while (Date.now()<end)
  throw Error(message)
}
const visible = el=>!!el?.getClientRects().length
const find = (selector,root=document)=>[...root.querySelectorAll(selector)].filter(visible)
const caption = el=>(el.innerText || el.getAttribute('aria-label') || el.title || '').trim()
const named = (label,selector='button,[role="button"]',root=document)=>
  find(selector,root).find(el=>caption(el)===label || el.getAttribute('aria-label')===label)
const button = (label,root)=>named(label,undefined,root)
const option = label=>find('[role="option"]').filter(el=>caption(el).split(/\s*更多 ·/)[0].trim()===label || el.getAttribute('aria-label')===label)
const dialog = ()=>find('[role="dialog"],dialog').find(el=>el.innerText.includes('设置主体'))
const page = ()=>document.body?.innerText || ''
const get = (find,label,timeout)=>wait(find,'未找到'+label+'，请检查即梦页面。',timeout)
const enable = el=>el && !el.disabled && el.getAttribute('aria-disabled')!=='true'
let busy=false
let panel
function notice(message,action,cancel) {
  if (!panel) {
    panel=document.createElement('div')
    panel.style.cssText='position:fixed;top:85px;right:24px;width:340px;z-index:2147483647;background:#222133;color:#fff;border:1px solid #77738b;padding:16px;border-radius:12px;font:14px/1.7 sans-serif;white-space:pre-wrap;overflow-wrap:anywhere;box-shadow:0 8px 30px #0005'
    document.body.append(panel)
  }
  panel.replaceChildren(document.createTextNode(message))
  function add(text,fn) {
    const btn=document.createElement('button')
    btn.textContent=text
    btn.style.cssText='margin:12px 8px 0 0;background:#ece9ff;color:#302359;border:0;border-radius:6px;cursor:pointer;padding:6px 12px'
    btn.onclick=fn
    panel.append(btn)
  }
  if (action) add('确认上传',action)
  add(cancel?'取消上传':'关闭',()=>{
    panel.remove()
    panel=null
    if (cancel) cancel()
  })
}

function accountLabel(uid) {
  // Some versions render the menu in a portal with separate wrappers for each action.
  const position=uid.getBoundingClientRect()
  const nearby=find('button,[role="button"]').filter(el=>{
    const bounds=el.getBoundingClientRect()
    const gap=position.left-bounds.right
    return el!==uid && gap>=-2 && gap<220 &&
      Math.abs(bounds.top+bounds.height/2-position.top-position.height/2)<12
  })
  const label=nearby.reverse().map(caption).find(text=>text && text.length<=40 &&
    !/^(CLI|个人主页|个人空间|复制 UID|登录|退出登录|\d+)$/.test(text))
  if (label) return label
  // Keep the lookup inside the profile menu, even when the UID icon is nested.
  for (let node=uid; node.parentElement && node.parentElement!==document.body; node=node.parentElement) {
    const group=node.parentElement
    if (group.querySelector('a[href*="/ai-tool/install"]')) break
    for (let sibling=node.previousElementSibling; sibling; sibling=sibling.previousElementSibling) {
      if (!visible(sibling) || sibling.matches('a') || sibling.querySelector('a')) continue
      const text=caption(sibling) || find('[aria-label],button,[role="button"]',sibling).map(caption).find(Boolean)
      if (text && text.length<=40 && !/^(CLI|个人主页|个人空间|复制 UID|登录|退出登录|\d+)$/.test(text)) return text
    }
    if (group.innerText.includes('退出登录') || button('个人主页',group)) break
  }
  return ''
}
function accountId(uid,avatar) {
  const menu=uid.parentElement
  const number=menu.innerText.match(/(?:UID\s*[:：]?\s*)?(\d{6,})/i)?.[1]
  if (number) return number
  const image=avatar.querySelector('img')?.src || avatar.querySelector('[style*="background-image"]')?.style.backgroundImage
  if (image) return image.split('?')[0]
  const container=avatar.parentElement
  const picture=container.querySelector('img')?.currentSrc || container.querySelector('img')?.src
  if (picture) return picture.split('?')[0]
  const background=[avatar,...avatar.querySelectorAll('*')].map(el=>getComputedStyle(el).backgroundImage)
    .find(value=>value.startsWith('url('))
  return background?.split('?')[0]
}
async function profile() {
  const avatar=await get(()=>button('个人主页'),'个人主页，请先登录',20000)
  if (!button('个人空间')) throw Error('请切换到即梦个人空间。')
  if (!button('复制 UID')) avatar.click()
  const uid=await get(()=>button('复制 UID'),'账号信息')
  const name=await wait(()=>accountLabel(uid),'昵称暂不可用',1200).catch(()=>'')
  const id=accountId(uid,avatar)
  if (button('复制 UID')) avatar.click()
  return {name:name || '当前登录的个人账号',account:id || null,avatar}
}
async function fileFor(item) {
  const {data}=await send('image',{id:item.id})
  const blob=await (await fetch(data)).blob()
  const suffix=blob.type.split('/')[1]
  return new File([blob],item.remoteName+'.'+suffix,{type:blob.type})
}
function attach(file,root,target) {
  const inputs=[...root.querySelectorAll('input[type="file"]')].filter(el=>!el.disabled && (!el.accept || /image|\.png|\.jpg/.test(el.accept)))
  const transfer=new DataTransfer()
  transfer.items.add(file)
  if (inputs.length===1) {
    inputs[0].files=transfer.files
    inputs[0].dispatchEvent(new Event('change',{bubbles:true}))
  } else {
    target.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}))
  }
}
function fill(input,value) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value)
  input.dispatchEvent(new Event('input',{bubbles:true}))
}

async function saveSubject(item) {
  const file=await fileFor(item)
  button('新建主体').click()
  const modal=await get(dialog,'设置主体')
  const name=await get(()=>modal.querySelector('input[placeholder*="名称"]'),'主体名称')
  fill(name,item.remoteName)
  const type=named('选择类型','[role="combobox"],button',modal) || named('选择类型','span,div',modal)
  if (!type) throw Error('无法选择主体类型。')
  type.click()
  const choice=await get(()=>option(item.kind)[0],item.kind)
  choice.click()
  const add=await get(()=>button('从本地添加',modal),'本地添加按钮')
  attach(file,modal,add.parentElement)
  const save=await get(()=> {
    const btn=button('保存',modal)
    return enable(btn) && name.value===item.remoteName && modal.innerText.includes(item.kind) && btn
  },'图片上传完成状态',60000)
  await send('reserve',{id:item.id})
  save.click()
  await get(()=>!dialog() && subject(item.remoteName),'保存结果，请先核对远端主体',25000)
  await send('saved',{id:item.id})
}
function subject(name) {
  return find('button,[role="button"]').find(el=>caption(el)===name || caption(el)==='主体 · '+name ||
    el.getAttribute('aria-label')==='主体 · '+name)
}
async function library() {
  const tab=await get(()=>named('主体','[role="tab"],button'),'主体页',20000)
  if (!button('新建主体')) tab.click()
  await get(()=>button('新建主体'),'新建主体')
  await get(()=>page().includes('暂无主体') || /修改|刚刚/.test(page()) || find('article,[role="article"]').length,'主体列表')
}
async function upload(account) {
  if (busy) return
  busy=true
  let uploaded=0,reused=0,skipped=0,failed=0
  const details=[]
  const progress=async (done,message)=>{
    const summary='已上传 '+uploaded+' · 已复用 '+reused+' · 跳过 '+skipped+' · 失败 '+failed
    notice(message+'\n'+summary)
    await send('progress',{progress:{done,message:message+'　'+summary,details}})
  }
  try {
    const task=await send('open',{account})
    await library()
    for (const item of task.items) {
      if (!item.number) {
        skipped++
        details.push(item.label+'（无图）')
        continue
      }
      await progress(false,'正在处理 '+item.label)
      try {
        if (item.error) throw Error(item.error)
        if (!button('个人空间') || !button('新建主体')) throw Error('已离开个人主体库，请重新上传。')
        if (subject(item.remoteName)) {
          await send('saved',{id:item.id})
          reused++
        } else if (item.state) {
          throw Error('已有上传记录，请先在即梦查找 '+item.remoteName+'，避免重复上传。')
        } else {
          await saveSubject(item)
          uploaded++
        }
      } catch(error) {
        failed++
        details.push(item.label+' · '+error.message)
        if (dialog() || !button('新建主体')) throw Error('上传暂停，请核对当前主体后重试。')
      }
    }
    await progress(true,failed?'有素材未完成，请核对后重试。':'本集素材已处理完成。')
  } catch(error) {
    await progress(true,error.message)
  } finally {
    busy=false
  }
}
async function start() {
  const state=await send('ready')
  if (!state.upload) return
  if (state.started) {
    await send('progress',{progress:{done:true,message:'页面已刷新，请核对已保存的主体后重试。'}})
    return
  }
  const cancel=()=>send('progress',{progress:{done:true,message:'已取消上传。'}})
  let user
  try { user=await profile() }
  catch(error) {
    notice(error.message+'\n请登录后刷新当前页。',null,cancel)
    return
  }
  const {name,account,avatar}=user
  notice('将本集图片上传到即梦个人主体库\n目标账号 '+name,async()=>{
    notice('正在核对账号…')
    try {
      // Reopening the profile menu can change the rendered nickname and avatar.
      // Only compare identifiers that are present on both observations.
      if (!button('个人空间') || !button('个人主页')) throw Error('请先登录即梦个人空间。')
      const uid=button('复制 UID')
      const current=uid && accountId(uid,avatar)
      if (current && account && current!==account) throw Error('账号已切换，请重新发起上传。')
      await upload(account || crypto.randomUUID())
    } catch(error) {
      notice(error.message)
      await send('progress',{progress:{done:true,message:error.message}})
    }
  },cancel)
}
function videoEditor(target) {
  const editor=target.closest('[contenteditable="true"],[contenteditable="plaintext-only"]')
  if (!editor || !/^\/ai-tool\/(home|generate)(\/|$)/.test(location.pathname)) return
  // Jimeng keeps a second ProseMirror editor with real dimensions for text measurement.
  if (editor.closest('[aria-hidden="true"],[inert]') || !editor.checkVisibility({checkVisibilityCSS:true,checkOpacity:true})) return
  // The conversation page also contains old prompts, model names and reference images.
  // Stop at the toolbar belonging to the editor receiving this paste.
  for (let box=editor.parentElement; box && box!==document.body; box=box.parentElement) {
    if (!button('模型',box)) continue
    const controls=find('[role="combobox"],button,[role="button"]',box).filter(el=>!editor.contains(el))
    const selected=label=>controls.some(el=>caption(el)===label || el.getAttribute('aria-label')===label)
    if (!selected('视频生成') || !selected('全能参考')) return
    return {editor,box}
  }
}
function draftIssue({editor,box}) {
  const media=find('button,[role="button"]',box).some(el=>!editor.contains(el) &&
    [caption(el),el.getAttribute('aria-label'),el.title].some(label=>/^(?:移除|删除)\s*·|^(图片|视频|音频)\s*\d+$/.test(label)))
  if (media) return '已有参考素材，请先核对或移除后再粘贴。'

  // Jimeng renders the example and its @ button inside the editable area.
  // Inspect a copy so the live selection, undo history and draft are untouched.
  const copy=editor.cloneNode(true)
  for (const el of copy.querySelectorAll('button,[role="button"],[contenteditable="false"]')) {
    if (/^输入[“"]?@[”"]?引用素材$/.test(el.getAttribute('aria-label') || el.title || el.textContent.trim())) el.remove()
  }
  const text=copy.textContent.replace(/[\s\u200b\ufeff]/g,'')
  const hint=/^上传最多\d+个参考素材、输入文字或@?参考内容，自由组合图、文、音、视频多元素，定义精彩互动。例如：@图片1模仿@视频1的动作，音色参考@音频1。$/
  const placeholder=hint.test(text)
  if (text && !placeholder) return '输入框已有草稿文字，请换空白输入框，原文已保留。'
  // Empty editor decorations can include a non-editable spacer and an icon.
  // Only block on actual media or a named reference, not the spacer itself.
  const hasTag=find('button,[role="button"],[contenteditable="false"]',editor).some(el=>
    [caption(el),el.getAttribute('aria-label'),el.title].some(label=>
      /DV[a-f0-9]{10}|^(?:图片|视频|音频)\s*\d+$/.test(label)))
  if (hasTag || (!placeholder && find('img,video,audio',editor).some(el=>!el.closest('button,[role="button"]'))))
    return '输入框已有素材引用，请核对后再粘贴。'
  return ''
}
function insert(editor,text) {
  if (!editor.isConnected) throw Error('输入框已切换，请重新复制。')
  editor.focus()
  const selection=getSelection()
  const range=document.createRange()
  range.selectNodeContents(editor)
  range.collapse(false)
  selection.removeAllRanges()
  selection.addRange(range)
  if (!document.execCommand('insertText',false,text)) throw Error('即梦未接受文本，请检查草稿。')
}
function tag(editor,name) {
  return find('button,[role="button"],[contenteditable="false"]',editor).some(el=>
    caption(el)===name || el.getAttribute('aria-label')===name)
}
function removeTrigger(editor) {
  // Only undo our own trailing @, never delete a mention or a user's selection.
  if (!editor.innerText.replace(/[\u200b\ufeff\s]+$/,'').endsWith('@')) return
  const walker=document.createTreeWalker(editor,NodeFilter.SHOW_TEXT)
  let last
  while (walker.nextNode()) {
    const node=walker.currentNode
    if (node.data.replace(/[\s\u200b\ufeff]/g,'')) last=node
  }
  if (!last || last.parentElement.closest('[contenteditable="false"],button')) throw Error('请手动检查末尾的 @。')
  const index=last.data.lastIndexOf('@')
  if (index<0 || last.data.slice(index+1).replace(/[\s\u200b\ufeff]/g,'')) throw Error('输入位置已变化，请检查草稿。')
  editor.focus()
  const range=document.createRange()
  range.setStart(last,index)
  range.setEnd(last,index+1)
  getSelection().removeAllRanges()
  getSelection().addRange(range)
  if (!document.execCommand('delete')) throw Error('请手动关闭引用菜单。')
}
async function openMenu({editor,box},name) {
  const ready=()=>option(name).length || find('[role="option"]').some(el=>/DV[a-f0-9]{10}/.test(caption(el))) || button('创建主体')
  insert(editor,'@')
  if (!await wait(ready,'@ 菜单未出现',2200).catch(()=>false)) {
    removeTrigger(editor)
    await sleep(200)
    const trigger=find('[aria-label],button,[role="button"],[title]',box).find(el=>
      !editor.contains(el) && [el.getAttribute('aria-label'),el.title,caption(el)].some(s=>/^输入[“"]?@[”"]?引用素材$/.test(s)))
    if (trigger) {
      editor.focus()
      const control=trigger.querySelector('button,[role="button"]') || trigger
      control.click()
    } else insert(editor,'@')
    if (!await wait(ready,'引用素材列表未打开',3000).catch(()=>false)) {
      removeTrigger(editor)
      return false
    }
  }
  // The menu shell often appears before all the subject options have loaded.
  await wait(()=>option(name).length,'未匹配素材',1600).catch(()=>false)
  return true
}
async function choose(editor,name) {
  const choices=option(name)
  if (choices.length>1) throw Error('存在多个「'+name+'」，请手动确认。')
  if (!choices.length) return false
  choices[0].click()
  await get(()=>tag(editor,name),'可交互引用「'+name+'」')
  // The editor recreates the mention and restores its own caret after the menu closes.
  await sleep(350)
  return true
}
async function addReference(field,item,number,checkLibrary) {
  const {editor,box}=field
  if (item.error) throw Error(item.error)
  if (item.state==='saved' || checkLibrary) {
    if (await openMenu(field,item.remoteName)) {
      if (await choose(editor,item.remoteName)) return item.remoteName
      removeTrigger(editor)
      editor.blur()
      await sleep(200)
    }
  }
  const name='图片'+number
  const input=button('参考内容',box) || box.querySelector('[id*="reference-upload-"]')
  if (!input) throw Error('找不到片段参考图入口。')
  const file=await fileFor(item)
  attach(file,box,input.parentElement)
  await get(()=>find('button,[role="button"]',box).some(el=>caption(el).includes(name) || el.getAttribute('aria-label')?.includes(name)) ||
    find('button,[role="button"]',box).filter(el=>caption(el).includes('移除 · 图片')).length>=number,'图片上传结果',60000)
  if (!await openMenu(field,name) || !await choose(editor,name))
    throw Error('未找到「'+item.label+'」的引用，请用输入框旁的 @ 选择「'+name+'」。')
  return name
}
const ratioControl=box=>find('button,[role="button"]',box).find(el=>/^\d+\s*[:：]\s*\d+\s*\d+[pPkK]\b/.test(caption(el)))
const shown=el=>el.checkVisibility({checkVisibilityCSS:true,checkOpacity:true}) && !el.closest('[aria-hidden="true"],[inert]')
const durationControl=box=>find('button,[role="button"]',box).find(el=>shown(el) && /^\d+(?:\.\d+)?\s*(?:s|秒)$/i.test(caption(el)))
const readAspect=box=>ratioControl(box)?.innerText.trim().match(/^(\d+)\s*[:：]\s*(\d+)/)?.slice(1).join(':')
const readSeconds=box=>{
  const control=durationControl(box)
  return control ? parseFloat(caption(control)) : NaN
}

async function setAspect(box,ratio) {
  if (readAspect(box)===ratio) return
  const toggle=ratioControl(box)
  if (!enable(toggle)) throw Error('未找到画幅按钮')
  toggle.click()
  let radio
  try {
    // The native radio is hidden. Its label is the visible click target.
    radio=await get(()=>find('label').find(label=>label.querySelector('input[type="radio"]')?.value===ratio)
      || named(ratio,'[role="radio"],button'),'画幅 '+ratio,2400)
    if (radio.querySelector('input:disabled')) throw Error('此画幅不可用')
    if (!enable(radio)) throw Error('当前模型不支持此画幅')
    radio.click()
    await get(()=>readAspect(box)===ratio,'画幅回显',2500)
  } finally {
    if (visible(radio) && toggle.isConnected) toggle.click()
  }
}
function durationInput() {
  return find('input[role="spinbutton"],input[type="number"]').find(el=>
    el.closest('[role="tooltip"]') || /^\d+\s*[-–~]\s*\d+$/.test(el.placeholder) || el.closest('[role="dialog"]')?.innerText.includes('生成时长'))
}

async function editSeconds(input,seconds) {
  // Use the number control's own step handler when available.
  const current=Number(input.value)
  const up=current<seconds
  const key=up ? 'ArrowUp' : 'ArrowDown'
  const keyCode=up ? 38 : 40
  const steps=Number.isInteger(current) ? Math.min(20,Math.abs(seconds-current)) : 0
  for (let i=0;i<steps;i++) {
    const before=Number(input.value)
    for (const type of ['keydown','keyup']) {
      input.dispatchEvent(new KeyboardEvent(type,{key,code:key,keyCode,which:keyCode,bubbles:true,cancelable:true}))
    }
    await sleep(80)
    if (!visible(input) || Number(input.value)===seconds) break
    if (Number(input.value)!==before+(up ? 1 : -1)) break
  }
  if (!visible(input)) return
  if (Number(input.value)!==seconds) fill(input,String(seconds))
  input.dispatchEvent(new Event('change',{bubbles:true}))
  // Allow the controlled input to render before blur commits its pending value.
  await sleep(200)
}

async function setSeconds(box,seconds) {
  if (!Number.isInteger(seconds) || seconds<=0) throw Error('即梦需要整秒，请手动选择')
  if (readSeconds(box)===seconds) return
  const toggle=durationControl(box)
  if (!enable(toggle)) throw Error('未找到时长按钮')
  toggle.click()
  try {
    const input=await get(durationInput,'时长输入框',2500)
    const bounds=input.placeholder?.match(/^(\d+)\s*[-–~]\s*(\d+)$/)
    const min=Number(input.min || input.getAttribute('aria-valuemin') || bounds?.[1] || 1)
    const max=Number(input.max || input.getAttribute('aria-valuemax') || bounds?.[2] || Infinity)
    if (!enable(input) || seconds<min || seconds>max) throw Error('当前可选 '+min+'–'+max+' 秒')
    // A previous edit may have updated only the popover. Trigger a fresh change.
    input.focus()
    if (Number(input.value)===seconds && min<max) {
      await editSeconds(input,seconds>min ? seconds-1 : seconds+1)
      if (!visible(input)) throw Error('时长面板已关闭，请检查外层时长')
    }
    await editSeconds(input,seconds)
    input.blur()
    await sleep(150)
    const popup=input.closest('[role="dialog"],[role="tooltip"]')
    const confirm=popup && (button('确定',popup) || button('确认',popup))
    if (visible(input) && enable(confirm)) {
      confirm.click()
      await sleep(200)
    }
  } finally {
    if (durationInput() && toggle.isConnected && toggle.getAttribute('aria-expanded')!=='false') toggle.click()
  }
  await wait(()=>!durationInput() && readSeconds(box)===seconds,'即梦外层时长未更新，请手动选择并核对',3000)
  await sleep(300)
  if (durationInput() || readSeconds(box)!==seconds) throw Error('即梦外层时长未保持在 '+seconds+' 秒')
}
async function applyVideoSettings(box,{aspect,seconds}) {
  const result=[]
  let synced=true
  if (aspect) {
    try {
      await setAspect(box,aspect)
      result.push('画幅 '+aspect)
    } catch(error) {
      synced=false
      result.push('画幅 '+aspect+' 需手动核对：'+error.message)
    }
  } else result.push('本集未确定画幅，沿用即梦设置')
  try {
    await setSeconds(box,seconds)
    result.push(seconds+' 秒')
  } catch(error) {
    synced=false
    result.push('时长 '+seconds+' 秒需手动核对：'+error.message)
  }
  return {synced,settings:result.join(' · ')}
}
function freeGenerateButton(box) {
  // The collapsed editor and the toolbar both render a submit button.
  // Use only the action group that also shows the actual (not original) price.
  const switches=find('[role="switch"]',box).filter(shown)
    .filter(el=>/^0积分畅用$/.test((el.getAttribute('aria-label') || caption(el)).replace(/\s/g,'')))
  const toggle=switches[0]
  if (switches.length!==1 || toggle.getAttribute('aria-checked')!=='true')
    return {reason:'未确认「0积分畅用」已开启'}
  for (let group=toggle.parentElement; group && box.contains(group); group=group.parentElement) {
    const prices=find('[class*="actual-credits-"]',group).filter(shown)
    if (!prices.length) continue
    if (prices.length!==1 || !/^0(?:\.0+)?$/.test(prices[0].innerText.trim()))
      return {reason:'当前报价未确认是 0 积分'}
    const buttons=find('button[aria-label="生成"],button[aria-label="发送"]',group).filter(shown)
    if (!buttons.length) continue
    const submit=buttons[0]
    if (buttons.length!==1 || !enable(submit) || submit.matches(':disabled') ||
        submit.getAttribute('aria-busy')==='true' || submit.getAttribute('data-generator-submit-available')==='false')
      return {reason:'生成按钮暂不可用'}
    return {submit}
  }
  return {reason:'无法确认当前报价和生成按钮'}
}

async function sendIfFree({editor,box},row,labels,url) {
  const draft=editor.innerText
  // Let Jimeng reprice the draft after changes to duration and reference images.
  await sleep(800)
  const first=freeGenerateButton(box)
  if (first.reason) return first.reason+'，已保留草稿。'
  await sleep(400)
  if (document.hidden || location.href!==url || !editor.isConnected || videoEditor(editor)?.box!==box ||
      editor.innerText!==draft || !labels.every(label=>tag(editor,label)) ||
      (row.aspect && readAspect(box)!==row.aspect) || readSeconds(box)!==row.seconds)
    return '页面、草稿或参数已变化，请手动核对。'
  const current=freeGenerateButton(box)
  if (current.submit!==first.submit) return (current.reason || '生成按钮已变化')+'，已保留草稿。'
  current.submit.click()
  return '已按 0 积分报价点击生成，请在即梦查看任务状态。'
}

async function insertClip(field,{marker,text,panelTask}) {
  if (busy) return {error:'正在处理上一个片段，请稍候。'}
  busy=true
  let opened=false
  const url=location.href
  try {
    const issue=draftIssue(field)
    if (issue) throw Error(issue)
    if (!panelTask) {
      const {matched}=await send('match',{marker,text})
      if (!matched) throw Error('此复制任务已失效，请回到片场重新复制。')
    }
    const {account}=await profile()
    if (draftIssue(field)) throw Error('草稿已变化，请重新检查。')
    const task=await send('open',{account:account || crypto.randomUUID(),marker,panelTask})
    opened=true
    const {editor,box}=field
    if (!editor.isConnected || videoEditor(editor)?.box!==box || draftIssue(field))
      throw Error('草稿或输入框已变化，请重新检查。')
    if (panelTask && document.hidden) throw Error('请回到原来的即梦标签页再插入。')
    const images=task.items.filter(item=>item.number)
    const limit=Number(box.innerText.match(/上传最多 (\d+) 个参考素材/)?.[1] || 9)
    if (images.length>Math.min(9,limit)) throw Error('本片段超出当前参考图数量限制。')
    const labels=[]
    let uploads=0
    for (const item of task.items) {
      notice('正在关联 '+item.label)
      insert(editor,item.kind+'：')
      if (!item.number) {
        insert(editor,item.label+'（无图）\n')
        continue
      }
      const label=await addReference(field,item,uploads+1,!account)
      if (label!==item.remoteName) uploads++
      labels.push(label)
      insert(editor,'（'+item.label+'）\n')
    }
    insert(editor,'\n'+task.row.prompt)
    const compact=text=>text.replace(/[\s\u200b\ufeff]/g,'')
    await get(()=>labels.every(label=>tag(editor,label)) && compact(editor.innerText).endsWith(compact(task.row.prompt)),
      '完整正文和全部引用，请手动核对',3000)
    notice('正在同步画幅和时长…')
    const {synced,settings}=await applyVideoSettings(box,task.row)
    const result=panelTask && synced
      ? await sendIfFree(field,task.row,labels,url)
      : '请核对素材、画幅、时长和报价后手动生成。'
    const summary='已关联 '+labels.length+' 张图片，补传 '+uploads+' 张。\n'+settings+'\n'+result
    notice(summary)
    return {summary}
  } catch(error) {
    notice(error.message+'\n请检查草稿，必要时换空白输入框重试。')
    return {error:error.message}
  } finally {
    if (opened) await send('finish').catch(()=>{})
    busy=false
  }
}

chrome.runtime.onMessage.addListener((message,sender,respond)=>{
  if (sender.url!==chrome.runtime.getURL('panel.html') || message.type!=='insertClip') return
  const fields=find('[contenteditable="true"],[contenteditable="plaintext-only"]').map(videoEditor).filter(Boolean)
  if (fields.length!==1 || document.hidden) {
    respond({error:fields.length>1 ? '请关闭多余的编辑框后再插入。' : '请在即梦选择「视频生成 → 全能参考」，打开空白提示词框。'})
    return
  }
  insertClip(fields[0],{panelTask:message.task}).then(respond)
  return true
})

document.addEventListener('paste',event=>{
  const html=event.clipboardData?.getData('text/html')
  const marker=html?.match(/data-doerme="([a-f0-9-]{36})"/)?.[1]
  if (!marker) return
  const field=videoEditor(event.target)
  if (!field) {
    if (event.target.closest('[contenteditable="true"],textarea')) {
      event.preventDefault()
      event.stopImmediatePropagation()
      notice('请在首页或对话底部选择「视频生成 → 全能参考」，再粘贴到提示词框。')
    }
    return
  }
  event.preventDefault()
  event.stopImmediatePropagation()
  if (busy) return notice('正在处理上一次粘贴。')
  insertClip(field,{marker,text:event.clipboardData.getData('text/plain')})
},true)
document.addEventListener('DOMContentLoaded',()=>start().catch(error=>notice(error.message+'\n请登录后刷新当前页。')),{once:true})
