import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

const source=name=>readFileSync(new URL('./jimeng-extension/'+name+'.js',import.meta.url),'utf8')
const match=runInNewContext(source('matches')+'\nmatchReturn')
test('回传按完整正文唯一匹配，保留含引用和无图版本，拒绝猜测',()=>{
  const clip={id:3,position:2,title:'出发',seconds:9,prompt:'片段 02「出发」｜9 秒\n'+('甲'.repeat(230))+'。\n出发！'}
  const item={prompt:'场景：\n桥DV0123abcd34\n（桥·夜） 角色： @图片 1（人·背面） 道具：船·一（无图）\n'+clip.prompt.replaceAll(' ','\u200b'),state:'success',seconds:9}
  const other={...clip,id:4,prompt:clip.prompt+'更改'}
  assert.equal(match(item,[clip,other]),clip)
  assert.equal(match(item,[clip,{...clip,id:8}]),undefined)
  for(const change of [{state:'unknown'},{seconds:13},{prompt:'随便修改了'+clip.prompt},{prompt:clip.prompt.slice(0,180)}])
    assert.equal(match({...item,...change},[clip]),undefined)
  assert.equal(match(item,[{...clip,title:'错位'}]),undefined)
  assert.equal(match({...item,prompt:'手写提示'},[{...clip,prompt:'手写提示'}]).id,3)
})

// Isolated-world and main-world scripts share DOM events and a MessagePort,
// but not JS variables. Only the official button is allowed to export bytes.
function fixture(){
  let time=0,open=false,menu=false,sub=false,connect,receive,disconnect,result,top=100
  const state={enabled:'true',uid:'11111111',saved:0,downloads:0,ordinary:0,events:[],opened:0}
  const location={origin:'https://jimeng.jianying.com',pathname:'/ai-tool/generate',href:'https://jimeng.jianying.com/ai-tool/generate?workspace=1'}
  const element=(name,fields={})=>({
    innerText:name,isConnected:true,getClientRects:()=>[{}],getAttribute:()=>null,
    getBoundingClientRect:()=>({top:0,left:0,height:20,width:20}),dispatchEvent(){},...fields
  })
  const avatar=element('个人主页',{click(){menu=true}})
  const uid=element('复制 UID',{parentElement:{get innerText(){return 'UID '+state.uid}}})
  const settings=element('系统设置',{dispatchEvent(){sub=true}})
  const entry=element('AI生成水印设置',{click(){open=true;menu=false;sub=false;state.opened++}})
  const toggle=element('',{parentElement:{innerText:'导出内容去除AI生成水印'},getAttribute:k=>k==='aria-checked'?state.enabled:null})
  const save=element('保存设置',{addEventListener(_,cb){state.save=cb},removeEventListener(){state.save=null},click(){state.saved++}})
  // The real dialog exposes an SVG role=button without HTMLElement.click().
  const close=element('关闭',{dispatchEvent(event){if(event.type==='click' && event.bubbles) open=false}})
  const dialog=element('AI生成水印设置',{querySelectorAll:s=>s.includes('switch')?[toggle]:[close,save]})
  const view={...element(''),clientHeight:100,scrollHeight:400,get scrollTop(){return top},set scrollTop(v){top=Math.max(0,Math.min(300,v))}}
  const handlers={}
  let control,card
  class Anchor extends EventTarget{
    hasAttribute(k){return k==='download'}
    click(){state.ordinary++}
  }
  const trigger=(name,e)=>{for(const cb of handlers[name]||[]) cb(e)}
  const window={
    addEventListener(name,cb){(handlers[name]??=new Set()).add(cb)},
    removeEventListener(name,cb){handlers[name].delete(cb)},
    postMessage(data,origin,ports){trigger('message',{source:window,origin,data,ports})}
  }
  const bytes=Buffer.from('official-export')
  const records=Array.from({length:4},(_,i)=>{
    const button=element('下载',{
      setAttribute(){control=this;card=record},removeAttribute(){control=null},
      closest:s=>s.includes('data-generated-record-key')?record:null,
      click(){
        trigger('click',{target:this,composedPath:()=>[this,record]})
        state.downloads++
        const a=new Anchor()
        a.download='user-image.png'
        a.href='blob:'+location.origin+'/image'
        a.click()
        if(state.interrupt){trigger('click',{isTrusted:true,composedPath:()=>[]});return}
        a.download='即梦.mp4'
        a.href='blob:'+location.origin+'/export'
        a.click()
      }
    })
    const box=element('',{contains:()=>true,querySelectorAll:()=>[button]})
    const video=element('',{duration:9,closest:()=>box})
    const body=element(i===1?'生成失败':i===2?'生成中':'重新编辑',{querySelector:()=>video})
    const record=element('',{
      parentElement:view,scrollIntoView(){top=i*100},
      getBoundingClientRect:()=>({top:i*100-top}),
      getAttribute:k=>k==='data-generated-record-key'?'id-'+i:'',
      querySelector:s=>s.includes('body')?body:element('提示 '+i),
      querySelectorAll:()=>[video]
    })
    return record
  })
  const document={
    addEventListener(){},
    querySelector:()=>control,
    querySelectorAll(s){
      if(s.includes('dialog')) return open?[dialog]:[]
      if(s.includes('data-generated-record-key')) return records.filter((r,i)=>Math.abs(i*100-top)<=90)
      return [avatar,element('个人空间'),uid,...(menu?[settings]:[]),...(sub?[entry]:[])]
    }
  }
  const chrome={runtime:{getURL:x=>x,onMessage:{addListener(){}},onConnect:{addListener(cb){connect=cb}}}}
  const context={window,document,chrome,crypto,MessageChannel,Blob,location,TextEncoder,clearTimeout,
    MouseEvent:Event,PointerEvent:Event,FileReader:class{
      async readAsDataURL(blob){this.result='data:video/mp4;base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64');this.onload()}
    },getComputedStyle:el=>({overflowY:'auto',visibility:el===uid && !menu?'hidden':'visible'}),
    Date:{now:()=>time},setTimeout(cb,delay){
      if(delay>5000) return setTimeout(cb,1000)
      time+=delay
      if(state.save){
        if(state.userSaves){state.enabled='true';state.save({isTrusted:true})}
        open=false
      }
      queueMicrotask(cb)
    }}
  runInNewContext(source('officialExport'),{window,document,location,HTMLAnchorElement:Anchor,AbortController,
    setTimeout,clearTimeout,fetch:async url=>{
      assert.equal(url,'blob:'+location.origin+'/export')
      return new Response(bytes,{headers:{'Content-Type':'video/mp4'}})
    }})
  runInNewContext(['jimeng','monitor','returnsPage'].map(source).join('\n;\n'),context)
  connect({sender:{url:'panel.html'},name:'studio-returns',
    onMessage:{addListener(cb){receive=cb}},onDisconnect:{addListener(cb){disconnect=cb}},
    postMessage(m){if(m.progress) state.events.push(m.progress);else result=m}
  })
  return {state,location,disconnect,view,request:async(action,extra={})=>{
    result=null
    await receive({id:1,action,...extra})
    return result
  }}
}

test('虚拟列表跨屏扫描、定位、导出、分块与释放，不改动其他下载',async()=>{
  const {state,request,view,disconnect}=fixture()
  const scan=await request('scan')
  assert.equal(scan.error,undefined)
  assert.equal(view.scrollTop,100)
  assert.deepEqual(Array.from(scan.value,r=>r.state),['success','failed','pending','success'])
  assert.equal(state.downloads,0)
  const {sourceKey}=scan.value.at(-1)
  const output=await request('download',{sourceKey})
  assert.equal(output.error,undefined)
  assert.equal(output.value.size,15)
  assert.equal(state.ordinary,1)
  assert.equal(state.opened,2)
  const {value}=await request('chunk',{sourceKey,offset:0})
  assert.equal(Buffer.from(value,'base64').toString(),'official-export')
  await request('release')
  assert.equal((await request('chunk',{sourceKey,offset:0})).stop,true)
  disconnect()
})
test('开关关闭或未知时不得下载，不代用户保存',async()=>{
  for(const enabled of ['false','mixed',null]){
    const {state,request,disconnect}=fixture()
    state.enabled=enabled
    assert.equal((await request('scan')).stop,true)
    assert.equal(state.saved+state.downloads,0)
    disconnect()
  }
})
test('用户保存后重开复核，切换账号、切换对话或关闭开关均会停止',async()=>{
  for(const reason of ['uid','url','watermark','interrupt']){
    const {state,request,location,disconnect}=fixture()
    state.enabled='false'
    state.userSaves=true
    const {value}=await request('scan')
    assert.equal(state.opened,2)
    state.userSaves=false
    if(reason==='uid') state.uid='22222222'
    if(reason==='url') location.href+='2'
    if(reason==='watermark') state.enabled='false'
    if(reason==='interrupt') state.interrupt=true
    const reply=await request('download',{sourceKey:value[0].sourceKey})
    assert.equal(reply.stop,true,reply.error)
    assert.equal(state.downloads,reason==='interrupt'?1:0)
    disconnect()
  }
})
