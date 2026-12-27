#!/bin/sh
# 在 NAS 主机执行。只切换静态页面，保留已打开页面引用的旧资源。
set -eu
fail() { echo "$*" >&2; exit 1; }
action=${1:-check}
case "$action" in
  check|publish) ;;
  rollback) echo "${2:-}" | grep -Eq '^[0-9]{8}-[0-9]{6}-[0-9]+$' || fail "备份编号无效" ;;
  *) fail "未知操作" ;;
esac

id=$(docker ps -q --filter label=com.docker.compose.project=studio4317 --filter label=com.docker.compose.service=studio)
[ "$(echo "$id" | wc -w)" -eq 1 ] || fail "请检查 studio4317 项目的 studio 容器是否在运行"
app=$(docker inspect -f '{{range .Mounts}}{{if and (eq .Type "bind") (eq .Destination "/studio/app")}}{{.Source}}{{end}}{{end}}' "$id")
case "$app" in /*) ;; *) fail "找不到 /studio/app 的宿主机挂载目录" ;; esac
web="$app/dist"
echo "目标容器 $id，网页目录 $web"
[ -f "$app/login.html" ] && [ -s "$web/index.html" ] && [ -d "$web/assets" ] || fail "NAS 网页目录不完整"
[ -w "$web" ] && [ -w "$web/assets" ] || fail "需要网页目录写权限，可使用 --sudo"

# 登录前只检查公开入口和访问控制。用容器内的文件核实实际挂载及网页资源。
verify() {
  digest=$(sha256sum "$1")
  docker exec -i "$id" node --input-type=module - "${digest%% *}" <<'NODE'
import {readFileSync,statSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {get} from 'node:http'
const html=readFileSync('/studio/app/dist/index.html')
if (createHash('sha256').update(html).digest('hex')!==process.argv[2]) throw Error('容器页面与部署文件不一致')
const files=[...html.toString().matchAll(/(?:src|href)="(\/assets\/[\w.-]+)"/g)]
if (!files.length) throw Error('找不到网页资源')
for (const [,path] of files) {
  if (!statSync('/studio/app/dist'+path).size) throw Error('资源为空 '+path)
}
const host=process.env.NAS_HOST
if (!host) throw Error('缺少 NAS_HOST')
for (const [path,status] of [['/',200],['/api/state',401]]) {
  const response=await new Promise((resolve,reject)=>{
    get({host:'127.0.0.1',port:4317,path,headers:{Host:host},signal:AbortSignal.timeout(5000)},resolve).on('error',reject)
  })
  if (response.statusCode!==status) throw Error(path+' 返回 '+response.statusCode)
  let body=''
  for await (const chunk of response) body+=chunk
  if (path==='/' && !body.includes('/login')) throw Error('登录页校验失败')
}
NODE
}
verify "$web/index.html"
echo "挂载目录、静态资源、登录页和登录保护检查通过"
[ "$action" != check ] || exit 0

backups="$app/../web-backups"
mkdir -p "$backups"
exec 9>"$backups/deploy.lock"
flock -n 9 || fail "已有部署正在运行"
version="$(date +%Y%m%d-%H%M%S)-$$"
backup="$backups/$version.html"
pending="$web/.index-$version"
switched=no
finish() {
  result=$?
  trap - EXIT HUP INT TERM
  if [ "$switched" = yes ]; then
    echo "发布检查失败，正在恢复 $backup" >&2
    cp -p "$backup" "$pending" && mv -f "$pending" "$web/index.html" && verify "$backup" ||
      fail "自动恢复未通过，请手动检查 $backup"
    echo "已恢复原页面" >&2
  fi
  rm -f "$pending"
  exit "$result"
}
trap finish EXIT
trap 'exit 1' HUP INT TERM

if [ "$action" = rollback ]; then
  entry="$backups/$2.html"
else
  entry=index.html
  grep -q '/assets/' "$entry" || fail "构建入口无效"
  for asset in assets/*; do
    [ -s "$asset" ] && [ -f "$asset" ] || fail "静态资源无效"
    if [ -e "$web/$asset" ]; then
      cmp -s "$asset" "$web/$asset" || fail "发现同名不同内容的资源 $asset"
    else
      install -m 644 "$asset" "$web/$asset"
      cmp -s "$asset" "$web/$asset" || fail "复制校验失败 $asset"
    fi
  done
fi
[ -s "$entry" ] || fail "找不到版本入口 $entry"
if cmp -s "$entry" "$web/index.html"; then
  echo "页面已经是目标版本"
  exit 0
fi
cp -p "$web/index.html" "$backup"
echo "已备份当前页面，回退编号 $version"
install -m 644 "$entry" "$pending"
switched=yes
mv -f "$pending" "$web/index.html"
verify "$entry"
switched=no
echo "发布完成，刷新 NAS 片场即可使用"
