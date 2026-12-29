import {execFileSync} from 'node:child_process'
import {cpSync,mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {createHash} from 'node:crypto'

process.chdir(join(import.meta.dirname,'..'))
const out=resolve('.data/nas-release')
mkdirSync(out,{recursive:true})
const temp=mkdtempSync(join(out,'extension-'))
const src=resolve('jimeng-extension')
const manifest=JSON.parse(readFileSync(join(src,'manifest.json'),'utf8').replaceAll('127.0.0.1','192.168.5.106'))
manifest.name='DoermeVideo NAS · 即梦素材'
manifest.description='插入即梦素材和提示词，支持连续生成，以及核对水印设置后将当前对话成片批量传回 NAS 片场。'
const jimeng=manifest.content_scripts.find(item=>item.js.includes('monitor.js'))
jimeng.js.push('returnsPage.js')
manifest.content_scripts.push({matches:jimeng.matches,js:['officialExport.js'],world:'MAIN',run_at:'document_start'})
const archive=join(out,'DoermeVideo-NAS-jimeng-'+manifest.version+'.zip')
try{
  const folder=join(temp,'extension')
  mkdirSync(folder)
  for(const file of new Set([...manifest.content_scripts.flatMap(item=>item.js),
    'studio.js','worker.js','queue.js','panel.css','panel.js','matches.js','returnsPanel.js'])){
    if(file.endsWith('.js')) execFileSync(process.execPath,['--check',join(src,file)])
    cpSync(join(src,file),join(folder,file))
  }
  writeFileSync(join(folder,'panel.html'),readFileSync(join(src,'panel.html'),'utf8').replace('本机片场','NAS 片场'))
  writeFileSync(join(folder,'manifest.json'),JSON.stringify(manifest,null,2)+'\n')
  const zip=join(temp,'extension.zip')
  if(process.platform==='win32')execFileSync('tar.exe',['-a','-cf',zip,'.'],{cwd:folder})
  else execFileSync('zip',['-qr',zip,'.'],{cwd:folder})
  renameSync(zip,archive)
  cpSync(folder,join(out,'extension'),{recursive:true})
  console.log(createHash('sha256').update(readFileSync(archive)).digest('hex'),archive)
}finally{
  rmSync(temp,{recursive:true,force:true,maxRetries:3})
}
