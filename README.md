# OmniMedia Matrix Studio · Phase 1

本地单管理员版，包含三页工作台、FastAPI 接口、PostgreSQL 初始结构和 Celery 入口。浏览器通过 Next.js 的同源路由访问 FastAPI。只有 API 与 Worker 读取数据库密钥，Redis 用于 Celery broker 和结果存储。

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

[OpenAPI](http://127.0.0.1:8000/docs) 展示后端契约。直连 API 要提供 X-Studio-Token，浏览器侧统一经 /api 前缀代理，由服务端注入。该令牌只验证服务间调用。前端没有个人登录，所有能访问工作台的人都共享 OWNER_EMAIL 指定的管理员权限。保持回环地址绑定，不对外网开放。生产化前补齐身份认证、租户隔离、授权审计、密钥托管、网络出口限制、备份与迁移流程。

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

已实现账号、配置与概览。状态来自库中记录，临期阈值为 3 天。未接入实时 Cookie 探测。其余表供后续开发，未运行采集、授权、生成、发布、指标回收或复盘。TTS、生图仅保存参数。Worker 当前只注册 ping。

后续由定时器生成 topic_matches，用户勾选后按账号建稿，Worker 输出待审版本。审核服务应在事务中冻结草稿与素材快照，编辑时递增 revision 并清除审批。发布前还须复核版本、授权和归档状态。平台响应不明确时进入 unknown，先核对远端再决定是否重试。审核触发器仅校验版本与审批状态，不比对 payload 内容。复盘建议需经用户确认才能写回账号。

## 开发和验证

前端可在 frontend 下运行 npm ci、npm run build、npm run dev，使用 frontend/.env.local 设置 API_URL 和 INTERNAL_TOKEN。后端使用 Python 3.12，在 backend 目录安装 pip install -r requirements.lock，设置 DATABASE_URL、REDIS_URL、ENCRYPTION_KEY、INTERNAL_TOKEN 等环境变量，再运行 uvicorn app.main:app --reload。锁文件记录验证环境，requirements.txt 给出直接依赖范围。

以下测试需要已初始化 schema 的独立测试数据库，会写入测试数据。请先设置 TEST_DATABASE_URL。

```sh
cd backend
PYTHONPATH=. python tests/smoke.py
```

验证覆盖鉴权、账号增改归档、重复账号、配置脱敏、模拟模型响应、未审核任务拦截。另已在本地 Chrome 完成新增账号、刷新回读和保存配置的联调。已检查 Compose 语法，未实测整组容器启动或真实供应商。

## 完整目录

```text
omni/
├── backend/
│   ├── app/
│   │   ├── __init__.py
│   │   ├── config.py
│   │   ├── llm.py
│   │   ├── main.py
│   │   └── worker.py
│   ├── tests/
│   │   └── smoke.py
│   ├── .dockerignore
│   ├── Dockerfile
│   ├── requirements.lock
│   ├── requirements.txt
│   └── schema.sql
├── frontend/
│   ├── app/
│   │   ├── accounts/
│   │   │   └── page.tsx
│   │   ├── api/
│   │   │   └── [...path]/
│   │   │       └── route.ts
│   │   ├── settings/
│   │   │   └── page.tsx
│   │   ├── globals.css
│   │   ├── layout.tsx
│   │   └── page.tsx
│   ├── components/
│   │   ├── ui/
│   │   │   └── button.tsx
│   │   └── shell.tsx
│   ├── lib/
│   │   └── utils.ts
│   ├── .dockerignore
│   ├── Dockerfile
│   ├── components.json
│   ├── next-env.d.ts
│   ├── next.config.js
│   ├── package-lock.json
│   ├── package.json
│   ├── postcss.config.js
│   ├── tailwind.config.js
│   └── tsconfig.json
├── .env.example
├── .gitignore
├── README.md
├── AGENTS.md
├── bootstrap.py
└── docker-compose.yml
```
