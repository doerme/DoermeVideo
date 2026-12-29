import {test} from 'node:test'
import assert from 'node:assert/strict'
import {dialogueCues,mergeCues} from './subtitleText.js'
import {defaults,subtitleFiles,validate} from './captions.js'

const raw=(text,start=500,stop=2700)=>({start,stop,text})

test('完整短句和连续同音字可校对，孤立近音、数字和否定词不猜测',()=>{
  const fix=(s,d)=>dialogueCues([raw(s)],d)[0].text
  assert.equal(fix('朱林 鲁招','曹操：朱灵、路昭，随刘备出征。'),'朱灵、路昭，')
  assert.equal(fix('孔孙散败王了','使者：公孙瓒败亡了！'),'公孙瓒败亡了！')
  assert.equal(fix('北投云少','袁术要过徐州，北投袁绍！'),'北投袁绍！')
  assert.equal(fix('被愿望虚舟','备愿往徐州。'),'备愿往徐州。')
  assert.equal(fix('尊命','朱灵：遵命。'),'遵命。')
  assert.equal(fix('我输','徐州的路，我熟。'),'我熟。')
  assert.equal(fix('明显','轻些。'),'明显')
  assert.equal(fix('希望','西旺。'),'希望')
  assert.equal(fix('我没有回来','我每有回来。'),'我没有回来。')
  assert.equal(fix('拨你六万兵','拨你五万兵。'),'拨你六万兵')
  const spans=[{start:500,stop:1300},{start:1800,stop:2600}]
  assert.deepEqual(dialogueCues([{...raw('今日改道朱林鲁招'),spans}],'朱灵、路昭，随刘备出征。'),[
    {...spans[0],text:'今日改道'},{...spans[1],text:'朱灵、路昭，'}
  ])
})

test('繁体、谐音和阿拉伯数字按发音比对，长停顿两侧不连成一行',()=>{
  const text='波尼5萬兵去結元術靈命'
  const spans=[{start:1890,stop:4550},{start:10980,stop:11600}]
  const script='曹操：拨你五万兵，去截袁术。\n刘备：领命！'
  assert.deepEqual(dialogueCues([{...raw(text,1890,11600),spans}],script),[
    {...spans[0],text:'拨你五万兵，去截袁术。'},{...spans[1],text:'领命！'}
  ])
  assert.equal(dialogueCues([raw('拨你6萬兵去截袁術')],script)[0].text,'拨你6万兵，去截袁术。')
})

test('对白只校正实际听到的文字，去掉角色和动作，保留语音间隔',()=>{
  const script='画面：城门关闭。\n将军（低声）：曹操可有五万兵马？\n音效：鼓声。\n旁白：我们明天就出发。'
  for(const text of ['曹操可有五万冰马','逃超可有五万兵马']){
    const actual=dialogueCues([raw(text),raw('我们明天就出发',4300,5300)],script)
    assert.deepEqual(actual,[raw('曹操可有五万兵马？'),raw('我们明天就出发。',4300,5300)])
  }
  assert.deepEqual(dialogueCues([raw('啾啾「我回来了」')],'啾啾「我回来了！」'),[raw('我回来了！')])
  assert.deepEqual(dialogueCues([raw('（音乐）'),raw('[掌声]'),raw('无对白'),raw('♪')],script),[])
  assert.deepEqual(dialogueCues([],script),[])
})

test('低相似度、不同数字和否定词保留原意，匹配按剧本顺序前进',()=>{
  const script='曹操：曹操可有五万兵马？'
  assert.deepEqual(dialogueCues([raw('这是什么地方')],script),[raw('这是什么地方')])
  assert.equal(dialogueCues([raw('曹操可有六万兵马')],script)[0].text,'曹操可有六万兵马？')
  assert.equal(dialogueCues([raw('我们明天不能出发')],'我们明天步能出发。')[0].text,'我们明天不能出发。')
  assert.equal(dialogueCues([raw('AB12曹操可有五万冰马')],'AB12曹操可有五万兵马？')[0].text,'AB12曹操可有五万兵马？')
  const result=dialogueCues([raw('我们明天就出发'),raw('曹操可有五万冰马',3000,4200)],script+'\n我们明天就出发。')
  assert.equal(result[1].text,'曹操可有五万冰马')
})

test('长句优先在标点处分行，每条最多两行并保持原时段',()=>{
  const text='山下传来了战鼓声，大军已经准备出发。将军正在检查城门和五万兵马的粮草是否准备妥当。'
  const rows=dialogueCues([raw(text)])
  validate(rows,defaults,2700)
  assert.equal(rows[0].start,500)
  assert.equal(rows.at(-1).stop,2700)
  assert.ok(rows.length>1)
  assert.equal(rows.map(c=>c.text.replaceAll('\n','')).join(''),text)
  for(const c of rows){
    assert.ok(c.text.split('\n').length<=2)
    assert.ok(c.text.split('\n').every(l=>[...l].length<=16))
  }
})

test('按转码后的偏移合并，静音保留位置，黑边不纳入烧录区域',()=>{
  const parts=[
    {offset:0,ms:966,cues:[raw('前',250,980)]},
    {offset:966,ms:1101,cues:[]},
    {offset:2067,ms:3000,cues:[raw('后')],image:{width:608,height:1080}}
  ]
  const rows=mergeCues(parts,4500)
  assert.deepEqual(rows,[raw('前',250,966),raw('后',2567,4500)])
  const {srt,ass}=subtitleFiles(rows,defaults,1920,1080,parts)
  assert.match(srt,/00:00:02,567 --> 00:00:04,500/)
  assert.match(ass,/Default,,689,689,97,,\{\\fs/)
})
