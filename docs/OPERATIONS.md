# OmniMedia｜端到端工作流运行手册

## 1. 本机启动或升级

Windows / macOS / Linux 上使用支持 Compose 的 Docker 环境。`python3 scripts/init_env.py` 仅用于首次生成 .env；已有 Phase 1 数据时保留旧 .env、`LLM_ENCRYPTION_KEY`，使用原 Compose 项目与数据卷，并先备份数据库。升级不需要删除卷。

```bash
python3 scripts/init_env.py   # 仅首次
docker compose up --build -d
docker compose ps
```

打开 http://localhost:3000。数据库、缓存和媒体文件留在各自本机数据卷。后端默认 http://127.0.0.1:8000/healthz；不要直接公开绑定本机工作台。需要手机或远程访问请用[单用户 HTTPS 入口](OPERATOR_ACCESS.md)，默认配置仍是仅本机。迁移自动施加事务锁，可安全重复运行，旧版本启动数据也会保留。`db/migrate.sql` 为真实迁移入口。

## 2. 建议先跑的完整闭环

1. **账号矩阵**：建一个真实或测试账号档案，填 3–5 个关键词、受众、人设与可选对标账号。只测试时不用连接平台。
2. **选题雷达**：手工录入一条 URL 与标题，或导入结构化 JSON／配置公开 RSS。未知播放和互动留空。也可配置获授权的 [DailyHotApi](https://github.com/imsyy/DailyHotApi) 兼容 HTTPS JSON 源（先把域名加入允许名单）；来源的 `hot` 热度不当作真实播放或点赞。选中主题、目标账号和媒体类型后加入创作队列；同一组合不会重复建立活跃稿件。
3. **创作工厂**：用「生成框架」离线起草，或填好文案模型后选择 AI 原创生成。可改稿和局部重写。「生成框架」不是模型文案。图文可输出 PNG，短片可选 9:16／16:9 输出 MP4 与字幕；默认不调用收费模型或语音。生成素材后会产生新版本，先看预览再审核。
4. **发布排期**：选择审核过的版本，先用「人工交接」走一遍。到点后打开对应官方发布页，在平台自行确认发布，再回工作台登记作品 URL 和实际发布时间（留空按登记时间）。到期任务可下载带审核版本内容和校验后的媒体交接包。工作台不会把「待交接」计为已发。只有正式授权、开关打开、内容符合平台能力且用户确认该条任务时，才执行官方 API 动作。改稿会取消旧排期；异常结果未知时先查远端，不能盲目重试。
5. **数据与复盘**：达到 24/72 小时时读取支持的平台指标，或填入后台观察值。未知值留空而不是 0。复盘可先用本地统计，再按需调用复盘模型；采纳关键词时必须人工确认，只会写到选中的账号档案。

## 3. 可选能力与开关

| 配置 | 默认 | 打开前的条件 |
| --- | --- | --- |
| `RADAR_ALLOWED_HOSTS` | 随项目配置的公开主机白名单 | 允许 HTTPS 精确主机名，且解析到公开地址。不要加入不受信的源 |
| `YOUTUBE_RADAR_API_KEY` | 空 | 在 Google Cloud 项目启用 YouTube Data API，按需授权和限制 Key；只为启用的 YouTube 雷达源请求 |
| `AUTO_GENERATE` | false | 先设置文案模型与密钥；仅对已由用户挑选进入队列的草稿触发，需要预算 |
| `STUDIO_CARD_RENDERER` | pillow | 可选 `html` 使用已安装 Chromium 渲染 HTML 模板 |
| `ENABLE_EDGE_TTS` | false | 允许短视频脚本发送给语音服务后再启用；不开即无配音，不假装有人声 |
| `IMAGE_GENERATION_MODEL` | 空 | 服务商需支持图像生成接口，配合视觉场景的端点与密钥；只有用户选择 AI 配图才请求 |
| `WHISPER_MODEL_PATH` | 空 | 可选，设置 `INSTALL_WHISPER=true` 后重建镜像、通过 Compose override 给 backend 与 worker 挂载同一个只读本地模型目录，并设置容器内的模型路径；不开时使用脚本分段字幕，不宣称语音级对齐 |
| `OFFICIAL_PUBLISH_ENABLED` | false | 先检查应用权限、目标账号和测试发布流程；每条任务仍需明确确认 |
| `ANALYTICS_API_ENABLED` | false | 允许定量调用已授权的平台数据接口；只采集允许的时间窗，不拿当前累计值冒充历史快照 |
| `ANALYTICS_WEEKLY_ENABLED` | false | 开启定期生成描述性周报，不会自动改定位 |
| `ANALYTICS_WEEKLY_AI` | false | 额外允许周报调用复盘模型；没有配置则使用清楚标识的本地统计 |

更新配置后可运行 `docker compose up -d backend worker beat`。手动点击模型测试或 AI 生成会实际发出请求，费用按服务商结算。账号密码、验证码和开发者密钥不要贴到聊天或提交到 Git。

### 浏览器 OAuth

X、YouTube、Reddit 可分别配置 `OAUTH_X_*`、`OAUTH_YOUTUBE_*`、`OAUTH_REDDIT_*` 的 `CLIENT_ID`／`CLIENT_SECRET`。使用各平台开发者控制台创建应用，按平台要求开通相应权限，注册确切回调：

```text
http://127.0.0.1:8000/api/v1/oauth/callback/x
http://127.0.0.1:8000/api/v1/oauth/callback/youtube
http://127.0.0.1:8000/api/v1/oauth/callback/reddit
```

如果本地端口或地址不同，在平台登记同一个地址并相应提供 `OAUTH_CALLBACK_ORIGIN`（本机 API）、`OAUTH_FRONTEND_ORIGIN`（本机 UI）。X 若注册的是公共客户端，可以不提供 Secret。授权在用户浏览器里的平台页面完成；本地会检查返回身份是否与档案一致。Reddit 需填写目标社区。也支持手工填写已授权的访问令牌。在授权页面可为 X、YouTube 或 Reddit 选择[允许任务按需续期](OAUTH_REFRESH.md)；未选择、续期权限到期或续期结果不确定时，需要重新授权。撤销本地连接不会代替平台侧权限管理。

### 平台能力与边界

| 平台 | 入口与发布 | 指标 |
| --- | --- | --- |
| X | 配置 OAuth 或用户令牌后支持官方文本发布；其他格式人工交接 | 已授权的官方指标 + 手填 |
| YouTube | OAuth 或用户令牌；审核过的 MP4 走官方上传，平台公开可见性以账号权限/应用审核为准 | 官方影片统计 + 手填 |
| Reddit | OAuth 或用户令牌；允许投稿的目标社区走官方文字提交 | 官方可用计数 + 手填 |
| 抖音 | 人工交接，或具备权限时[官方投稿](DOUYIN.md)审核通过的图文和视频；平台审核中不视为已发布 | 手填 24h/72h |
| 微信公众号 | 官方编辑器手动发布；审核稿提供富文本复制和 HTML 导出 | 手填 24h/72h |
| 视频号、小红书 | 官方创作中心人工交接；可取审核稿与媒体，不接管扫码、Cookie 或最终发布 | 手填 24h/72h |

**国内账号独立登录窗口（可选）**：在本机桌面（不是无界面的 Docker 容器）创建 Python 虚拟环境、安装 Playwright 与 Chromium：`python3 -m venv .omni-browser-venv`、`.omni-browser-venv/bin/pip install playwright==1.66.0`、`.omni-browser-venv/bin/python -m playwright install chromium`。执行 `.omni-browser-venv/bin/python scripts/open_creator_profile.py douyin <账号档案UUID>`（在浏览器打开本机工作台的 `/api/v1/accounts` 可查看记录的 `id`），按平台实际展示的界面本人扫码。不同 UUID 和平台使用独立本机目录，脚本不导出 Cookie、不诊断验证码，也不自动发布或把浏览器状态写作官方 API 授权。不要共享或上传这些本机状态目录。

没有配置账号时，工作台没有实测这些平台的生产授权、发布和指标接口。第三方权限、配额、内容限制或需验证时，在官方页面操作。不会绕过登录、风控、设备验证或反自动化。未提供覆盖「全网」的通用采集，也不会伪造诱导性的爆款指数。私有单用户模式不是公开注册或团队协作。部署私有入口时应限制访问、保留密钥隔离与数据备份。

## 4. 关键设计

- **PostgreSQL 是事实源。** Redis／Celery Beat 负责唤醒；定时源、草稿状态、渲染任务、排期认领和统计都可查。草稿、素材、审核和发布以版本关联，旧批准无法附到新稿。
- **未知发布不重发。** 将结果记录为待核对后人工对照外部作品；只有能够确定未发、经人工修改发起的下一条意图才会进行新操作。
- **真实缺失可见。** 无分母不计算互动率，无历史观测不回填「0」。模型输出需符合字段结构，不直接当作因果分析或自动更新。
- **远端内容不授予权限。** 供模型分析的标题、标签、正文属于来源数据，不会改变推送权限；渲染只接受本机受控模板与已检查的图片输入。
- **令牌不回显。** 服务端验证目标身份并使用绑定上下文的加密凭据；OAuth state 一次性、限时。开发环境默认关后端访问日志，避免回调 code 被记录。

接口参考：[X OAuth 2.0 PKCE](https://docs.x.com/fundamentals/authentication/oauth-2-0/authorization-code)、[Google OAuth](https://developers.google.com/identity/protocols/oauth2/web-server)、[Reddit OAuth](https://github.com/reddit-archive/reddit/wiki/OAuth2)、[YouTube 搜索](https://developers.google.com/youtube/v3/docs/search/list)、[YouTube 视频统计](https://developers.google.com/youtube/v3/docs/videos/list)。

## 5. 验收与故障定位

- 查看后台状态：`docker compose logs -f backend worker beat`。如果队列操作长时间停留在「等待」，先检查 Worker、Beat 和 Redis，不要对结局未知的外部发布反复点重试。
- 查看后端测试：在 `backend/` 安装 `requirements.txt` 后执行 `python -m unittest discover -s tests -v`。数据库测试需要把 `TEST_DATABASE_URL` 指向已迁移、**专用且可丢弃**的数据库。
- Web 验收：在 `frontend/` 执行 `npm ci && npm run test && npm run build`。在隔离空实例上可执行 `OMNI_E2E_URL=http://127.0.0.1:3000 OMNI_E2E_DISPOSABLE=1 node tests/workflow.mjs`。不要在配置了真实模型或自动发布的实例上运行测试。
- 批量回填：在后端 OpenAPI 查看 `POST /api/v1/analytics/metrics/import`，一次提交 1–100 个本工作台内的已发布作品时间窗，任一条无效则整批不写。
- 迁移失败时不要删除数据库卷；先看 `docker compose logs migrate`，核对 `.env` 所用数据库和旧库版本。不要只备份数据库而丢失密钥或媒体卷。
