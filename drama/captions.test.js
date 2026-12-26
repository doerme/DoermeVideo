import test from 'node:test'
import assert from 'node:assert/strict'
import {defaults,validate,stamp,subtitleFiles} from './captions.js'

const lines=[
  {start:650,stop:2370,text:'今天晴天。'},
  {start:11000,stop:13999,text:'你好，关羽。\n欢迎回家！'}
]

test('字幕保留无声段的间隔，SRT 使用毫秒，烧录按厘秒取整',()=>{
  const {rows,style}=validate(lines,defaults,16000)
  const {srt,ass}=subtitleFiles(rows,style,1920,1080)
  assert.match(srt,/00:00:00,650 --> 00:00:02,370/)
  assert.match(srt,/00:00:11,000 --> 00:00:13,999\r\n你好，关羽。\r\n欢迎回家！/)
  assert.ok(ass.includes('00:00:11.00,00:00:14.00,Default'))
  assert.ok(ass.includes('你好，关羽。\\N欢迎回家！'))
  assert.equal(stamp(3600001),'01:00:00,001')
  assert.equal(stamp(59999,true),'00:01:00.00')
})

test('校对时间不能为负数、重叠、越界或结束早于开始',()=>{
  for(const patch of [{start:-10},{start:1000},{stop:11000},{stop:17000},{stop:null},{text:'  '}]){
    const list=[lines[0],{...lines[1],...patch}]
    assert.throws(()=>validate(list,defaults,16000))
  }
  for(const patch of [{size:500},{bottom:101},{color:'yellow'},{outline:-1}]){
    assert.throws(()=>validate(lines,{...defaults,...patch},16000))
  }
})

test('无声成片可导出空 SRT，样式参数不被对白改写',()=>{
  assert.equal(subtitleFiles([],defaults,640,360).srt,'')
  const {ass}=subtitleFiles([{...lines[0],text:'{\\pos(0,0)}对白'}],defaults,1080,1920)
  assert.ok(!ass.includes('\\pos'))
})
