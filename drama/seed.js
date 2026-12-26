import { readFile, copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { media, transaction } from './database.js'

const scenes = [
  ['小镇岔路口', '01-初次相遇'],
  ['花园长凳', '02-分享蛋糕'],
  ['博士家门口', '03-遇见熊猫博士'],
  ['托托的新家', '04-托托的新家']
]
const characters = [
  ['啾啾', '蓝色星星蝴蝶结、淡紫斗篷，身高约为糯米的一半', '啾啾'],
  ['糯米', '奶白橘纹猫，紫色星月尖帽和星星魔法棒', '糯米'],
  ['托托', '黄圆头、橙色脸颊、绿龟壳', '托托-拟人化角色三视图-胸甲调整版'],
  ['熊猫博士', '黑色学士帽、圆眼镜、黄领结和红背带', '熊猫博士-角色三视图']
]
const props = {
  '牛皮纸袋': [1,2,3], '地图': [3,4,5,6,7,8,9,13,14,15,17,18,19,20],
  '木路牌': [4,5,6,8,9,13], '草莓蛋糕': [15,16], '白盘': [15,16], '小叉': [15],
  '红苹果': [16,17,18], '藤篮': [17,18,19,20], '三盆花': [23,24,25,26,27]
}
const directions = [
  '全景 / 下摇后跟拍', '双人中景 / 向右跟拍', '近景 / 右摇至岔路口',
  '中景 / 缓推、横移', '三人中景 / 降至啾啾视线高度', '近景 / 缓推',
  '中近景 / 顺视线下摇', '三人中景 / 横移', '全景 / 正面后退跟拍',
  '全景至特写 / 侧跟、推近门把手', '全景 / 低机位固定', '全景 / 横向跟拍',
  '过肩近景 / 从地图上摇', '中景 / 侧面跟拍', '三人中景 / 缓推',
  '近景 / 下摇后贴地跟拍', '中景 / 低机位跟拍后抬升', '四人中景 / 移向托托',
  '近景至中景 / 缓慢拉开', '四人中景 / 正面转侧面', '全景 / 侧面跟拍',
  '低机位全景 / 跟拍影子后上摇', '全景 / 顺视线缓推', '过肩中景 / 缓推',
  '中景 / 横移', '四人中景 / 固定', '全景 / 拉远后停住'
]
const summary = '托托刚搬到小镇，出门后迷了路。啾啾和糯米陪他寻找新家，途中遇见热心的邻居熊猫博士。'
const body = `第一幕　陌生的小镇
啾啾和糯米沿石板路出门。啾啾拿出一袋小蛋糕，两人听见路边的叹息。托托拿着地图站在岔路口，急得原地转圈。

第二幕　迷路的托托
托托昨天才搬来，只记得家门口有一棵大树、一扇黄色的门和三盆花。啾啾和糯米陪他上路。

第三幕　寻找黄色的门
三人认错一扇门，又走进死胡同。托托累了，大家在长凳上分享小蛋糕。一颗苹果滚到托托脚边。

第四幕　热心的熊猫博士
托托把苹果还给熊猫博士。博士听完描述，认出这位新邻居，带三人走向大树下的小屋。

第五幕　新家，新朋友
托托找到家，约好明天和伙伴们再见。四个朋友在夕阳下挥手告别。`

function parse(text) {
  const entries = [...text.matchAll(/^(\d{2})　(.+?)　\d+:\d+–\d+:\d+\n参考　(.+)\n\n(.+)\n\n配音　(.+)$/gm)]
  if (entries.length !== 27 || entries.some((entry, i) => Number(entry[1]) !== i + 1)) {
    throw new Error('首集提示词文件格式有误，请检查 27 段的编号和内容。')
  }
  return entries.map(([, id, title, reference, prompt, voice], index) => {
    const [framing, movement] = directions[index].split(' / ')
    const dialogue = voice.replace(/音效　.*?(?=熊猫博士画外音|$)/, '')
    const sound = voice.replace(dialogue, '').replace('音效　', '')
    const description = prompt.split('。').slice(2).join('。').split('啾啾是戴')[0]
    return { position: Number(id), title, reference, prompt, dialogue, sound, description, framing, movement }
  })
}

async function addAsset(db, script, episode, kind, name, description, version, source) {
  const asset = await db.query('INSERT INTO assets(script_id,kind,name,description) VALUES($1,$2,$3,$4) RETURNING id',
    [script, kind, name, description])
  const file = source ? randomUUID() + '.png' : null
  if (source) await copyFile(join('..', source + '.png'), join(media, file))
  const result = await db.query('INSERT INTO versions(asset_id,name,file) VALUES($1,$2,$3) RETURNING id',
    [asset.rows[0].id, version, file])
  const id = result.rows[0].id
  if (episode) await db.query('INSERT INTO episode_assets VALUES($1,$2)', [episode, id])
  return id
}

export async function seed(pool) {
  await transaction(pool, async db => {
    const marker = await db.query("INSERT INTO imports VALUES('toto-01') ON CONFLICT DO NOTHING")
    if (!marker.rowCount) return
    const clips = parse((await readFile('../托托的新朋友-即梦镜头提示词.txt', 'utf8')).replace(/\r/g, ''))
    const script = (await db.query('INSERT INTO scripts(name,summary,body) VALUES($1,$2,$3) RETURNING id',
      ['托托的新朋友', summary, body])).rows[0].id
    const episode = (await db.query('INSERT INTO episodes(script_id,number,title,summary) VALUES($1,1,$2,$3) RETURNING id',
      [script, '托托的新朋友', summary])).rows[0].id
    const versions = {}
    for (const [name, path] of scenes) {
      versions[name] = await addAsset(db, script, episode, '场景', name, path, '身高修正版', '场景图/身高修正版/' + path)
    }
    for (const [name, description, path] of characters) {
      versions[name] = await addAsset(db, script, episode, '角色', name, description, name === '托托' ? '绿色胸甲' : '标准造型', '三视图/' + path)
    }
    for (const name of ['街巷', '花园小路', '乡间石板路']) {
      versions[name] = await addAsset(db, script, episode, '场景', name, '', '默认')
    }
    for (const name of Object.keys(props)) {
      versions[name] = await addAsset(db, script, episode, '道具', name, '', '默认')
    }
    for (const shot of clips) {
      const {position: n, title, prompt, dialogue, sound, reference, description, framing, movement} = shot
      const clip = (await db.query(
        'INSERT INTO clips(episode_id,position,title,seconds,prompt,dialogue,sound,reference) VALUES($1,$2,$3,10,$4,$5,$6,$7) RETURNING id',
        [episode, n, title, prompt, dialogue, sound, reference])).rows[0].id
      await db.query('INSERT INTO shots(clip_id,position,seconds,description,framing,movement) VALUES($1,1,10,$2,$3,$4)',
        [clip, description, framing, movement])
      const scene = n <= 9 ? scenes[0][0] : n <= 12 ? '花园小路' : n === 13 ? '街巷' :
        n <= 16 ? scenes[1][0] : n <= 20 ? scenes[2][0] : n <= 22 ? '乡间石板路' : scenes[3][0]
      const used = [scene, '啾啾', '糯米']
      if (n >= 3) used.push('托托')
      if (n >= 17) used.push('熊猫博士')
      for (const [name, positions] of Object.entries(props)) if (positions.includes(n)) used.push(name)
      await db.query('INSERT INTO clip_assets SELECT $1, unnest($2::int[])', [clip, used.map(name => versions[name])])
    }
  })
}
