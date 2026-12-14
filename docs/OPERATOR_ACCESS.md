# 私人工作台：从手机和电脑安全访问

默认的 `docker-compose.yml` 仍是本地单用户模式，仅在运行它的机器上使用。下面的独立模式面向 **一位** 运营者，手机、电脑可分别登录同一工作区。它不提供公开注册、团队权限或租户隔离，也不会自动开通域名、服务器、证书或发布权限。

## 1. 先准备私有入口

- 一台常驻 Linux 主机，Docker Compose 2.24.4+，已有可用 HTTPS 证书和可信的反向代理。建议只经 VPN 或受限入口访问。
- 示例域名 `matrix.example.com` 必须换成自己的。使用小写完整域名，无路径、末尾斜杠和默认端口；确需非默认端口时写入源地址并在代理及平台后台使用相同端口。不要填 IP、内网短名字、localhost 或带用户名密码的 URL。
- **只允许反代连接本机前端端口**。不对外开放 3000、8000、数据库、Redis 或 worker，不把网关密钥放入手机或任何 `NEXT_PUBLIC_*` 变量。不要同时用只有前端的站点直连后端。
- 升级前备份原 `.env`、数据库及媒体卷，沿用原项目、密钥和数据卷。首次安装才运行 `python3 scripts/init_env.py`。

在仓库根目录运行：

```bash
python3 scripts/init_operator.py --origin https://matrix.example.com
```

它不会覆盖旧文件，也不会把密钥打到日志。将 `.env.operator-password.local` 内的随机访问密钥移入密码管理器，再移除这份明文文件。保留权限为 0600 的 `.env.operator.local`；它保存域名、密钥摘要和独立的会话签名密钥。二者均不应上传、截图或写进部署日志。使用脚本生成的高熵密钥，不要手工替换为短密码。

## 2. 启用单人登录

下面命令要始终带上两个配置文件。确认 shell 中没有同名的旧 `OPERATOR_*` 环境变量覆盖配置。

```bash
docker compose --env-file .env --env-file .env.operator.local \
  -f docker-compose.yml -f compose.operator.yml config --quiet
docker compose --env-file .env --env-file .env.operator.local \
  -f docker-compose.yml -f compose.operator.yml up -d --build
docker compose --env-file .env --env-file .env.operator.local \
  -f docker-compose.yml -f compose.operator.yml ps
```

覆盖文件移除后端宿主机端口。前端仍仅绑定 `127.0.0.1`。启用后，用 localhost 打开工作台会被拒绝，必须通过配置的完整 HTTPS 入口。**先检查端口绑定，再启用代理**。若 Compose 不认识 `!reset`，请升级 Compose，而不是去掉这个保护或改成暴露后端。

## 3. HTTPS 反向代理

示例只适用于同机 Nginx，放在已有的 `http` 配置段中，替换域名、证书、端口。不要将客户端提交的转发头原样传下去。代理必须拒绝不匹配的 Host，保留真实 Host（含非默认端口），覆盖 `X-Forwarded-Proto` 和 `X-Forwarded-Host`，保留浏览器原始 Origin，不缓存私有响应。OAuth 回调带有短期授权码，代理、监控及上游日志不应记录查询串、请求正文、Cookie 或 Authorization。

```nginx
map $uri $matrix_login_key {
    default "";
    /api/operator/login $binary_remote_addr;
}
limit_req_zone $matrix_login_key zone=matrix_login:10m rate=6r/m;

server {
    listen 443 ssl;
    server_name matrix.example.com;
    ssl_certificate     /etc/nginx/tls/matrix/fullchain.pem;
    ssl_certificate_key /etc/nginx/tls/matrix/privkey.pem;
    if ($host != matrix.example.com) { return 403; }

    access_log off;
    client_max_body_size 128k;
    location / {
        limit_req zone=matrix_login burst=3 nodelay;
        limit_req_status 429;
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-Host $http_host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header Forwarded "";
        proxy_set_header Authorization "";
        proxy_cache off;
        proxy_read_timeout 330s;
        proxy_pass http://127.0.0.1:3000;
    }
}
```

不要把 HTTP 流量直接代理到工作台。只在可信网络边界使用正确的 HTTPS 入口。在另一台设备验证：首页应先跳到登录页；未登录访问 `/api/v1/accounts` 返回 401；登录后才能打开工作区并查看数据。退出入口在电脑左侧栏下方、手机左上角菜单底部。会话有 8 小时绝对有效期，超过后再次请求需要重新登录。退出使本次会话立即失效；共用设备上还应关闭打开的页面。初次验证请用空工作区，不用真实账号或 API 密钥。

## 4. 会话与 OAuth

- 每次登录发放经 HMAC 签名的 Secure、HttpOnly、SameSite=Lax 主机专用 Cookie；只有精确同源的请求才能写入。单进程每分钟最多受理 12 次登录尝试，建议保留反向代理限速。登录态通过前端临时目录里的匿名标记核验，最多保留最近 16 个会话，退出即删除标记。容器重建后需重新登录。设计为单前端实例，不要在多副本、无状态函数或共享不可信的临时目录上使用。
- 开启该模式时，平台应用应登记 `https://matrix.example.com/api/v1/oauth/callback/x`、`.../youtube`、`.../reddit` 中对应的完整地址。保留已配置的应用凭据；本机模式的两个 `OAUTH_*_ORIGIN` 地址不用于私人入口。只有原浏览器可携带登录态和短期流程凭证返回授权；每个浏览器一次只做一个授权，10 分钟内完成，失效时重新开始。拒绝授权不会发布内容。
- 密钥遗失或怀疑泄露：先暂停外部访问，将旧私有配置安全移出项目，重新生成访问和签名密钥，用两个 Compose 文件重新创建前端和后端，验证旧会话失效再开放访问。**不要更换原始 `LLM_ENCRYPTION_KEY` 或删除数据库卷。**
- 恢复纯本机模式前，先停用所有外部反代入口，再按本地手册启动。不要将仅本机模式的 Next.js 代理到互联网。

## 5. 本地回归

在 `frontend/` 中安装依赖后运行 `npm test && npm run build && node tests/operator-browser.mjs`。浏览器用例需要 OpenSSL 和 Chromium，在临时回环地址启动生产 Next.js、一次性 TLS 测试代理及模拟 API，检查本地兼容、登录、CSRF、OAuth 拒绝回调与重放、退出及旧会话失效。它不表示已部署，也不表示完成了真实 iPhone、平台授权或公网验收。

参考：[Next.js Proxy](https://nextjs.org/docs/app/api-reference/file-conventions/proxy) · [Next.js 身份验证](https://nextjs.org/docs/app/guides/authentication) · [Compose 合并行为](https://docs.docker.com/reference/compose-file/merge/) · [Nginx 反向代理](https://nginx.org/en/docs/http/ngx_http_proxy_module.html) · [Nginx 限速](https://nginx.org/en/docs/http/ngx_http_limit_req_module.html)。
