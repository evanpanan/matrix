# OmniMedia Matrix Studio · 矩阵运营工作台

单管理员版，包含七页工作台、FastAPI、PostgreSQL、Celery Worker 和 Beat 调度器。浏览器通过 Next.js 的同源路由访问 FastAPI。只有 API 与 Worker 读取数据库密钥，Redis 用于 Celery broker 和结果存储。

## 本地启动

安装 Docker Compose v2+ 与 Python 3.10+，进入含 docker-compose.yml 的目录执行

```sh
python3 bootstrap.py
docker compose up --build -d
docker compose ps
```

脚本从 .env.example 生成权限为 0600 的 .env，已有文件时拒绝覆盖。请备份 ENCRYPTION_KEY，丢失后旧密钥无法解密。后续启动直接运行 docker compose up -d。若本机 3000 或 8000 已被占用，可修改 compose 文件 ports 左侧宿主端口。

打开 [工作台](http://127.0.0.1:3000)，仅展示接口返回的数据。空库显示暂无账号，缺失指标显示为 —，连接失败可点击“重新连接”。进入[账号矩阵](http://127.0.0.1:3000/accounts)，添加账号、输入 3–5 个不重复关键词和人设，然后刷新检查。归档保留历史，当前没有恢复入口。

进入[全局配置](http://127.0.0.1:3000/settings)，填写供应商提供的 Base URL（含 /v1 等前缀）、API Key 与三种模型名。自定义供应商需先将 HTTPS 主机加入 .env 的 LLM_HOSTS，多个主机用英文逗号分隔且不留空格，例如 api.openai.com,gateway.example.org。修改后运行 docker compose up -d。仅添加可信服务。模型名是可编辑的初值，须按供应商权限调整。测试会调用一次选中模型的 chat/completions 文本请求，不检查图像理解能力。保存不自动发起计费请求。留空密钥仅在地址未变时沿用旧值。

```sh
docker compose logs --tail=100 api frontend worker
docker compose exec worker celery -A app.worker:celery inspect ping
docker compose down
```

down 默认保留卷。schema.sql 只在 PostgreSQL 数据目录首次初始化时执行。已有库升级需要编写增量迁移。勿直接对现有业务库执行初始化脚本。

## 接口与信任边界

[OpenAPI](http://127.0.0.1:8000/docs) 展示后端契约。直连 API 要提供 X-Studio-Token，浏览器侧统一经 /api 前缀代理，由服务端注入。该令牌只验证服务间调用。前端支持 STUDIO_PASSWORD 单管理员访问口令，未配置时仅限本地访问。保持回环地址绑定，不对外网开放。生产化前补齐身份认证、租户隔离、授权审计、密钥托管、网络出口限制、备份与迁移流程。

| 方法 | FastAPI 路径 | 行为 |
|---|---|---|
| GET / PUT | /settings | 读取非敏感配置、Fernet 加密保存 |
| POST | /settings/test?scene=copy | 可选 copy、vision、review，测试当前输入 |
| GET / POST | /accounts | 查活跃档案、创建未授权账号 |
| PUT / DELETE | /accounts/{id} | 修改定位、软归档，平台和 ID 固定 |
| GET | /overview?days=7 | 上海时区近 7 或 30 日汇总、最近八条发布任务 |

## 数据模型与后续流水线

| 表 | 约束与用途 |
|---|---|
| users、llm_configs | 用户级模型配置，单用户一份 |
| social_accounts、account_credentials | 七平台枚举，同一用户同平台有效 handle 忽略大小写去重，独立凭证与浏览器目录 |
| viral_topics、topic_matches | 按平台和外部 ID 去重，账号与候选多对多。指数为 100 × (赞 + 评论 + 收藏) / 播放，播放为零或未知时为空 |
| content_drafts、media_assets | 每个目标账号生成独立草稿，batch_id 关联批次。媒体表按 position 排序，文件以 URI 引用 |
| publish_tasks、publish_logs | 插入前锁定并验证已审版本。每稿每版一任务，保留内容快照、平台结果与截图地址 |
| post_metrics、account_daily | 24/72 小时累计快照按任务和窗口去重，账号每日播放、互动增量独立汇总，避免累计值重复相加 |
| ai_reviews | 按账号、时间段或批次记录证据、归因、诊断、关键词建议与采纳时间 |

## 快速找选题

登录后打开 /radar，输入关键词或定位，点击 AI 搜热点。自动使用已保存的文案模型。Kimi 调用一次 search_pro，限定近三十天和所选平台；OpenAI 使用 Responses API 的 web_search 和来源清单。搜索和公开榜单并行，回车后逐步显示结果。点击做这个选题才调用文案模型，成稿保存在当前浏览器标签页，图文和无声竖屏字幕视频在浏览器本地合成。只展示工具返回、通过平台和路径校验的链接，未查到原帖时可按关键词原创。网页收录不完整，引用不代表已核实的平台热度。模型和联网工具按服务商计费，打开页面和切换平台不自动调用模型。

其他兼容模型仅分析匹配的公开榜单和用户定位。免费榜单使用抖音热搜、Trends24，配置 XHS_MCP_URL 和 XHS_MCP_TOKEN 后支持自托管小红书笔记搜索。榜单缓存十分钟。服务不可用时保留平台搜索入口。无需账号即可查看选题，有账号时可把有来源的选题保存到创作队列。

模型服务支持 OpenAI、Kimi、DeepSeek 和自定义兼容地址。预设只需填写对应 API Key。一个工作空间同一时间使用一个服务商，切换后保存会替换原配置。已自定义 LLM_HOSTS 的旧环境请加入 api.moonshot.cn 和 api.deepseek.com。

## 运营流程

1. 配置模型，添加账号。X 使用用户名、Reddit 使用用户名、YouTube 使用频道 ID。账号卡片内输入已有 OAuth 用户令牌，服务会请求官方身份接口，匹配后加密保存。过期需要重新绑定。尚无 OAuth 授权码跳转及自动刷新。
2. 选题雷达按已授权账号关键词调用 X、YouTube、Reddit 搜索。其他平台可导入原文，或由管理员配置 HTTPS 的 TREND_FEED_URL。接口接收 platform 与 q，返回 data 数组，元素必须有 platform、title、url，可带 body、cover_url、published_at、views、likes、comments、saves。无来源不会生成记录。无播放量时不计算互动率。
3. 勾选选题及目标账号，选格式并提交。每次批量最多 20 个选题、10 个账号，可能产生模型费用。内容工厂审核前支持编辑、选区重写、重新渲染。卡片用 Playwright 渲染，视频用 Edge TTS、faster-whisper 与 FFmpeg。首次视频生成需下载模型。生图服务须兼容 /images/generations 并返回 b64_json，跨地址须另配 IMAGE_API_KEY。语音目前仅实现 Edge TTS。
4. 审核确认后方可发布，先用专用测试账号验证平台权限。X 支持文字、串文和至多 4 张图片，Reddit 支持文字社区帖，YouTube 支持视频。官方 API 有权限、配额和应用审核要求，实际发布未在真实账号验证。发布日历用浏览器本地时间，数据库使用 timestamptz。取消尚未执行的任务会退回审核。待核实任务须在平台核对，不自动重试。
5. Compose 中 Beat 每 10 秒分别派发生成和发布检查，每小时检查 24/72 小时回收窗口，允许延后两小时。只读平台可提供的字段。账号日报和缺失的单篇指标可以手动录入。AUTOMATE=1 额外启用每六小时选题采集和周一 09:00 上海时间的自动复盘，可能产生费用。复盘建议须手动确认才写回人设关键词。

### 国内平台

浏览器 Worker 在 /data/profiles 按账号 UUID 隔离会话，临时二维码位于 /data/qr，截图在 /data/logs。需自行在共享卷 /data/recipes 下按平台名放置经账号后台验证的 JSON 文件（wechat、channels、douyin、xiaohongshu，扩展名 .json）。qr 为二维码选择器，identity 必须精确显示账号 ID，editor 为可信编辑器网址，title、body、publish、result 为定位器，result 应唯一定位本次发布成功的 HTTPS 作品链接。上传需要对应 video、image、cover 和 uploaded 完成标识。仅管理员可写入这些文件。没有已验证选择器时拒绝登录，不预置猜测的发布按钮。当前通用流程不覆盖复杂 iframe、二次确认与平台人工验证，国内指标需手动录入。请遵守各平台授权规则。

### Vercel 部署

使用同一 Git 仓库的两个项目，前端根目录 frontend，后端根目录 backend。FastAPI 入口 index.py。将专用的 Marketplace PostgreSQL 仅接入后端，使用 DATABASE_URL 或 POSTGRES_URL。已有数据库须先检查冲突再执行 schema.sql。全新空库可设置 INIT_EMPTY_DATABASE=1 自动建表，首次成功后移除该变量。不要将通用数据库密码或密钥放入 NEXT_PUBLIC_ 变量。在有公开 Data API 的数据库中须先限制匿名访问。

后端必填 INTERNAL_TOKEN、ENCRYPTION_KEY、数据库连接；前端必填 API_URL（后端 HTTPS 根地址）、相同 INTERNAL_TOKEN 和高强度 ASCII STUDIO_PASSWORD，登录名 admin。前端缺少任一项时拒绝访问业务接口。不要把预览部署接到生产数据库。后端若有部署保护，须允许受信前端服务访问。

仅运行两个 Web 项目时可手动触发 POST /studio/tick，每次执行至多一个到期的已审核 X/Reddit 文字任务和一篇排队文字稿。自动运行须另接受信调度器，使用 X-Studio-Token 请求该端点。普通函数不保存浏览器目录。完整视频、扫码、自动回收与自动排期依赖独立常驻 Worker、Beat、Redis 和 API 与 Worker 共享的持久卷。默认 Docker Compose 包含这些服务，Vercel 部署不会自动提供这些资源。若 Web API 与 Worker 分离，需另行配置共享文件服务或对象存储。

## 开发和验证

前端可在 frontend 下运行 npm ci、npm run build、npm run dev，使用 frontend/.env.local 设置 API_URL 和 INTERNAL_TOKEN。后端使用 Python 3.12，在 backend 目录安装 pip install -r requirements.lock，设置 DATABASE_URL、REDIS_URL、ENCRYPTION_KEY、INTERNAL_TOKEN 等环境变量，再运行 uvicorn app.main:app --reload。锁文件记录验证环境，requirements.txt 给出直接依赖范围。

以下测试需要已初始化 schema 的独立测试数据库，会写入测试数据。请先设置 TEST_DATABASE_URL。

```sh
cd backend
PYTHONPATH=. python tests/smoke.py
```

验证覆盖鉴权、账号增改归档、重复账号、配置脱敏、模拟模型响应、未审核任务拦截。另已在本地 Chrome 完成新增账号、刷新回读和保存配置的联调。已检查 Compose 语法，未实测整组容器启动或真实供应商。

额外集成测试使用 tests/pipeline.py，安装 Playwright 和 Chromium 后在独立测试库运行。覆盖真实 PNG 渲染、版本锁、撤销重排、去重、单篇指标和采纳复盘建议。模型、令牌身份与发布响应仅在测试过程中替换，前端无测试数据回退。

## 完整目录

```text
omni/
  .env.example
  .gitignore
  AGENTS.md
  README.md
  backend/.dockerignore
  backend/.vercelignore
  backend/Dockerfile
  backend/app/__init__.py
  backend/app/browser.py
  backend/app/discovery.py
  backend/app/config.py
  backend/app/llm.py
  backend/app/main.py
  backend/app/pipeline.py
  backend/app/providers.py
  backend/app/render.py
  backend/app/worker.py
  backend/index.py
  backend/requirements-media.txt
  backend/requirements.lock
  backend/requirements.txt
  backend/schema.sql
  backend/tests/test_discovery.py
  backend/tests/pipeline.py
  backend/tests/smoke.py
  backend/vercel.json
  bootstrap.py
  docker-compose.yml
  frontend/.dockerignore
  frontend/Dockerfile
  frontend/app/[module]/page.tsx
  frontend/app/accounts/page.tsx
  frontend/app/api/[...path]/route.ts
  frontend/app/globals.css
  frontend/app/layout.tsx
  frontend/app/page.tsx
  frontend/app/settings/page.tsx
  frontend/components.json
  frontend/components/auth-panel.tsx
  frontend/components/discover.tsx
  frontend/components/shell.tsx
  frontend/components/ui/button.tsx
  frontend/lib/utils.ts
  frontend/middleware.ts
  frontend/next-env.d.ts
  frontend/next.config.js
  frontend/package-lock.json
  frontend/package.json
  frontend/postcss.config.js
  frontend/tailwind.config.js
  frontend/tsconfig.json
```

「图文」筛选现有原帖。「专搜图文」单独检索近一年的图文，不请求 YouTube 视频，按模型服务商计费。非图文原作可通过「做成图文」改写。已生成的文字或视频稿可以在浏览器中免费排版为图片，保留原文。改写作品不计入图文原帖数量。
