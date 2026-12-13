# OmniMedia Matrix Studio / 前端

默认语言为简体中文。请使用根目录 Docker Compose 启动整套服务；下列步骤仅用于单独开发前端。

## 本地运行

需要 Node.js 24、npm 及一个运行中的 FastAPI 服务。

```sh
cd frontend
cp .env.example .env.local
# 将 .env.local 中的 APP_API_TOKEN 设置为与后端相同的随机值
# API_BASE_URL 使用后端根地址，不带 /api/v1
npm ci
npm run dev
```

访问 `http://127.0.0.1:3000/`。如需更换开发端口：`npm run dev -- -p 3001`。不要将该实例放在公网或暴露给其他用户。

- `/`：读取工作区汇总、各平台分布、近期草稿与排期；不显示假数据。
- `/accounts`：管理七个平台的档案，支持新增、编辑、搜索、筛选、归档。归档只针对本地记录，不会删除外部账号。点击授权状态，可给 X、YouTube、Reddit 发起 OAuth 或提交访问令牌，由后端核验身份。国内四个平台仅提供官方创作中心人工交接，不会模拟登录。
- `/radar`：按定位、来源、分数筛选。可手动录入选题，粘贴 JSON 数组，或配置 RSS / JSON / YouTube 来源。每批最多 100 个选题、50 个账号、200 个组合。后台自动生成取决于服务端配置。
- `/studio`：本地模板或 AI 分段改写、手动编辑、4:5 图卡或 9:16 / 16:9 视频、预览、逐版本审核。生成视频默认提交耐久队列，需启动后台调度器和任务进程。当前标签页只暂存任务 ID，返回相同稿件可恢复查询。取消后台选项则同步制作。图片和视频仅通过同源受限代理读取，文件最大 64 MiB。
- `/schedule`：月历、立即/定时入队、取消、核对执行记录、人工交接后补录作品链接。官方自动发布要求平台支持、服务端明确启用、账号已授权、稿件已审核且符合平台格式，并在排期时明确勾选确认。全局处理到期任务可能触发已授权的真实发布，非纯刷新按钮。
- `/analytics`：按账号及时间筛选，查看按发布日期归组的增长、互动率排行与指标覆盖；到期后补录 24h / 72h 指标，或批量粘贴 JSON 数组。按单账号、全矩阵或勾选的作品做本地总结或 AI 复盘。只有单账号报告可确认替换关键词。
- `/settings`：切换文案、视觉、复盘三种场景；填写 Base URL、模型 ID、密钥后可分别测试和保存。未保存的内容只存在当前页面。测试会向所选服务商发出一次请求，可能计费。更换地址后必须重新提供密钥。
- `app/api/v1/[...path]/route.ts`：浏览器只访问同源受限路径，由服务端附加令牌，不转发客户端 Cookie 或任意请求头。代理拒绝非本机 Host、跨来源写入、非 JSON 写入及大于 64 KiB 的请求体。不能用这层代理代替生产用户登录和权限校验。
- `components/ui`：按 shadcn/ui 的源码组件模式维护，Dialog 使用 Radix 控制焦点与键盘，Button 基于 CVA 与 Slot，Input/Textarea 复用同一组表单样式；配色与间距在 Tailwind 配置和全局 CSS 中维护。

## 检查

```sh
npm run typecheck
npm test
npm run build
npm run test:e2e
```

浏览器测试默认为本地模拟 API，使用端口 13462、13463，不会请求任何模型提供商。测试结果截图保存在 `test-results/`。Linux x64 使用内置测试 Chromium；macOS 或其他系统可以通过 `CHROMIUM_PATH` 指定本机 Chrome，例如：

```sh
CHROMIUM_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm run test:e2e
```

如已单独启用 **一次性测试数据库**、后端和前端，且文案场景未配置，可改用真实后端测试：

```sh
OMNI_E2E_DISPOSABLE=1 OMNI_E2E_URL=http://127.0.0.1:3000 npm run test:e2e
```

该模式会写入再归档测试账号，并创建、更新、删除文案模型配置。只使用测试密钥，不调用真实模型。不要在生产数据上运行。生产镜像使用 Next standalone 产物，由镜像内的 `node server.js` 启动。


## 完整创作流程验收

仅限一次性本地整套服务，关闭自动生成和官方发布，不填任何模型密钥。测试在独立数据库中写入虚构数据，运行后请丢弃该数据库。

```sh
OMNI_E2E_DISPOSABLE=1 OMNI_E2E_URL=http://127.0.0.1:3000 node tests/workflow.mjs
```

该脚本通过真实浏览器验证授权面板、录入与分配、模板生成、修改、PNG 预览、准确版本审核、创建和取消人工任务、本地复盘以及手机尺寸布局。不向任何社交平台发帖，不调用付费模型。
