# 抖音 · 官方投稿

## 接入与审核

1. 在抖音开放平台使用自己获准的网站应用。申请用户基础信息（`user_info`）和「代替用户发布内容到抖音」（`video.create.bind`）。在平台要求的授权流程中，由账号本人明确同意。应用资格、账号关系和权限以平台实际结果为准。
2. 账号矩阵 → 抖音。**账号标识**填该应用授权得到的 `open_id`，不是昵称、抖音号或 @用户名。首尾空白由表单去除，随后按原始大小写精确匹配；当前支持 1–100 位字母、数字、下划线和连字符。显示名称可以另外起。
3. 在受保护的工作台连接账号，填写该授权的 **access_token** 和实际过期时间。只通过受保护的界面操作，不要将令牌放入浏览器 URL、聊天、日志或 Git。服务端向抖音官方接口核实身份，再加密绑定到当前账号。核验成功不保证应用拥有投稿权限。此接入不接管浏览器登录，不提供抖音网页 OAuth 跳转或自动续期；到期需重新绑定。
4. 先在生成页调好素材和文案，人工审核当前版本。默认不开启远程投稿。确认具备发布权限、内容为本人原创或有合法授权且符合平台的 AI 标识等要求后，才在后端及 Worker 同时设置 `OFFICIAL_PUBLISH_ENABLED=true`。如果需要在平台原生界面补充标识、音乐或其他设置，请选人工交接。
5. 进入排期，选择抖音的官方接口，逐条确认**请求公开发布**，可立即提交或排期到授权到期前。将审核版本的标题与正文用换行连接，合计最多 1000 字。支持一个已审核 MP4（≤50 MB 且不超过 15 分钟）或按原顺序提交 1–30 张 PNG（每张 ≤20 MB、整组 ≤50 MB）。50 MB 是工作台的保守上限，本版本不拆分大视频。文字稿不自动发布。
6. 先校验所有素材的顺序、路径与哈希，再上传素材，最后只调用一次创建接口。创建回执表明已提交，不代表已公开。请到[抖音创作者中心](https://creator.douyin.com/)核对是否已公开，再用作品完整 HTTPS 链接确认，不能用短链接代替。有数字作品 ID 时必须与回执一致。平台返回的加密 item_id 只保存在内部投稿记录，不能用短链或数字 ID 伪造。

## 看懂结果

- `douyin_awaiting_review`：取得创建回执，等待平台审核和人工核验；此时不计入已发布。平台有延迟或只对本人可见时，不要重复提交。
- `douyin_create_uncertain`：创建请求发出后响应异常或缺失。核对创作者中心，确认不存在已发布或审核中的同内容，再考虑撤销。本系统不会自动重发。
- `douyin_upload_failed`、`video_missing_or_changed`：检查媒体文件、大小、位置或网络。素材可能已上传，但未发送创建请求。
- `douyin_rejected` 或 `provider_401`：检查授权、权限、额度和内容限制。校验身份不能代替申请发布能力。

**数据**：目前抖音的 24h / 72h 观察值走人工录入或批量导入。本应用不会将网站应用令牌提交给小程序接口，也不会把已调整的审核字段当作公开证明。

官方依据：[账号身份](https://developer.open-douyin.com/docs/resource/zh-CN/dop/develop/openapi/account-permission/get-account-open-info) · [上传视频](https://developer.open-douyin.com/docs/resource/zh-CN/dop/develop/openapi/video-management/douyin/create-video/upload-video) · [创建视频](https://developer.open-douyin.com/docs/resource/zh-CN/dop/develop/openapi/video-management/douyin/create-video/video-create) · [上传图片](https://developer.open-douyin.com/docs/resource/zh-CN/dop/develop/openapi/video-management/douyin/create-image-text/image-upload) · [创建图文](https://developer.open-douyin.com/docs/resource/zh-CN/dop/develop/openapi/video-management/douyin/create-image-text/create-image-text/) · [移动/网站应用部分数据权限字段调整公告](https://developer.open-douyin.com/forum/bulletin/post/6736c38048f043667b75f70a)

验证范围：`backend/tests/test_douyin.py` 用隔离的 PostgreSQL、模拟的抖音响应与测试文件验证逻辑，未使用真实授权或向平台发送真实作品。
