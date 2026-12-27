import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { build } from 'vite'

process.chdir(join(import.meta.dirname,'..'))
const {values,positionals}=parseArgs({
  allowPositionals:true,
  options:{
    check:{type:'boolean'}, sudo:{type:'boolean'}, rollback:{type:'string'},
    port:{type:'string',default:'22'}, help:{type:'boolean'}
  }
})
const [target]=positionals
if (values.help || !target) {
  console.log('npm run deploy:nas -- 用户名@NAS地址 [--port 22] [--sudo] [--check | --rollback 备份编号]')
  process.exit(values.help?0:1)
}
if (positionals.length!==1 || !/^[a-z0-9_][\w.-]*@[a-z0-9][\w.-]*$/i.test(target) ||
    !/^\d{1,5}$/.test(values.port) || +values.port<1 || +values.port>65535 ||
    (values.rollback!==undefined && (values.check || !/^\d{8}-\d{6}-\d+$/.test(values.rollback)))) {
  throw Error('请检查 SSH 目标、端口和回退编号。查看用法请加 --help。')
}

function run(command,args) {
  const result=spawnSync(command,args,{stdio:'inherit'})
  if (result.error) throw result.error
  if (result.status!==0) throw Error(command+' 执行失败，请检查上方输出。')
}

const temp=mkdtempSync(join(tmpdir(),'studio-web-'))
try {
  const action=values.check?'check':values.rollback?'rollback':'publish'
  const files=['deploy.sh']
  // Windows Git 可能把 Shell 脚本检出为 CRLF。
  writeFileSync(join(temp,'deploy.sh'),readFileSync('nas/deploy.sh','utf8').replaceAll('\r\n','\n'))
  if (action==='publish') {
    await build({mode:'nas',build:{outDir:'dist-nas'}})
    files.push('-C',join(process.cwd(),'dist-nas'),'index.html','assets')
  }
  const name='studio-web-'+randomUUID()+'.tgz'
  const archive=join(temp,name)
  run('tar',['-czf',archive,'-C',temp,...files])
  const sha=createHash('sha256').update(readFileSync(archive)).digest('hex')
  console.log('正在连接 '+target+'，操作为 '+action)
  run('scp',['-P',values.port,archive,target+':'+name])
  // 只把本次生成的文件传入远端临时目录。sudo 密码由远端终端读取。
  const remote=[
    'set -eu',
    'umask 077',
    'work=$(mktemp -d)',
    `archive="$PWD/${name}"`,
    `trap 'rm -rf "$work"; rm -f "$archive"' EXIT`,
    `echo '${sha}  ${name}' | sha256sum -c -`,
    `tar -xzf ${name} -C "$work"`,
    'cd "$work"',
    (values.sudo?'sudo ':'')+'sh deploy.sh '+action+' '+(values.rollback||'')
  ]
  run('ssh',['-p',values.port,...(values.sudo?['-t']:[]),target,remote.join('\n')])
} finally {
  rmSync(temp,{recursive:true,force:true})
}
