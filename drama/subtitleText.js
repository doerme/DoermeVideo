import {pinyin} from 'pinyin-pro'
import {Converter} from 'opencc-js'
const simplify=Converter({from:'t',to:'cn'})
const numberChar=char=>'零一二三四五六七八九'[char]??char

// Only use a script as evidence for words that were actually heard.
function speech(text) {
  return text.replace(/(?:^|(?<=[\n。！？]))\s*(?:音效|配乐|背景音乐|动作|画面|镜头)[：:][^\n]*/gu,'\n')
    .replace(/[（(【\[].*?[）)】\]]/gu,'')
    .replace(/(?:^|(?<=[。！？\n」”]))\s*[\p{L}·]{1,12}\s*[：:]\s*/gu,'')
    .replace(/(?:^|(?<=[。！？\n」”]))\s*[\p{L}·]{1,5}(?=「|“)/gu,'')
    .replace(/[“”「」"『』]/gu,'').trim()
}

function syllables(text) {
  return pinyin(text,{toneType:'none',type:'array',nonZh:'spaced'})
}

const protectedWord=/[零〇一二三四五六七八九十百千万亿两不没勿别莫无非未否\d]/
const rhyme=s=>s?.replace(/^(?:[zcs]h|[bpmfdtnlgkhjqxzcsryw])/,'')
// A close syllable is only evidence in a longer, otherwise matching phrase.
// Permit common final-nasal/medial errors, e.g. lin/ling and yun/yuan.
const finalKey=s=>s?.replace(/ng$/,'n').replace(/^yuan$/,'yun')
function closeSound(a,b){
  if(!a||!b)return false
  return finalKey(a)===finalKey(b) || (rhyme(a)===rhyme(b) && (rhyme(a).length>1 || a==='yi' || b==='yi'))
}

// Match a contiguous window in reading order. Do not insert script-only words,
// or replace a spoken negation, number or verb simply because the rest matches.
function corrector(dialogue) {
  const line=simplify(speech(dialogue.slice(0,8000)))
  const chars=[...line.matchAll(/[\p{L}\p{N}]/gu)]
  const words=chars.map(m=>numberChar(m[0]))
  const sounds=syllables(words.join(''))
  let cursor=0
  return spoken=>{
    const letters=[...spoken.matchAll(/[\p{L}\p{N}]/gu)]
    const n=letters.length
    if(!n || n>100 || !chars.length)return null
    const originals=letters.map(m=>numberChar(m[0]))
    const heard=syllables(originals.join(''))
    let best=-1,score=0,fixName=false,fixNear=false
    for(let i=cursor;i+n<=words.length;i++){
      let exact=0,similar=0,near=0
      // A two-character name can have two wrong initials ("逃超" for "曹操").
      // Require matching finals and a long, exact continuation before using it.
      const name=n>=7 && [0,1].every(j=>sounds[i+j]&&rhyme(sounds[i+j])===rhyme(heard[j]) &&
        !protectedWord.test(words[i+j]+letters[j][0])) &&
        originals.slice(2).every((m,j)=>m===words[i+j+2])
      for(let j=0;j<n;j++){
        if(originals[j]===words[i+j])exact++
        else if((sounds[i+j]&&sounds[i+j]===heard[j]) || (name&&j<2))similar++
        else if(closeSound(sounds[i+j],heard[j]))near++
      }
      const boundary=i===cursor || chars[i].index>chars[i-1].index+chars[i-1][0].length
      const ends=i+n===words.length || chars[i+n].index>chars[i+n-1].index+chars[i+n-1][0].length
      const clause=boundary&&ends
      const phonetic=exact+similar===n && (n>=5 || (clause&&n>=2&&exact>=1))
      const close=near>0 && exact+similar+near===n && (
        (near===1 && n>=4 && (exact>=n*.6 || (clause&&exact>=1))) ||
        (n>=6 && clause && exact>=n*.5 && near<=Math.max(2,Math.floor(n/5))))
      if(!phonetic&&!close&&(exact+similar<n*.85 || exact<Math.min(n,Math.max(2,n*.5))))continue
      const value=exact+similar*.75+near*.35+(clause ? .1 : 0)
      if(value>score){score=value;best=i;fixName=name;fixNear=close}
      if(exact===n)break
    }
    if(best<0)return null
    cursor=best+n
    let result=''
    for(let j=0;j<n;j++){
      const pos=best+j
      const original=letters[j][0]
      const correct=((sounds[pos]&&sounds[pos]===heard[j]) || (fixName&&j<2) ||
        (fixNear&&closeSound(sounds[pos],heard[j]))) && !protectedWord.test(original+words[pos])
      result+=correct||originals[j]===words[pos] ? chars[pos][0] : original
      const punctuation=line.slice(chars[pos].index+chars[pos][0].length,chars[pos+1]?.index)
      const own=spoken.slice(letters[j].index+original.length,letters[j+1]?.index)
      result+=punctuation.match(/^[，。？！、；…]+/)?.[0] || own
    }
    return result.trim()
  }
}

function wrap(text) {
  const chars=Array.from(text)
  const lines=[]
  while(chars.length>16){
    let split=16
    for(let i=16;i>=8;i--){
      if(/[，、。？！；,…!?]/.test(chars[i-1])){split=i;break}
    }
    if(/[，、。？！；,…!?]/.test(chars[split]))split--
    lines.push(chars.splice(0,split).join('').trim())
  }
  lines.push(chars.join('').trim())
  return lines.filter(Boolean)
}

// Whisper sometimes returns a single sentence for speech on both sides of a
// long pause. Prefer a nearby clause boundary to a purely proportional split.
function phrases({start,stop,spans=[]},text){
  const speech=spans.map(s=>({start:Math.max(start,s.start),stop:Math.min(stop,s.stop)}))
    .filter(s=>s.stop-s.start>=150)
  if(!speech.length)return [{start,stop,text}]
  const chars=Array.from(text)
  if(chars.length<speech.length*2){
    const longest=speech.reduce((a,b)=>b.stop-b.start>a.stop-a.start?b:a)
    return [{...longest,text}]
  }
  let remaining=speech.reduce((sum,s)=>sum+s.stop-s.start,0)
  return speech.map((segment,i)=>{
    const length=segment.stop-segment.start
    const ideal=chars.length*length/remaining
    const max=chars.length-(speech.length-i-1)*2
    let split=Math.min(max,Math.max(2,Math.round(ideal)))
    let distance=4
    if(i<speech.length-1){
      for(let k=2;k<=max;k++){
        const score=Math.abs(ideal-k)+(/[，,；、]/.test(chars[k-1])?1:0)
        if(score<distance&&/[，,；、。！?？!]/.test(chars[k-1])){split=k;distance=score}
      }
    }
    remaining-=length
    return {...segment,text:chars.splice(0,split).join('').trim()}
  })
}

export function dialogueCues(raw,dialogue='') {
  const correct=corrector(dialogue)
  const cues=[]
  for(const cue of raw){
    const heard=simplify(speech(cue.text)).replace(/\s+/gu,' ').trim()
    if(!heard || /^(?:音乐|背景音乐|纯音乐|音效|掌声|笑声|沉默|无对白|music|silence)[。.!！]*$/iu.test(heard))continue
    if(!/[\p{L}\p{N}]/u.test(heard))continue
    const fixed=correct(heard)
    const chunks=phrases(cue,fixed??heard)
    // A skipped or improvised word can prevent a complete utterance matching.
    // Give the individual speech spans a chance without moving any timestamps.
    for(const chunk of chunks){
      if(!fixed&&chunks.length>1)chunk.text=correct(chunk.text)??chunk.text
      append(chunk)
    }
  }
  return cues

  function append({start,stop,text}){
    const lines=wrap(text)
    const length=lines.join('').length
    let used=0,from=start
    for(let i=0;i<lines.length;i+=2){
      const group=lines.slice(i,i+2)
      used+=group.join('').length
      const end=start+Math.round((stop-start)*used/length)
      if(end>from)cues.push({start:from,stop:end,text:group.join('\n')})
      from=end
    }
  }
}

export function mergeCues(parts,limit) {
  const cues=[]
  for(const part of parts){
    for(const cue of part.cues){
      const start=part.offset+cue.start
      const stop=Math.min(part.offset+cue.stop,part.offset+part.ms,limit)
      if(stop>start)cues.push({start,stop,text:cue.text})
    }
  }
  return cues
}
