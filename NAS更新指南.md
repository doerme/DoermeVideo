# DoermeVideo 绿联 NAS 更新指南

日常在 [NAS 片场](http://192.168.5.106:4317/) 保存工作。插件在电脑的 Chrome 中运行，数据来自 NAS。Windows 本地版和 NAS 版各自保存修改，首次迁移后不会自动同步。

| 这次改了什么 | 需要做什么 |
| --- | --- |
| 剧本、剧集、片段、分镜、参考图或视频 | 在 NAS 片场编辑或上传，保存后刷新即梦插件侧栏 |
| 网页界面，例如视频上传进度 | 用下方脚本发布 NAS 版页面 |
| 服务端代码或应用依赖 | 备份后更新当前挂载的应用目录，启动应用容器并验收 |
| 镜像版本、端口、挂载目录或环境变量 | 修改现有项目的 Compose 配置并重新部署 |
| 即梦插件 | 在电脑上更新 NAS 版扩展，重新加载并刷新相关页面 |
| Windows 本地版新增的内容 | 少量改动在 NAS 补录，批量迁移先核对两端差异 |

## 智能字幕首次升级

本次升级涉及应用、数据库和 ARM64 镜像。请先部署服务端，再使用日常静态网页发布命令。以下步骤针对已有的 `studio4317`，原数据库中必须有 `nas_install` 记录。若项目名称、命名卷、主机地址或目录结构有变化，先按实际配置调整。

1. 在 Windows 的 `drama` 目录执行 `npm ci` 和 `npm run bundle:nas`。输出位于 `.data/nas-release`。打包会校验 whisper.cpp v1.8.2、ggml-base-q5_1、Silero VAD 的 SHA-256，复用本地缓存。包内不含账号凭据、数据库或素材。
2. 将 `studio-runtime-182.zip` 解压到共享文件夹 `docker/studio-runtime-182`。在绿联 Docker 中用此目录创建独立项目，导入 `build.yaml`。构建需要本地 `node:24-bookworm-slim` ARM64 基础镜像及 Debian 软件源。等待 `studio-subtitles:1.8.2-arm64` 镜像生成，检查临时容器输出 `Subtitle runtime ready linux arm64` 后正常退出。构建包括模型加载、人声检测、中文字体和视频编码测试。此项目不挂载生产数据。
3. 将 `app-subtitles.zip` 解压为 `docker/studio4317/studio/app-subtitles`，确认这一层直接包含 `server.js`、`node_modules` 和 `dist`。保留旧版 `studio/app` 及其中的两个凭据文件。日后升级请用新的版本目录或先备份当前版本。
4. 暂停编辑和上传。核对数据库卷、媒体卷分别为 `studio4317_pgdata`、`studio4317_files`。正常停止整个 `studio4317` 项目。在共享文件夹 `docker` 下用一个新的同级目录创建独立备份项目，导入 `backup.yaml`。它会在确认 PostgreSQL 17 干净关闭后，以只读方式挂载原卷，备份 Compose、应用、初始化目录、数据库和媒体，逐一比对 tar 内容并校验 SHA-256。只在日志出现 `STUDIO BACKUP VERIFIED` 且 `snapshots/studio4317-…/COMPLETE` 存在时继续。若失败，先启动原项目。备份包含凭据，限制访问并另存一份。下文的 pg_dump 流程可用于额外的逻辑备份。
5. 在**原有项目**的 Compose 配置中核对并应用新版 `docker-compose.yaml`，保留原来的项目名、端口、网络和命名卷。它以只读方式挂载新应用目录，并单独读取旧应用目录里的数据库密码和登录校验值。`STUDIO_EXISTING=1` 会在缺少原安装记录时中止启动。启动时自动建表，无需重新导入素材。重新登录网页并刷新插件。
6. 验收片段选择、字幕、播放和下载。可在项目目录执行 `docker compose -p studio4317 exec -T studio node verify-episode.mjs 21 '龙归大海，虎出牢笼' --export`。选择没有后台任务的时段，脚本以只读方式查询并在临时目录识别、合并、烧录和检查时间码，随后清理临时文件。连续命中剧本文字的条数仅用于定位需要人工复核的片段。此命令不写入正式字幕。

**回退应用**时停止新版，恢复升级前的 Compose 配置并启动原项目。新增表可保留，原程序和旧数据仍在。物理备份恢复需在隔离的空目录和新卷中进行，先在快照目录执行 `sha256sum -c SHA256SUMS`。将 `postgres17.tar` 和 `files.tar` 分别解压到空的数据库卷和媒体卷，保留归属和权限，用同版本 PostgreSQL 17 验证。应用和配置在 `application.tar`。不要把备份解压覆盖运行中的数据库。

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

脚本构建当前工作区的 NAS 页面，校验上传包，按 Compose 标签找到 `studio4317` 的 `studio` 容器。它先复制新增资源，把原入口备份到 `studio/web-backups`，再切换当前应用目录下的 `dist/index.html`。应用持续运行，旧资源保留在 `dist/assets`。发布检查失败时自动恢复原入口。发布成功后刷新片场，登录检查视频状态筛选和上传进度。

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
| `studio/app-subtitles/` → `/studio/app` | 智能字幕版的应用、网页和依赖。旧版 `studio/app/` 保留原程序和凭据 |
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

1. **准备新版。** 从 `drama/` 运行 `npm run bundle:nas`，使用独立生成的应用包。按上方升级步骤检查运行镜像和原凭据挂载。
2. **备份并停止写入。** 完成上节备份，确认 `studio` 已停止。保留旧版 `studio/app` 作为回退副本。数据库可以继续运行。
3. **替换程序。** 在 NAS 文件管理里，把新版应用先解压到独立目录，核对 `server.js`、`database.js`、`schema.sql`、`login.html`、`dist/index.html` 和 `node_modules/`。保留原来的凭据文件和回退目录，只调整 `/studio/app` 对应的宿主机程序路径。
4. **启动或重新部署。** 只改程序时启动 `studio` 容器。若更改了 Compose，到「Docker → 项目 → studio4317 → Compose 配置」编辑并重新部署。保持原项目名和数据卷。当前配置使用本地镜像，更新镜像时先导入匹配的 ARM64 标签。PostgreSQL 跨大版本升级需要单独迁移数据库。
5. **检查启动日志。** 确认 `db` 健康、`studio` 已启动。已有项目升级时如果日志再次出现「导入完成」，先停止编辑并核对卷映射。启动过程会执行 `schema.sql`，涉及数据库结构变化时还要按新版说明执行迁移。

**注意目录层级。** 智能字幕版从 `./studio/app-subtitles` 加载程序，仍从 `./studio/app` 读取 `db-password` 和 `login.sha256`。保留这两个目录和 `./studio/initial`。将生成的 `docker-compose.yaml` 应用在项目根目录，不要把它放在应用包内。

## 远程 Chromium 回传视频（1.6.0）

1. 在 NAS 的 Chromium 打开即梦创作对话和「DoermeVideo NAS · 即梦素材」侧栏，选择目标剧本和剧集。首次使用先点「打开片场」登录，登录后可以关闭片场窗口。若弹窗被遮挡，可在同一浏览器的新标签页打开 [NAS 片场](http://192.168.5.106:4317/) 登录。
2. 点击「回传视频到片场」。插件会检查个人账号下的「系统设置 → AI生成水印设置」。如开关未开，请自行阅读提示，决定是否开启「导出内容去除AI生成水印」并保存。插件会重开设置核验，无法确认就暂停。即梦品牌水印仍保留。
3. 等待当前对话滚动扫描完成。完整正文唯一匹配的已完成视频会自动勾选，可用「定位预览」在原对话查看视频。没有唯一结果时，手选本集的目标片段或跳过。修改目标后核对集号和片段标题。
4. 点击「确认回传」。保持当前对话和侧栏打开，避免操作下载或切换账号。同一片段的多个成片按顺序追加，原有选定版本及制作状态保留。完成后在片场刷新并核对「视频版本」。失败项可重试，连接中断或登录过期后重新扫描即可。重复来源或同片段内容相同的文件不会新增版本。

**还有片段在生成时**，可以先回传已出片的视频。若插件仍在连续生成，请先确认最后一段已提交到即梦，再点连续生成区的「停止」。这会结束本轮监控、自动重试和后续提交，已提交给即梦的任务继续生成。扫描会跳过未完成的记录。稍后点「返回片段」再点「回传视频到片场」，已上传的视频会自动跳过。

### 构建、部署与回退

- 在 `drama` 中运行 `npm run extension:nas` 可以单独生成 NAS 扩展。完整的 `npm run bundle:nas` 会同时生成应用、扩展和适用于当前项目的 `compose-returns-160.yaml`。产物在 `.data/nas-release`。Windows 版源码目录仍指向本机，NAS 扩展由构建脚本设置局域网地址。
- 先将 `app-returns-160.zip` 解压到 `docker/studio4317/studio/app-returns-160`，将 `DoermeVideo-NAS-jimeng-1.6.0.zip` 解压到 `docker/jimeng-chromium/config` 下的独立版本目录。分别确认根目录含 `server.js`、`jimengReturns.js` 和 `manifest.json`。
- 等待生成、上传、字幕和成片任务完成，备份扩展目录。按上文流程停片场并校验应用、数据库及媒体卷备份。保留当前镜像、凭据、端口、网络和数据卷，在原 Compose 项目中仅将应用挂载源从 `./studio/app-subtitles` 切换为 `./studio/app-returns-160`。启动时自动创建回传记录表，无需导入数据。
- 备份旧的 `config/extension` 并将新版目录改名为 `extension`。使用绿联文件管理时请上传整个 ZIP 并在 NAS 解压。单独上传 JS 可能导致 Chromium 容器无法读取脚本。在远程 Chromium 的 `chrome://extensions` 重新加载 NAS 版扩展，刷新即梦对话和片场页，按提示登录。先核对一条成片和重复扫描，再批量回传。回退时恢复原扩展目录及原有 Compose 挂载，保留新增表和视频，无需覆盖数据库。

## 电脑端数据和插件

- **回传电脑上的修改。** 先比较剧本、集号、片段和素材版本。少量变动在 NAS 网页补录或上传。批量迁移需要同时导出数据库记录和关联文件，先在测试库检查编号冲突和素材引用，再合并到 NAS。当前版本没有自动增量合并功能。替换 `initial/data.json`、直接复制 Windows 的 `drama/.data/postgres` 或只拷贝媒体都不能完成增量更新。
- **成片处理。** 在 NAS 的「视频预览」里使用「智能字幕」和「导出成片」，可关闭电脑等待完成。「成片」页的多版本工作流和在线校对仍在 Windows 版。
- **升级扩展。** 将 NAS 版扩展更新到电脑固定目录 `D:\NAS4317\extension`，确认这一层能看到 `manifest.json`。在 `chrome://extensions` 重新加载带 **NAS** 的即梦素材扩展，保持本机旧版停用。仓库里的 `drama/jimeng-extension` 默认连接本机，发布前要保留 NAS 地址和登录会话适配。
- **打开片场。** 在即梦侧栏顶部点击「打开片场」。首次使用或会话过期时，在弹窗内登录。登录成功后侧栏自动读取片段，关闭弹窗后自动刷新。再次点击会唤回已打开的弹窗。编辑后请先保存，再关闭弹窗，无需单独打开或保留片场标签页。若 NAS 的 IP 改变，需同步调整 Compose 中的地址和端口绑定，以及扩展清单与脚本中的服务地址。

## 验收与回退

- [ ] 两个容器都在运行，打开局域网片场能登录。核对升级前记录的剧本数、剧集数以及最近修改的片段。
- [ ] 打开一张旧图，预览一个已有视频（如有），确认素材关联与版本正确。
- [ ] 刷新 NAS 插件侧栏，选同一剧集，核对片段标题、时长和提示词预览。验收无需点击「插入当前即梦」，该操作在满足零积分条件时可能自动生成。

**应用更新失败**时，先看 `studio` 和 `db` 日志。数据库结构仍兼容时，停止应用，换回旧版程序及原配置，再启动。若看到旧示例或素材丢失，先核对原来的两个数据卷，保留现有卷。

**需要恢复数据**时，先在隔离的项目里用 PostgreSQL 17 建立空的 `studio` 库，使用独立卷和单独端口。只启动测试数据库，通过 `docker exec -i 测试数据库容器名 pg_restore -U studio -d studio --exit-on-error < studio.dump` 导入备份（在备份目录执行，替换容器名），把备份的 `media` 目录还原到应用卷的 `/data/media`。核对库中已有 `nas_install` 记录，再启动匹配版本的应用并按上表验收。确认数据完整后再切换生产服务。

参考资料：[绿联 Docker 项目管理](https://support.ugnas.com/knowledgecenter/detail/article/zh-CN/411) · [Docker 数据卷](https://docs.docker.com/engine/storage/volumes/) · [PostgreSQL 17 数据导出](https://www.postgresql.org/docs/17/app-pgdump.html) · [数据库恢复](https://www.postgresql.org/docs/17/app-pgrestore.html)
