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
- `/accounts`：管理七个平台的档案，支持新增、编辑、搜索、筛选、归档。归档只针对本地记录，不会删除外部账号。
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
