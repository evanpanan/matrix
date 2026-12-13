# 本次验收

- PostgreSQL 16：用真 psql 跑旧库到新库的迁移，再重复跑一遍；旧账号信息保留。验证租户外键、审核的版本绑定和关键词约束。
- 完整 API：录入选题 → 队列去重 → 生成本地框架 → 修改 → Beat/兼容 Redis 协议的 Valkey/Celery 领取后台任务 → FFmpeg 输出 MP4 → 支持 Range 的素材预览 → 审批 → 改稿取消旧排期 → 人工发布登记 → 到窗指标 → 复盘与关键词确认。
- 后端套件含官方平台模拟响应、令牌安全、OAuth state 一次性、超时去重、报告归因边界、PNG/横竖屏 MP4，以及 Playwright 渲染测试。
- 浏览器套件使用实际 Next.js 构建、FastAPI 和 PostgreSQL，不用造假的 API 响应替代站内路径。
- 第三方 OAuth 登录、真实社交发布、实际数据配额、语音和 Whisper 模型没有用真实账号实测；测试中不产生平台发布或模型费用。Compose 配置已检查，但此环境没有 Docker daemon，使用原生进程验证，未实跑容器镜像。
