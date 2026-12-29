import test from 'node:test'
import assert from 'node:assert/strict'
import {previewQueue, timeline, locateTime} from './preview.js'

test('连播遵循片段位置，跳过未上传，优先选定版本，否则使用最新上传',()=>{
  const clips = [3,1,5,2,4].map(position=>({id:position,position,title:'片段'+position,status:'待生成'}))
  const videos = new Map([
    [1,[{id:1,file:'a.mp4',selected:true},{id:2,file:'b.mp4'}]],
    [3,[{id:3,file:'c.mp4'},{id:7,file:'d.mp4'}]],
    [4,[]],
    [5,[{id:6,file:'e.mp4'}]],
    [8,[{id:8,file:'other-episode.mp4'}]]
  ])
  const queue = previewQueue(clips,videos)
  assert.deepEqual(queue.map(v=>[v.position,v.file]),[[1,'a.mp4'],[3,'d.mp4'],[5,'e.mp4']])
  assert.deepEqual(clips.map(c=>c.position),[3,1,5,2,4])
  clips[0].position = 6
  videos.get(1)[0].selected = false
  assert.equal(queue[1].position,3)
  assert.deepEqual(previewQueue(clips,videos).map(v=>v.file),['b.mp4','e.mp4','d.mp4'])
  assert.deepEqual(previewQueue(clips,new Map()),[])
})

test('按实际时长跨段定位，分界点落在下一段开头，首尾不越界',()=>{
  const line = timeline([4.125,3.25,2.5].map(duration=>({duration,seconds:13})))
  assert.equal(line.total,9.875)
  assert.deepEqual(locateTime(line,-1),{index:0,offset:0})
  assert.deepEqual(locateTime(line,4.125),{index:1,offset:0})
  assert.deepEqual(locateTime(line,5.5),{index:1,offset:1.375})
  assert.deepEqual(locateTime(line,7.375),{index:2,offset:0})
  assert.deepEqual(locateTime(line,20),{index:2,offset:2.5})
})

test('时长未齐时禁用定位，跳过异常片段后重算时间轴',()=>{
  for (const duration of [undefined,NaN,Infinity,-1,0]) {
    const pending = timeline([{duration:4},{duration},{duration:3}])
    assert.equal(pending.loaded,2)
    assert.equal(locateTime(pending,5),null)
  }
  assert.equal(locateTime(timeline([]),0),null)
  const remaining = timeline([{duration:4},{duration:3}])
  assert.equal(remaining.total,7)
  assert.deepEqual(locateTime(remaining,5),{index:1,offset:1})
})
