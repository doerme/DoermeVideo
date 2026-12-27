import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {test} from 'node:test'

// Run the content script against a duration popover without submitting a real draft.
const script=readFileSync(new URL('./jimeng-extension/jimeng.js',import.meta.url),'utf8')

function editor({outside=5,inside=outside,mode='close'}={}) {
  let open=false
  let focused=false
  let pending=inside
  let clock=0
  const element={
    getAttribute:()=>null,
    checkVisibility:()=>true,
    getClientRects:()=>[{}],
    closest:()=>null,
    isConnected:true
  }
  const toggle={
    ...element,
    get innerText(){return outside+'s'},
    click(){
      open=!open
      if (!open && mode==='close') outside=pending
    }
  }
  const box={querySelectorAll:()=>[{...toggle,innerText:'8s',checkVisibility:()=>false},toggle]}
  const popup={querySelectorAll:()=>mode==='confirm' ? [{
    ...element,innerText:'确定',click(){outside=pending;open=false}
  }] : []}
  class Input {
    get value(){return String(inside)}
    set value(value){inside=Number(value)}
  }
  const input=Object.assign(new Input(),element,{
    placeholder:'4-15',
    getClientRects:()=>open ? [{}] : [],
    closest:()=>popup,
    focus(){focused=true},
    blur(){focused=false},
    dispatchEvent(event){
      if (event.type==='keydown' && mode==='step') {
        inside+=event.key==='ArrowUp' ? 1 : -1
        outside=inside
      }
      if (event.type==='input') {
        const next=inside
        queueMicrotask(()=>{if (focused) pending=next})
      }
    }
  })
  const document={
    addEventListener(){},
    querySelectorAll:selector=>selector.includes('spinbutton') ? [input] : []
  }
  class KeyboardEvent extends Event {
    constructor(type,init){super(type,init);this.key=init.key}
  }
  const run=runInNewContext(script+'\napplyVideoSettings',{
    document,chrome:{runtime:{onMessage:{addListener(){}}}},
    Event,KeyboardEvent,HTMLInputElement:Input,Date:{now:()=>clock},
    setTimeout(resolve,ms){
      clock+=ms
      if (mode==='revert' && !open && ms===300) outside=5
      queueMicrotask(resolve)
    }
  })
  return async seconds=>{
    const {synced,settings}=await run(box,{seconds})
    return {synced,settings,outside,open}
  }
}

test('updates the collapsed duration across successive clips',async()=>{
  for (const mode of ['close','confirm','step']) {
    const apply=editor({mode})
    for (const seconds of [12,4,15,9,9]) {
      const result=await apply(seconds)
      assert.equal(result.synced,true,result.settings)
      assert.equal(result.outside,seconds)
      assert.equal(result.open,false)
    }
  }
})

test('recommits when only the inner control has the target seconds',async()=>{
  for (const seconds of [4,11,15]) {
    const result=await editor({inside:seconds,mode:'step'})(seconds)
    assert.equal(result.synced,true,result.settings)
    assert.equal(result.outside,seconds)
  }
})

test('blocks auto-generation for stale or reverted duration and unsupported values',async()=>{
  for (const mode of ['stale','revert']) {
    const result=await editor({mode})(8)
    assert.equal(result.synced,false)
    assert.equal(result.outside,5)
    assert.match(result.settings,/外层时长/)
  }
  for (const seconds of [0,3,16,7.5]) {
    const result=await editor()(seconds)
    assert.equal(result.synced,false)
    assert.equal(result.outside,5)
    assert.equal(result.open,false)
  }
})
