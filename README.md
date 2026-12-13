# OmniMedia Matrix Studio

全链路自媒体矩阵工作台 · **Phase 1**

目前可用：工作台概览、分场景 LLM 配置及连接测试、七个平台的多账号定位管理。前端使用真实 API，配置和账号写入 PostgreSQL。发布、抓取、多媒体生成与复盘是后续阶段，不会在此版本偷偷运行或触发对外操作。

## 本地启动

安装提供 `docker compose` 的 Docker 环境和 Python 3，然后在项目根目录执行：

```bash
python3 scripts/init_env.py
docker compose up --build -d
docker compose ps
```

- 工作台：[http://localhost:3000](http://localhost:3000)
- 后端健康：[http://127.0.0.1:8000/healthz](http://127.0.0.1:8000/healthz)
- API 文档：[http://127.0.0.1:8000/docs](http://127.0.0.1:8000/docs)
- 自检：`python3 scripts/smoke_api.py`（创建并归档一个专用测试账号，不访问任何平台）
- 数据库约束自检：`docker compose run --rm migrate -X -v ON_ERROR_STOP=1 -f /migrations/smoke.sql`（事务最后回滚）
- 停止：`docker compose down`（保留卷和数据）。不要使用带 `-v` 的命令，除非确认要删除本地数据库和队列。

迁移容器等待数据库可用后运行 `db/migrate.sql`；采用事务级 advisory lock，避免并行启动重复迁移。配置页中的 Base URL 填 OpenAI 兼容 API 根路径，例如 `https://api.openai.com/v1`，不填 `/chat/completions`。自定义供应商先在 `.env` 的 `LLM_ALLOWED_HOSTS` 中加入对应域名，再运行 `docker compose up -d backend worker`。测试按钮会发起一次很短的真实模型请求，供应商可能计费；不会自行调用。

## 边界与安全

这是单人、本机开发骨架，网页入口和直连 API 默认只监听本机，数据库与 Redis 不公开端口。`APP_API_TOKEN` 用于服务间认证，不是终端用户登录；不要把此 Compose 原样发布到公网。账号页创建的是账号档案，不是平台授权，默认显示「未连接」。配置中的密钥服务端加密入库，不会被读取接口返回，`.env` 仅本机保留并应安全备份，尤其是 `LLM_ENCRYPTION_KEY`。遗失密钥后需要重新填写已存 API Key。

详细目录、数据库表与关键工作流见 [架构设计](docs/ARCHITECTURE.md)。

## 已验证

- Next.js 生产构建与 3 项前端代理测试。
- Chromium 验证概览、账号管理与模型配置；前端浏览器套件覆盖 320–1440 px。
- FastAPI 的 11 项测试及真实 PostgreSQL 16 约束测试。
- 用 Next 独立生产构建、运行中的 FastAPI 与真实 PostgreSQL 验证入库、更新和读取；模型连接使用模拟供应商，没有真实服务凭据或费用。
- Celery 已验证自检任务可执行。本次环境没有 Docker daemon，未实跑整套 Compose 容器，也未验证真实平台接口。
