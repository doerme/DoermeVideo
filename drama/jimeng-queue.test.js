import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {runInNewContext} from 'node:vm'

const source=['jimeng','monitor'].map(name=>
  readFileSync(new URL('./jimeng-extension/'+name+'.js',import.meta.url),'utf8')).join('\n')

// Exercise the queue up to insertion, without a real tab, uploads or generation.
function fixture() {
  const url='https://jimeng.jianying.com/ai-tool/generate?workspace=1'
  const icon='/toolbar.png'
  const state={text:'场景：小镇\n上一段',images:['/scene','/cat','/duck'],actions:[],now:0}
  const noop=()=>{}
  const element=(innerText,fields={})=>({
    innerText,textContent:innerText,getClientRects:()=>[{}],checkVisibility:()=>true,
    getAttribute:()=>null,closest:()=>null,contains:()=>false,click:noop,...fields
  })
  const editor={
    get innerText(){return state.text},
    cloneNode:()=>({textContent:state.text,querySelectorAll:()=>[]}),
    querySelectorAll:()=>[],focus:noop,isConnected:true,contains:node=>node===editor
  }
  const clear=element('清空素材',{click(){
    state.actions.push('clear')
    state.clicked=state.now
    state.hidden=true
  }})
  const box={querySelectorAll(selector){
    if (selector.includes('img')) return [icon,...state.images].map(src=>element('',{src}))
    if (selector.includes('span')) return state.plain && !state.hidden && state.images.length ? [clear] : []
    const controls=[element('清空素材',{closest:()=>({}),click:()=>assert.fail('history or mirror')})]
    if (state.images.length && !state.hidden) {
      if (!state.plain) controls.push(clear)
      if (state.duplicate) controls.push(element('清空素材'))
      if (!state.plain) controls.push(...state.images.map((_,i)=>element('移除 · 图片'+(i+1))))
    }
    return controls
  }}
  const field={editor,box}
  const document={
    addEventListener:noop,removeEventListener:noop,
    createRange:()=>({selectNodeContents:node=>assert.equal(node,editor)}),
    execCommand(cmd){
      state.actions.push(cmd)
      state.text=''
      state.afterDelete?.()
      return true
    }
  }
  const api=runInNewContext(source+`
    queueField=()=>field
    videoEditor=()=>field
    insertClip=async()=>{state.actions.push('insert');return {}}
    ;({runClip,draftIssue,queueDraft,queueMessage})
  `,{
    field,state,document,location:{href:url},
    chrome:{runtime:{onMessage:{addListener:noop},sendMessage:async()=>({ok:true})}},
    getSelection:()=>({anchorNode:editor,focusNode:editor,removeAllRanges:noop,addRange:noop}),
    Date:{now:()=>state.now},
    setTimeout(resolve,ms) {
      state.now+=ms
      if (state.clicked!=null && !state.stuck && state.now-state.clicked>=900) state.images=[]
      queueMicrotask(resolve)
    }
  })
  return Object.assign(state,{
    draft:()=>api.queueDraft(field,url,[icon]),issue:()=>api.draftIssue(field),
    run:draft=>api.runClip({url,draft,run:'test'}),
    cancel:()=>api.queueMessage({action:'cancel',run:'test'})
  })
}

test('切段先删正文，点击一次清空素材，等待三张缩略图消失再插入',async()=>{
  const f=fixture()
  await f.run(f.draft())
  assert.deepEqual(f.actions,['delete','clear','insert'])
  assert.deepEqual(f.images,[])
  assert.equal(f.issue(),'')
})

test('即梦只留素材时可继续，支持纯文字清空入口和临时图片参数变化',async()=>{
  const f=fixture()
  f.plain=true
  const draft=f.draft()
  f.text=''
  f.images[0]+='?expires=123'
  assert.match(f.issue(),/已有参考素材/)
  await f.run(draft)
  assert.deepEqual(f.actions,['clear','insert'])
})

test('无上段记录、页面切换、正文或同名图片变化时保留现场',async()=>{
  for (const change of ['first','url','text','image','imageOnly']) {
    const f=fixture()
    const draft=f.draft()
    if (change==='url') draft.url+='2'
    if (change==='text') f.text+='手动修改'
    if (change==='first' || change==='imageOnly') f.text=''
    if (change.startsWith('image')) f.images[1]='/different'
    await assert.rejects(f.run(change==='first'?null:draft),/已保留/)
    assert.deepEqual(f.actions,[])
  }
})

test('删正文时即梦一并清空素材则跳过点击，若换图则停止',async()=>{
  for (const changed of [false,true]) {
    const f=fixture()
    f.afterDelete=()=>{f.images=changed ? ['/other'] : []}
    if (changed) await assert.rejects(f.run(f.draft()),/已保留/)
    else await f.run(f.draft())
    assert.deepEqual(f.actions,changed ? ['delete'] : ['delete','insert'])
  }
})

test('清空入口不唯一或缩略图未消失时暂停，不带旧图插入',async()=>{
  for (const duplicate of [false,true]) {
    const f=fixture()
    f.duplicate=duplicate
    f.stuck=true
    const draft=f.draft()
    f.text=''
    await assert.rejects(f.run(draft),/清空素材/)
    assert.deepEqual(f.actions,duplicate ? [] : ['clear'])
  }
})

test('删正文期间收到暂停或停止指令，不再点击素材栏',async()=>{
  const f=fixture()
  f.afterDelete=f.cancel
  await assert.rejects(f.run(f.draft()),/已中断/)
  assert.deepEqual(f.actions,['delete'])
  assert.equal(f.images.length,3)
})

test('没有参考图的草稿和已经清空的编辑器均不触发素材操作',async()=>{
  const f=fixture()
  f.images=[]
  const draft=f.draft()
  await f.run(draft)
  await f.run(draft)
  assert.deepEqual(f.actions,['delete','insert','insert'])
})
