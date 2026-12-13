# FastAPI 服务

推荐从仓库根目录用 Compose 启动。以下是希望单独开发后端时的步骤，使用 Python 3.12 和 PostgreSQL 16。不要将示例密钥交给真实业务使用。

## 运行

在本目录下：

```bash
python3.12 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
cp .env.example .env
```

按照模板填写 `.env`。针对独立实例，先为 PostgreSQL 建立空数据库，再设定当前终端的 `DATABASE_URL`、`APP_USER_ID` 环境变量，值与本地 `.env` 一致。不要将含密钥的文件提交或拷入镜像。运行迁移及服务：

```bash
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -v bootstrap_user_id="$APP_USER_ID" -f ../db/migrate.sql
uvicorn app.main:app --host 127.0.0.1 --port 8000 --no-proxy-headers
# 另一个已激活虚拟环境的终端，可选；请确保 REDIS_URL 对应可用的本地 Redis
celery -A app.worker:celery_app worker --loglevel=INFO --concurrency=2
```

`/healthz` 只检测数据库与表是否可读，不检查第三方供应商或 Redis。浏览器打开 `http://127.0.0.1:8000/docs` 可以查看数据模型与调用约定，业务 API 需提供 `Authorization: Bearer <APP_API_TOKEN>`。前端代理在服务端附加此凭证。Phase 1 的鉴权身份是后端固定的工作台用户；既不信任来自浏览器的用户 ID，也没有公开注册或多租户登录。

## 模型测试和密钥

- `GET /api/v1/llm-configs` 只返回已配置的场景。单场景 `PUT` 保存或替换，`DELETE` 删除整个场景配置及其密文。
- `POST /api/v1/llm-configs/{scenario}/test` 使用输入框的完整配置，向供应商的 `/chat/completions` 发送固定的短文本测试，可能产生调用费用。不会覆盖数据库，不回传供应商响应正文。测试通过只表示通用文本对话链路可用，不能证明生图或多模态功能可用。
- 同一用户、场景、规范化地址才可省略 API Key。更换服务地址必须再次提供密钥。Fernet 密钥需独立保管；密文包含用户、场景与服务地址，复制到其他行会在解密校验时被拒绝。
- 服务地址只允许 `LLM_ALLOWED_HOSTS` 中的精确 HTTPS 主机名，默认端口 443。不要包含查询参数、用户信息或 `/chat/completions` 后缀。修改允许列表后重启后端。生产环境须另外使用受控出口、私网隔离、身份验证、速率与费用限制。
- 统一调用入口为 `app.llm.OpenAICompatibleClient.complete(provider, messages, token_limit=...)`。Provider 使用 `SecretStr` 包装密钥；messages 接受 OpenAI 兼容文本或多模态结构。只在服务端调用。当前没有开放任意推理接口。

## 测试

```bash
python -m unittest discover -v
# 完整运行需要指定已经迁移好的独立测试库，禁止使用生产库：
TEST_DATABASE_URL=postgresql://localhost/omnimedia_test python -m unittest discover -v
```

未设置 `TEST_DATABASE_URL` 时只执行离线单元测试。数据库集成测试创建两名随机用户，最后只清理本轮构造的记录。所有模型访问均由 MockTransport 截获，不使用真实的外部 API。Celery 仅有 `omnimedia.ping` 自检任务，不开展账号授权、采集或真实发布。
