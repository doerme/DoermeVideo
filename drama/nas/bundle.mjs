import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {build} from 'vite'

process.chdir(join(import.meta.dirname,'..'))
const out=resolve('.data/nas-release')
const tools=resolve('.data/render-tools')
for(const dir of [tools,out])mkdirSync(dir,{recursive:true})
const sha=file=>createHash('sha256').update(readFileSync(file)).digest('hex')
const stage=mkdtempSync(join(out,'stage-'))
const windows=process.platform==='win32'

function verified(name,url,digest){
  const file=join(tools,name)
  if(!existsSync(file)||sha(file)!==digest){
    const pending=join(stage,name+'.part')
    execFileSync(windows?'curl.exe':'curl',['-fsSL','--retry','3','--max-time','900',url,'-o',pending],{stdio:'inherit'})
    if(sha(pending)!==digest)throw Error('下载校验失败 '+name)
    renameSync(pending,file)
  }
  cpSync(file,join(stage,'runtime',name))
}

function pack(folder,name){
  const cwd=join(stage,folder)
  const zip=join(stage,name+'.zip')
  if(windows)execFileSync('tar.exe',['-a','-cf',zip,'.'],{cwd})
  else execFileSync('zip',['-qr',zip,'.'],{cwd})
  const dest=join(out,name+'.zip')
  renameSync(zip,dest)
  console.log(sha(dest)+'  '+dest)
}

try{
  const app=join(stage,'app')
  const runtime=join(stage,'runtime')
  mkdirSync(app)
  mkdirSync(runtime)
  for(const file of ['Dockerfile','.dockerignore','build.yaml']){
    writeFileSync(join(runtime,file),readFileSync('nas/ugreenlink/'+file,'utf8').replaceAll('\r\n','\n'))
  }
  verified('whisper-v1.8.2.tar.gz','https://codeload.github.com/ggml-org/whisper.cpp/tar.gz/refs/tags/v1.8.2',
    'bcee25589bb8052d9e155369f6759a05729a2022d2a8085c1aa4345108523077')
  verified('ggml-base-q5_1.bin','https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base-q5_1.bin',
    '422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898')
  verified('ggml-silero-v5.1.2.bin','https://huggingface.co/ggml-org/whisper-vad/resolve/e5614ed76a5dd4b03fad5068c89efcd2617a9d1e/ggml-silero-v5.1.2.bin',
    '29940d98d42b91fbd05ce489f3ecf7c72f0a42f027e4875919a28fb4c04ea2cf')
  pack('runtime','studio-runtime-182')

  // Build only from the allowlist. Never copy the live credentials, .data or a Windows node_modules.
  for(const file of ['api.js','changes.js','captions.js','cuts.js','jimeng.js','jimengReturns.js','references.js','render.js',
    'subtitles.js','subtitleText.js','schema.sql'])cpSync(file,join(app,file))
  for(const file of ['server.js','database.js','verify-episode.mjs','login.html','package.json','package-lock.json']){
    cpSync(join('nas/ugreenlink',file),join(app,file))
  }
  await build({mode:'nas',build:{outDir:'dist-nas'}})
  cpSync('dist-nas',join(app,'dist'),{recursive:true})
  execFileSync(process.execPath,[process.env.npm_execpath,'ci','--omit=dev','--ignore-scripts','--os=linux',
    '--cpu=arm64','--no-fund','--no-audit','--bin-links=false'],{cwd:app,stdio:'inherit'})
  execFileSync(process.execPath,['--input-type=module','-e',
    "await import('./subtitles.js');await import('./api.js');await import('./database.js')"],{cwd:app,stdio:'inherit'})
  pack('app','app-subtitles')
  cpSync(join(out,'app-subtitles.zip'),join(out,'app-returns-160.zip'))
  for(const name of ['build.yaml','backup.yaml','docker-compose.yaml']){
    cpSync(join('nas/ugreenlink',name),join(out,name))
  }
  const compose=readFileSync(join(out,'docker-compose.yaml'),'utf8')
  writeFileSync(join(out,'compose-returns-160.yaml'),compose.replace('./studio/app-subtitles:', './studio/app-returns-160:'))
  execFileSync(process.execPath,['nas/extension.mjs'],{stdio:'inherit'})
}finally{
  rmSync(stage,{recursive:true,force:true,maxRetries:3})
}
