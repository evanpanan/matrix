# OmniMedia Matrix Studio

全链路自媒体矩阵工作台。由账号定位、选题雷达、创作和人工审核、定时发布、24h/72h 指标、复盘与关键词采纳组成。

## 本机运行

```bash
python3 scripts/init_env.py  # 首次使用；升级时保留 .env 和既有数据卷
docker compose up --build -d
```

工作台：<http://localhost:3000>。API：<http://127.0.0.1:8000/docs>。

从 [运行手册](docs/OPERATIONS.md) 按一条选题跑完整流程。默认可以选题、编辑、审核、渲染、走人工发布交接并登记指标，不要求模型密钥或平台授权。使用平台 OAuth、官方发布、自动数据和 AI 之前，请按手册配置。七个平台都支持人工交接。抖音在具备平台权限后可用官方接口投稿，审核中的内容不计为发布。查看 [功能与平台能力](docs/FEATURES.md)。

- [初始架构设计](docs/ARCHITECTURE.md) 描述 Phase 1 基础；后续能力以上述运行手册和当前代码为准。
- [项目文件目录](PROJECT_TREE.txt)、[数据库迁移](db/migrations/)。
- `python3 scripts/smoke_api.py` 检查本机 API，不调用平台或模型。
- `docker compose run --rm migrate -X -v ON_ERROR_STOP=1 -f /migrations/smoke.sql` 检查数据库边界，测试事务回滚。

默认仅在本机使用。需要从手机或远程访问自己的工作台时，使用[单用户 HTTPS 入口](docs/OPERATOR_ACCESS.md)，不要直接开放开发端口。停止用 `docker compose down`；不要用 `-v`，除非你明确要删除数据库、队列与媒体。
