import express from 'express'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { startDatabase, media } from './database.js'
import { seed } from './seed.js'
import { api } from './api.js'

const port = Number(process.env.DRAMA_PORT || 4317)
const host = '127.0.0.1:' + port
const url = 'http://' + host
const app = express()
app.disable('x-powered-by')
app.use((req, res, next) => {
  const extension = /^chrome-extension:\/\/[a-p]{32}$/.test(req.headers.origin)
  const bridge = req.path.startsWith('/api/jimeng/task/') && extension
  if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== url && !bridge)) return res.sendStatus(403)
  if (bridge) {
    res.set('Access-Control-Allow-Origin', req.headers.origin)
    res.set('Access-Control-Allow-Headers', 'Content-Type, X-Drama, Authorization')
    res.set('Access-Control-Allow-Methods', 'POST')
    if (req.method === 'OPTIONS') return res.sendStatus(204)
  }
  res.set('X-Content-Type-Options', 'nosniff')
  res.set('X-Frame-Options', 'DENY')
  next()
})
app.use('/media', express.static(media, { index:false, immutable:true, maxAge:'1d' }))
app.use(express.static('dist'))
app.use(express.json({limit:'8mb'}))
app.use('/api', (req,res,next) => {
  if (req.method === 'POST' && req.get('X-Drama') !== 'local') return res.sendStatus(403)
  next()
})
const server = createServer(app)
let database
let closing = false
async function stop() {
  if (closing) return
  closing = true
  await new Promise(resolve => server.close(resolve))
  if (database) await database.stop()
}

try {
  if (!existsSync('dist/index.html')) throw new Error('请先运行 npm run build')
  await new Promise((resolve,reject) => {
    server.once('error', reject)
    server.listen(port,'127.0.0.1',resolve)
  })
  database = await startDatabase()
  await seed(database.pool)
  app.use('/api', api(database.pool))
  app.post('/api/stop', (req,res) => {
    res.json({ok:true})
    stop().catch(console.error)
  })
  console.log('短剧管理系统已启动 ' + url)
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  if (process.argv.includes('--open')) {
    spawn('rundll32.exe', ['url.dll,FileProtocolHandler',url], { stdio:'ignore', windowsHide:true }).unref()
  }
} catch (error) {
  console.error(error.message)
  await stop()
  process.exitCode = 1
}
