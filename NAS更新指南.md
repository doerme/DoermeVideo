# DoermeVideo 绿联 NAS 更新指南

日常在 [NAS 片场](http://192.168.5.106:4317/) 保存工作。插件在电脑的 Chrome 中运行，数据来自 NAS。Windows 本地版和 NAS 版各自保存修改，首次迁移后不会自动同步。

| 这次改了什么 | 需要做什么 |
| --- | --- |
| 剧本、剧集、片段、分镜、参考图或视频 | 在 NAS 片场编辑或上传，保存后刷新即梦插件侧栏 |
| 网页界面，例如视频上传进度 | 用下方脚本发布 NAS 版页面 |
| 服务端代码或应用依赖 | 备份后更新 `studio/app`，启动应用容器并验收 |
| 镜像版本、端口、挂载目录或环境变量 | 修改现有项目的 Compose 配置并重新部署 |
| 即梦插件 | 在电脑上更新 NAS 版扩展，重新加载并刷新相关页面 |
| Windows 本地版新增的内容 | 少量改动在 NAS 补录，批量迁移先核对两端差异 |

## 从 Windows 发布网页

在仓库根目录打开 PowerShell，进入 `drama`。首次使用时安装依赖，确认电脑能运行 `ssh`、`scp` 和 `tar`，NAS 已开启 SSH。把示例中的 `你的账号` 换成 NAS 的 SSH 用户名。默认端口为 22，自定义端口可在命令末尾加 `--port 端口号`。账号已有 Docker 和项目目录写权限时可去掉 `--sudo`。

```powershell
cd drama
npm ci
npm run deploy:nas -- 你的账号@192.168.5.106 --sudo --check
```

`--check` 检查容器、网页挂载、资源、登录页及未登录时的接口访问限制。确认打印的网页目录属于当前项目后，日常更新在 `drama` 中执行这一条命令。

```powershell
npm run deploy:nas -- 你的账号@192.168.5.106 --sudo
```

脚本构建当前工作区的 NAS 页面，校验上传包，按 Compose 标签找到 `studio4317` 的 `studio` 容器。它先复制新增资源，把原入口备份到 `studio/web-backups`，再切换 `studio/app/dist/index.html`。应用持续运行，旧资源保留在 `dist/assets`。发布检查失败时自动恢复原入口。发布成功后刷新片场，登录检查视频状态筛选和上传进度。

需要手动回退时，用发布输出中的回退编号替换下面的示例编号。回退也会备份当前入口。

```powershell
npm run deploy:nas -- 你的账号@192.168.5.106 --sudo --rollback 20261226-153000-1234
```

仅生成网页文件可运行 `npm run build:nas`，输出在 `drama/dist-nas/`。脚本覆盖范围为前端静态资源。服务端、依赖、数据库结构、扩展和数据迁移按下文分别更新。

## 先核对项目和存储位置

在绿联「Docker → 项目」打开 **studio4317**。当前项目目录是共享文件夹 `docker/studio4317`，下文相对路径均从这个目录开始。

| 位置 | 用途 |
| --- | --- |
| `docker-compose.yaml` | 绿联项目配置。升级前以项目页面实际生效的配置为准 |
| `studio/app/` → `/studio/app` | 应用代码、网页构建产物、运行依赖和凭据，容器只读挂载 |
| `studio/initial/` → `/studio/initial` | 首次部署时的数据库快照和素材。程序检查到 `nas_install` 已有记录后会跳过导入 |
| `db` 的 `/var/lib/postgresql/data` | PostgreSQL 17 数据卷，保存剧本、分镜、素材关联和即梦记录 |
| `studio` 的 `/data/media` | 媒体数据卷中的目录，保存上传的图片、视频等文件 |

**只复制项目文件夹会漏掉上线后的数据。** 数据库和媒体使用 Docker 命名卷。升级前在两个容器的存储配置里记下实际卷名和挂载目标。更换项目名或卷名可能让应用连到空库，重新显示首次导入时的内容。

## 备份数据库和媒体

建议每天备份，升级和批量导入前再做一次。以下是手动备份步骤。选一个没有人在编辑、上传或运行任务的时间段，暂停 `studio` 服务的写入，保持 `db` 运行。数据库和媒体要来自同一次停写期间。

1. 保存当前生效的 Compose 配置、完整的 `studio/app`、初始化目录和对应版本的 Chrome 扩展。保留 `app/db-password`、`app/login.sha256` 以及单独保管的访问密码。备份放在限制访问的目录，并另存一份到其他设备。
2. 导出 PostgreSQL 的 `studio` 数据库，复制媒体目录。下面的命令在 **NAS 主机的 Linux Shell** 中执行，需要 Docker 权限。先进入含 `docker-compose.yaml` 的项目目录。备份目录建在项目旁边，执行前确认上级目录只有可信用户可读。
3. 检查导出结果，确认应用已恢复运行。升级时先完成下节的程序替换，再启动应用。

```sh
# 在 NAS 项目目录用 sh 运行以下脚本。首先核对项目名称及两个服务是否都在运行。
(
set -eu
umask 077
backup="../studio4317-backup-$(date +%Y%m%d-%H%M%S)"
mkdir "$backup"
project() {
  docker compose -p studio4317 -f docker-compose.yaml "$@"
}
project ps -a
app_id=$(project ps -q studio)
test -n "$app_id"
project stop studio
project exec -T db pg_dump -U studio -d studio -Fc > "$backup/studio.dump"
test -s "$backup/studio.dump"
project exec -T db pg_restore --list < "$backup/studio.dump" > "$backup/目录清单.txt"
docker cp "$app_id:/data/media" "$backup/media"
du -sh "$backup/studio.dump" "$backup/media"
)
```

单独做备份时，完成后在绿联 Docker「容器」中启动 `studio4317-studio-1`。如果备份失败，先启动原应用恢复访问，保留失败信息。目录清单只能确认备份头和目录可读，首次备份后要做一次隔离恢复演练。

## 更新 NAS 应用

1. **准备新版。** 从 `drama/` 复制 `api.js`、`captions.js`、`cuts.js`、`jimeng.js`、`references.js`、`render.js` 和 `schema.sql` 到应用目录，再从 `drama/nas/ugreenlink/` 复制 `server.js`、`database.js`、`login.html`、`package.json` 和 `package-lock.json` 到同一层。从 `drama/` 运行 `npm run build:nas`，将生成的 `dist-nas/` 作为应用目录的 `dist/`。在 Linux ARM64 环境的应用目录运行 `npm ci --omit=dev` 安装生产依赖。
2. **备份并停止写入。** 完成上节备份，确认 `studio` 已停止。保留旧版 `studio/app` 作为回退副本。数据库可以继续运行。
3. **替换程序。** 在 NAS 文件管理里，把新版应用先解压到独立目录，核对 `server.js`、`database.js`、`schema.sql`、`login.html`、`dist/index.html` 和 `node_modules/`。将旧版的 `db-password`、`login.sha256` 原样带入新版，再把新版放到原来的 `studio/app` 路径。只修单个文件时可仅替换该文件。
4. **启动或重新部署。** 只改程序时启动 `studio` 容器。若更改了 Compose，到「Docker → 项目 → studio4317 → Compose 配置」编辑并重新部署。保持原项目名和数据卷。当前配置使用本地镜像，更新镜像时先导入匹配的 ARM64 标签。PostgreSQL 跨大版本升级需要单独迁移数据库。
5. **检查启动日志。** 确认 `db` 健康、`studio` 已启动。已有项目升级时如果日志再次出现「导入完成」，先停止编辑并核对卷映射。启动过程会执行 `schema.sql`，涉及数据库结构变化时还要按新版说明执行迁移。

**注意目录层级。** 当前项目配置中的相对路径为 `./studio/app`、`./studio/initial` 和 `./studio/app/db-password`。压缩包内的 `compose.yaml` 按直接在解压目录部署编写，路径少一层 `studio/`。保留绿联项目中实际生效的路径。

## 电脑端数据和插件

- **回传电脑上的修改。** 先比较剧本、集号、片段和素材版本。少量变动在 NAS 网页补录或上传。批量迁移需要同时导出数据库记录和关联文件，先在测试库检查编号冲突和素材引用，再合并到 NAS。当前版本没有自动增量合并功能。替换 `initial/data.json`、直接复制 Windows 的 `drama/.data/postgres` 或只拷贝媒体都不能完成增量更新。
- **成片处理。** 合并视频、转写、校对和导出仍在 Windows 版完成。开工前核对本机的片段和视频版本。片段视频可上传到 NAS 对应片段，整集导出文件可另存到 NAS 共享目录。
- **升级扩展。** 将 NAS 版扩展更新到电脑固定目录 `D:\NAS4317\extension`，确认这一层能看到 `manifest.json`。在 `chrome://extensions` 重新加载带 **NAS** 的即梦素材扩展，保持本机旧版停用。仓库里的 `drama/jimeng-extension` 默认连接本机，发布前要保留 NAS 地址和登录会话适配。
- **打开片场。** 在即梦侧栏顶部点击「打开片场」。首次使用或会话过期时，在弹窗内登录。登录成功后侧栏自动读取片段，关闭弹窗后自动刷新。再次点击会唤回已打开的弹窗。编辑后请先保存，再关闭弹窗，无需单独打开或保留片场标签页。若 NAS 的 IP 改变，需同步调整 Compose 中的地址和端口绑定，以及扩展清单与脚本中的服务地址。

## 验收与回退

- [ ] 两个容器都在运行，打开局域网片场能登录。核对升级前记录的剧本数、剧集数以及最近修改的片段。
- [ ] 打开一张旧图，预览一个已有视频（如有），确认素材关联与版本正确。
- [ ] 刷新 NAS 插件侧栏，选同一剧集，核对片段标题、时长和提示词预览。验收无需点击「插入当前即梦」，该操作在满足零积分条件时可能自动生成。

**应用更新失败**时，先看 `studio` 和 `db` 日志。数据库结构仍兼容时，停止应用，换回旧版程序及原配置，再启动。若看到旧示例或素材丢失，先核对原来的两个数据卷，保留现有卷。

**需要恢复数据**时，先在隔离的项目里用 PostgreSQL 17 建立空的 `studio` 库，使用独立卷和单独端口。只启动测试数据库，通过 `docker exec -i 测试数据库容器名 pg_restore -U studio -d studio --exit-on-error < studio.dump` 导入备份（在备份目录执行，替换容器名），把备份的 `media` 目录还原到应用卷的 `/data/media`。核对库中已有 `nas_install` 记录，再启动匹配版本的应用并按上表验收。确认数据完整后再切换生产服务。

参考资料：[绿联 Docker 项目管理](https://support.ugnas.com/knowledgecenter/detail/article/zh-CN/411) · [Docker 数据卷](https://docs.docker.com/engine/storage/volumes/) · [PostgreSQL 17 数据导出](https://www.postgresql.org/docs/17/app-pgdump.html) · [数据库恢复](https://www.postgresql.org/docs/17/app-pgrestore.html)
