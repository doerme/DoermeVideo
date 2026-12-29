import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {runInNewContext} from 'node:vm'

const source=name=>readFileSync(new URL('./jimeng-extension/'+name+'.js',import.meta.url),'utf8')
const noop=()=>{}
const listener={addListener:noop}
const items=['小镇岔路口','啾啾','糯米','牛皮纸袋'].map((label,i)=>({
  label,number:i+1,kind:['场景','角色','角色','道具'][i],remoteName:label+'DV000000000'+i
}))
const names=items.map(i=>i.remoteName)

// Only mock the editor and platform APIs. Exercise the actual menu lookup,
// exact matching, confirmation and insertion loop without contacting Jimeng.
function fixture({library=names,assets=items,account='current',busy=false,unresponsive=false,scrolled=false}={}) {
  let now=0,open=false
  const actions=[]
  const editor={innerText:'',isConnected:true}
  const field={editor,box:{innerText:'上传最多 9 个参考素材'}}
  const list={
    scrollTop:scrolled?100:0,clientHeight:100,scrollHeight:100,
    scrollBy({top}){this.scrollTop+=top},
    innerText:library.length?'':'暂无主体',
    matches:()=>busy,
    closest:()=>null,getBoundingClientRect:()=>({top:0,bottom:100}),
    querySelectorAll(selector){
      if(selector!=='[role="option"]')return []
      const rows=this.scrollTop?['最后一个主体']:library
      return rows.map(name=>({
        innerText:name,getClientRects:()=>[{}],getAttribute:()=>null,
        getBoundingClientRect:()=>({top:0,bottom:25,height:25}),
        click(){
          actions.push(name)
          editor.innerText=editor.innerText.slice(0,-1)+name
          open=false
        }
      }))
    }
  }
  const state={actions,account,field,
    list:()=>open?list:null,
    insert(text){
      editor.innerText+=text
      if(text==='@'&&!unresponsive)open=true
    }}
  const api=runInNewContext(source('jimeng')+'\n'+source('monitor')+`
    profile=async()=>({account:state.account})
    videoEditor=()=>state.field
    draftIssue=()=>null
    notice=()=>{}
    subjectList=state.list
    referenceButton=()=>null
    insert=(editor,text)=>state.insert(text)
    removeTrigger=editor=>{editor.innerText=editor.innerText.replace(/@$/,'')}
    tag=(editor,name)=>editor.innerText.includes(name)
    applyVideoSettings=async()=>({synced:true,settings:'10s'})
    sendIfFree=async()=>state.actions.push('generate')
    attach=()=>state.actions.push('attach')
    insertClip
  `,{
    state,location:{href:'https://jimeng.jianying.com/ai-tool/generate'},
    document:{addEventListener:noop,querySelectorAll:()=>[]},
    crypto:{randomUUID:()=>'temporary'},Date:{now:()=>now},
    setTimeout(fn,ms){now+=ms;queueMicrotask(fn)},
    chrome:{runtime:{onMessage:listener,async sendMessage({type}){
      actions.push(type)
      if(type==='match')return {matched:true}
      if(type==='open')return {items:assets,row:{prompt:'镜头正文'}}
      if(type==='finish')return {}
      throw Error('意外请求 '+type)
    }}}
  })
  return {actions,async insert(mode='queue'){
    editor.innerText=''
    const guard={assert:noop,submit:async()=>{actions.push('submit');return 'ok'}}
    return api(field,mode==='paste'?{marker:'copy'}:{panelTask:{},guard:mode==='queue'?guard:null})
  }}
}

test('连续两段共用四个主体，即使账号可识别而片场无记录，也只选择八次，不请求上传',async()=>{
  const f=fixture()
  for(let i=0;i<2;i++)assert.equal((await f.insert()).summary,'ok')
  const clip=['open',...names,'submit','finish']
  assert.deepEqual(f.actions,[...clip,...clip])
})

test('粘贴及单段插入在无账号标识、已有记录或上传待确认时都复用菜单主体',async()=>{
  for(const mode of ['paste','panel']){
    const f=fixture({account:null,assets:items.map((item,i)=>({...item,state:i?'pending':'saved'}))})
    assert.match((await f.insert(mode)).summary,/4 个已有主体，未上传图片/)
    const expected=mode==='paste'?['match','open',...names,'finish']:['open',...names,'generate','finish']
    assert.deepEqual(f.actions,expected)
  }
})

test('真实缺项和空库都提示先入库，所有入口均不会补传或生成',async()=>{
  for(const mode of ['queue','panel','paste'])for(const library of [[],names.slice(0,2)]){
    const f=fixture({library})
    const {error}=await f.insert(mode)
    assert.match(error,/一键上传到即梦/)
    assert.ok(error.includes(names[library.length]))
    assert.deepEqual(f.actions,[...(mode==='paste'?['match']:[]),'open',...library,'finish'])
  }
})

test('主体重名、加载超时、菜单不响应及记录不一致时都停止插入',async()=>{
  for(const [options,reason] of [
    [{library:[names[0],names[0]]},/存在多个/],
    [{library:[],busy:true},/加载超时/],
    [{unresponsive:true},/未响应/],
    [{library:[],assets:[{...items[0],state:'saved'}]},/已有上传记录/],
    [{library:[],assets:[{...items[0],state:'pending'}]},/已有上传记录/],
    [{assets:[items[0],items[0]]},/重复的主体/]
  ]){
    const f=fixture(options)
    assert.match((await f.insert()).error,reason)
    assert.deepEqual(f.actions,['open','finish'])
  }
})

test('菜单保留上次滚动位置时回到顶部寻找已有主体',async()=>{
  const f=fixture({scrolled:true})
  assert.equal((await f.insert()).summary,'ok')
  assert.deepEqual(f.actions,['open',...names,'submit','finish'])
})

test('后台只为显式发起且任务一致的剧集上传提供原图和入库操作',async()=>{
  const data={tab7:{token:'clip',expires:Date.now()+60000}}
  const page=runInNewContext(source('worker')+'\napi=async(job,action)=>action; pageMessage',{
    importScripts:noop,chrome:{storage:{session:{get:async()=>data}},runtime:{onMessage:listener},tabs:{onRemoved:listener}}
  })
  for(const type of ['image','reserve','saved']){
    const request=()=>page({type,id:1},{id:7})
    delete data.upload
    await assert.rejects(request,/未知请求/)
    data.upload={tabId:7,token:'different'}
    await assert.rejects(request,/未知请求/)
    data.upload={tabId:7,token:data.tab7.token}
    assert.equal(await request(),type)
  }
})
