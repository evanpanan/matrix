# X、YouTube、Reddit：按需续期

## 操作

1. 在平台开发者后台登记工作台的确切回调地址。用本机时默认是 http://127.0.0.1:8000/api/v1/oauth/callback/x ，其他平台把最后一段改成 youtube 或 reddit。使用受保护的 HTTPS 工作台时，回调和返回页面一律使用服务端配置的 OPERATOR_ORIGIN，例如 https://matrix.example.com/api/v1/oauth/callback/youtube 。须为小写 HTTPS 域名，可接非默认端口，不附路径、尾部斜线、凭据、查询串或 IP 地址；浏览器不能指定任意回调。
2. 后端和 Worker 需共享同一套 OAuth 应用配置、数据库与加密密钥。平台应用 ID 或密钥不要放进客户端。X 公共客户端可只填 ID；X 机密客户端和 YouTube、Reddit 按平台要求配置 Secret。
3. 账号档案须对应真实的用户名或平台账号 ID；Reddit 另需目标社区。在浏览器授权前主动选择允许离线续期。旧连接、粘贴的访问令牌和不勾选的授权均不会保存刷新凭证。平台没返回刷新凭证时本次仍可连接，但仅限原访问期限。可在连接详情核实续期状态。
4. 即使勾选续期，默认也不自动发布或获取数据。官方发布仍需 OFFICIAL_PUBLISH_ENABLED、每项审核和发布确认；数据回收仍需 ANALYTICS_API_ENABLED。应用权限、审核、额度和接口费用取决于平台。关闭本地连接会取消未执行的官方任务，不等于撤销平台端的授权。

## 行为和故障

- 只有已经获准、到期的发布或数据采集会在需要时换取新凭证；不会为闲置账号定时保活。安排未来任务前先检查续期凭证能否覆盖排期；已知失效日期之后不接受超期排期。没有返回刷新截止时间并不代表永久有效。
- 接口 POST /accounts/{id}/oauth/start 可传布尔值 offline_access（默认 false）。GET /accounts/{id}/connection 的 refresh_enabled 表示存在满足配置与时间条件的续期授权，refresh_pending 表示续期进行中，refresh_expires_at 为已知的截止时间或 null。auth_status 可能标为 expired，表示当前访问令牌已过期，符合条件的下一次任务仍可尝试续期。
- 每个账号同时最多一个续期操作。刷新凭据单独加密，绑定工作台用户、账号、平台身份、社区、应用 ID、权限和凭据版本；新旧密钥原子替换。不同步持有长事务等待外部网络。续期后复核平台身份，再核对发布意图、最新审核、账号和开关。取消、重新授权和断开连接优先。读取数据期间被替换的凭据不能写入过时结果。
- 如果平台拒绝、身份或权限不匹配、响应超时，或者进程中断后无法确认单次凭据是否已经被平台替换，系统不盲目重放，需重新授权。已失败的发布应核实结果后手工重排。已过 24/72 小时采集窗口的数据不会用当前数值补造。

协议参考：[X 官方 OAuth 2.0 与刷新](https://docs.x.com/fundamentals/authentication/oauth-2-0/user-access-token)、[YouTube 官方 OAuth 指南](https://developers.google.com/youtube/data/guides/authentication)、[Google 服务端 OAuth](https://developers.google.com/identity/protocols/oauth2/web-server)、[Reddit 官方 OAuth 协议归档](https://github.com/reddit-archive/reddit/wiki/OAuth2)。平台凭据与接口均由测试替身验证，不代表已在真实账号上完成授权或发布。
