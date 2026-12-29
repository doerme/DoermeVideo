import express from 'express'
import {readFileSync} from 'node:fs'
import {randomBytes,createHash} from 'node:crypto'
import {join} from 'node:path'
import {startDatabase,media,secrets} from './database.js'
import {api} from './api.js'
import {mountCuts} from './cuts.js'
import {mountSubtitles} from './subtitles.js'

const host=process.env.NAS_HOST||'192.168.5.106:4317'
const url='http://'+host
const remoteHost='app-4317-dh4300plus-3d67.cn82.ugdocker.link'
const remoteOrigin='https://'+remoteHost
const app=express()
const passwordHash=readFileSync(join(secrets,'login.sha256'),'utf8').trim()
const panels=new Map()
const sessions=new Map()
const ttl=12*3600
app.disable('x-powered-by')
app.use((req,res,next)=>{
  const extension=/^chrome-extension:\/\/[a-p]{32}$/.test(req.headers.origin)
  const localRequest=req.headers.host===host
  const remoteRequest=req.headers.host===remoteHost
  const expectedOrigin=remoteRequest ? remoteOrigin : url
  const bridge=localRequest && extension && /^\/api\/jimeng\/(task|panel)\//.test(req.path)
  if((!localRequest && !remoteRequest) || (req.headers.origin && req.headers.origin!==expectedOrigin && !bridge))return res.sendStatus(403)
  if(bridge){
    res.set('Access-Control-Allow-Origin',req.headers.origin)
    res.set('Access-Control-Allow-Headers','Content-Type, X-Drama, Authorization, X-Studio')
    res.set('Access-Control-Allow-Methods','POST')
    if(req.method==='OPTIONS') return res.sendStatus(204)
  }
  res.set({'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'})
  next()
})
app.post('/login',express.urlencoded({extended:false,limit:'1kb'}),(req,res)=>{
  const hash=createHash('sha256').update(String(req.body?.password||'')).digest('hex')
  if(hash!==passwordHash)return res.redirect(303,'/?failed=1')
  const id=randomBytes(32).toString('hex')
  for(const [key,expires] of sessions)if(expires<Date.now()){sessions.delete(key);panels.delete(key)}
  sessions.set(id,Date.now()+ttl*1000)
  panels.set(id,randomBytes(32).toString("hex"))
  res.cookie('dramaNas',id,{httpOnly:true,sameSite:'strict',secure:req.headers.host===remoteHost,maxAge:ttl*1000}).redirect(303,'/')
})
app.use((req,res,next)=>{
  const id=req.headers.cookie?.match(/(?:^|; *)dramaNas=([a-f0-9]{64})(?:;|$)/)?.[1]
  if(req.method==='POST' && req.path==='/logout'){
    sessions.delete(id); panels.delete(id)
    return res.clearCookie('dramaNas',{secure:req.headers.host===remoteHost}).redirect(303,'/')
  }
  if(req.headers.host===host && req.method==='POST'){
    if(/^\/api\/jimeng\/task\//.test(req.path))return next()
    if(req.path.startsWith('/api/jimeng/panel/') && [...panels].some(([key,token])=>token===req.get('X-Studio')&&sessions.get(key)>Date.now()))return next()
  }
  if(sessions.get(id)>Date.now()){res.locals.panelKey=panels.get(id);return next()}
  if(req.path==='/' && req.method==='GET')return res.sendFile('login.html',{root:process.cwd()})
  res.status(401).json({error:'请先登录 NAS 片场，刷新网页后再刷新插件。'})
})
app.use('/media',express.static(media,{index:false,cacheControl:false}))
app.use(express.static('dist',{cacheControl:false}))
app.use(express.json({limit:'8mb'}))
app.use('/api',(req,res,next)=>{
  if(req.method==='POST' && req.get('X-Drama')!=='local')return res.sendStatus(403)
  next()
})
app.post('/api/session',(req,res)=>res.json({panelKey:res.locals.panelKey}))
app.post('/api/cuts/:episode',(req,res,next)=>{
  if(['save','delete'].includes(req.body?.action))return next()
  res.status(422).json({error:'请在 Windows 版处理成片、转写和校对。'})
})
const db=await startDatabase()
await mountCuts(app,db.pool)
await mountSubtitles(app,db.pool)
app.use('/api',api(db.pool))
const server=app.listen(4317,'0.0.0.0',()=>console.log('片场已启动',url))
process.once('SIGTERM',()=>server.close(()=>db.stop()))
