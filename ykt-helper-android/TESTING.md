# Android 验证记录

日期：2026-11-14。基线：主分支 `6eaf8b4`，恢复旧 Android 分支 `31f3f25` 的原型后开发。本次工作分支：`codex/android-mobile`。

## 已执行结果

执行环境：macOS ARM64，Android Studio JBR 25，Gradle 9.4.1，AGP 9.2.0，SDK/Build Tools 36，Android 16 / API 36 ARM64 模拟器 `Yuketang_API_36`。

```bash
JAVA_HOME='/Applications/Android Studio.app/Contents/jbr/Contents/Home' \
  ./gradlew testDebugUnitTest lintDebug assembleDebug assembleRelease connectedDebugAndroidTest
```

最终结果：`BUILD SUCCESSFUL`。

| 项目 | 结果 |
| --- | --- |
| JVM 单元/HTTP 集成测试 | 20 项通过，0 失败、0 跳过 |
| Android 设备流程与 UI 测试 | 11 项通过，0 失败、0 跳过 |
| lintDebug | 0 错误、46 警告 |
| Debug APK | 构建成功，模拟器安装、启动成功；v1/v2 签名校验成功 |
| Release APK | 构建成功，未签名；未发布 |
| JavaScript 采集脚本 | `node --check` 通过 |
| APK 元数据 | minSdk 23、targetSdk 36、版本 0.2.0 / versionCode 2 |
| ABI/原生库 | Debug 和 Release 均不包含 `.so`，没有应用自身的 CPU ABI/16 KB 原生库对齐依赖 |

Lint 警告包括较新依赖/target SDK 提示、中文字符串尚未全部资源化、KTX 建议、需同步写入的提交日志、备份属性和少量未使用资源。没有通过 baseline 或全局关闭检查来隐藏错误。

## 自动化覆盖

JVM 测试验证：

- 课堂名称别名、无 status 的正在上课列表、大整数 ID、课件图片别名、空答案结果。
- 嵌套/扁平解锁消息与课堂时间线、秒/毫秒时间戳。
- JSON 和多行答案解析、选项范围、多选、填空数量、未知/含糊答案拒绝提交。
- Base URL 规范化、HTTPS 与含凭据 URL 的校验。
- 真实 HTTP mock completion 请求；不依赖模型列表端点；视觉模型和对应题目图片选择。
- 模型错误信息不回显响应正文/密钥；请求取消。
- 签到、课件、提交请求的 Cookie/Bearer/lesson-token、答案 payload 和服务端拒绝处理。
- 已答/过期问题不会发出提交请求。

API 36 设备测试验证：

1. AI 忙碌时连续两题均完成自动分析与提交；重复推题不重复调用/提交。
2. 生成过程中暂停自动提交，未发送的答案不会提交。
3. 模型返回超出范围的选项，不会提交。
4. 切换服务器取消旧课堂 AI 请求与提交任务。
5. 提交响应未确认后重新进入课堂，持久状态阻止重复提交。
6. 解锁先到、课件后到时绑定题目；忽略其他课堂的网页采集数据。
7. 断开的 WebSocket 自动重连后继续收题和自动回答。
8. AI 结果晚于截止时间时不会提交。
9. 翻页期间返回的课件回答保留在原页，不串到新页或通用问答。
10. 原生模型配置草稿在后台状态更新、屏幕旋转时保留。
11. 前台服务可以通过暂停/停止 action 关闭自动提交和课堂会话。

所有网络流程测试使用本机 MockWebServer 和虚构 Key，没有向真实课堂提交答案，也没有调用收费模型服务。Debug 的测试网络配置只为 `localhost` / `127.0.0.1` 允许明文，Release 禁止明文。

## 人工模拟器检查

- 默认手机屏幕：六个主入口同屏可见；模型配置、课堂初始状态与官方登录页能显示。
- 模型名称编辑时打开系统软键盘，输入框保持可见；修复了旧底部抽屉被键盘挤走的问题。
- 320dp 窄屏、1.3 倍字体：页面可滚动，六个入口仍可访问。检查后已恢复模拟器尺寸与字号。
- 旋转及表单草稿：自动化测试通过；未锁死屏幕方向。
- 官方标准雨课堂登录页：加载成功，登录卡片完整可见；未执行账号认证。

以下是本次验证的产物与报告。当前 APK 文件名见[构建说明](README.md#构建与验证)。

- `app/build/outputs/apk/debug/app-debug.apk`
- `app/build/outputs/apk/release/app-release-unsigned.apk`
- `app/build/reports/tests/testDebugUnitTest/index.html`
- `app/build/reports/androidTests/connected/debug/index.html`
- `app/build/reports/lint-results-debug.html`
- `app/build/verification/artifacts.json`（本次 APK 大小与 SHA-256）

## 仍需真实环境验收

以下没有被本次模拟服务测试证明，不应标为已通过：

- 实际账号登录/验证码/学校 SSO、会话过期后的重新认证。
- 三种服务器的实际学校课堂：签到、课件获取、实时题目字段、服务端实际收卷结果。
- 用户指定的模型服务、余额/权限、视觉能力与远程课件图片可访问性；“保存并测试问答”可在设备上进行验证。
- Android 6–15、Android 17 及不同品牌真机、折叠屏/平板；目前只有 API 36 模拟器运行结果。
- 真机省电、Doze、Wi-Fi/移动网络切换和厂商后台清理。已实现前台服务、重连与系统超时处理，但无法保证系统强制停止后的持续工作。
- 商店发布、长期签名、自动升级与正式 Release APK 安装，均未执行。

真实验收时在可测试课堂依次核对：登录 → 进入课堂 → 对照官网核对题干/选项/课件 → 文本与视觉模型问答 → 手动提交并核对官网 → 自动回答 → 暂停/断网重连/退出课堂。模型准确率仍需人工核对。

## 补充：模型预设与顶栏调整

2026-11-14 同日追加：

- 服务商选择与电脑端一致：Moonshot AI、DeepSeek、OpenAI、OpenRouter、自定义；自动填写 Base URL 和文本/视觉模型，所有字段保持可编辑。
- 设备测试逐个切换预设，验证默认值、API Key 隔离、修改后的预设与自定义草稿保留、保存后的服务商恢复，以及视觉模型留空时沿用文本模型。
- 模型预设修改后完整执行 20 项 JVM 测试和 12 项设备测试，全部通过；Debug/Release 构建及 lint 通过。
- 顶栏修改后执行 3 项 MobileUiTest，全部通过；Debug/Release 重建及 lint 通过。人工点击齿轮确认打开设置，并确认服务器选项已迁至设置页。
- 顶栏固定标题“雨课堂助手”、循环箭头刷新图标、齿轮设置按钮均已在模拟器检查；点击标题可返回课堂。
- 新 APK 已重新安装启动。截图见 `app/build/verification/home.png`、`model-presets.png`，最新产物摘要见同目录 `artifacts.json`。
- 本次没有调用真实付费模型接口；预设模型来自 README 中列出的官方资料，可用性仍以实际账号与服务商响应为准。

## 补充：DeepSeek 默认值与助手切换（最终行为）

2026-11-14 追加，覆盖上一节的齿轮行为和标题描述：

- 首次使用或清除配置后默认 DeepSeek，Base URL 为 `https://api.deepseek.com`，模型为 `deepseek-flash`。保留已保存的用户配置。
- 已核对 DeepSeek 官方文档：`deepseek-v4-flash` 是兼容旧名称，当前建议使用 `deepseek-flash`；没有使用真实 Key 发起付费请求。
- 齿轮打开/关闭助手页面，重开保留原先标签；设置通过助手内的“设置”标签访问。
- 顶栏显示“雨课堂助手-安卓-v0.2.0”，由 BuildConfig.VERSION_NAME 提供版本号，并根据可用宽度缩放文字。
- 4 项 MobileUiTest 通过，覆盖默认模型、保存恢复、齿轮往返与标签保留、版本标题、输入草稿和后台服务控制。首次回归暴露旧服务测试仅等待主线程空闲的时序问题，改为限时等待实际状态变化后通过。
- Debug/Release 构建及 lint 通过（0 errors），Debug APK 签名验证通过，并重新安装启动检查标题完整显示。最新首页截图为 `app/build/verification/home.png`，构建日志为 `default-toolbar-build.log`，APK 摘要为 `artifacts.json`。

## 补充：连接状态与带图自动回答链路

2026-11-14：

- 模型连接状态采用独立状态枚举：成功为绿色圆点与浅绿底，测试中为黄色，错误为红色；加粗文字并启用无障碍状态播报。输入框保持焦点时单独刷新提示，不重建表单或丢失草稿。
- 新增设备流程测试：从模拟课件接口取得两张不同的图片地址，新题目推送后使用本题 slideId 选择图片，发送视觉模型请求，解析模拟返回答案，写入题目草稿并提交到模拟课堂接口。即使当前浏览另一页，也不会误传另一页图片。
- 完整执行 20 项 JVM 测试和 15 项设备测试，全部通过。Debug/Release 构建及 lint 通过。日志见 `app/build/verification/image-chain-build.log`。
- 图片链路实际发送的是 `image_url` URL，依赖课件接口返回地址和模型服务可访问该地址；没有实现把登录受限图片下载后转成 Base64，也没有独立提取任意题干 HTML 中的全部内嵌图片。
- 自动填写指原生助手的答案草稿；提交走雨课堂答案接口，不模拟点击官方网页表单。自动提交仅针对当前课堂中新解锁题目，格式校验后等待 3 秒，并检查在线、截止、已答和提交记录。
- 自动生成默认打开、自动提交默认关闭、附带本题课件图片默认打开；只启用自动生成时会填入草稿，等待用户确认提交。
- 真实视觉模型未调用，模拟返回不能证明模型看懂图片或答案正确。真实学校课堂、图片鉴权/防盗链、账号模型权限及服务端收卷结果仍未验收。

## 0.2.1：手动补答与凭据持久化确认

2026-11-14：

- 从桌面端 AnswerService / ActiveLessonClient 移植 `/api/v3/lesson/problem/retry` 的 problems 包装、五类题目结果格式和时间戳规则；检查 `data.success` 包含本题 ID 才标记成功。
- 已截止题目提供“补答本题”，已答题目提供“修改答案并补答”；保持课堂连接，弹窗手动确认后才发送。自动回答仍不会在过期后补交。课堂结束断开后不能提交。
- 仅针对服务端明确返回 50004 的 Token 过期错误重新签到并重试一次。网络异常或成功列表缺失保留待核对记录，重新进入课堂后也禁止重复发送，用户核对后才能手动解除。
- 提交确认绑定弹窗原题 ID，避免确认期间切换题目导致答案提交给另一题。
- 23 项 JVM 测试全部通过，17 项设备测试全部通过；随后补充的界面/凭据测试使 MobileUiTest 达到 7 项，单独运行全部通过（设备测试总覆盖 19 项）。补答弹窗测试首次因 Espresso 未指定对话框窗口失败，指定 isDialog 后通过。
- 覆盖五类补答请求格式、正确/缺失/错误题目确认列表、Token 刷新、过期补答、已答更正、待核对记录跨重连、取消确认不提交、保存 Key 的加密存储与新 SettingsStore 恢复、清除凭据。
- Debug/Release 构建与 lint 通过；最新版日志为 `app/build/verification/retry-build.log`、`retry-ui.log`。
- API Key 是本地加密持久保存，最后保存的服务商及模型一同恢复；未保存的其他服务商草稿不跨进程保留，未增加云同步或多账号配置库。
- 仍未调用真实课堂补交接口。学校是否接受过期补答和修改答案、真实收卷结果需要实际环境核对，模拟测试不保证服务端接受。

## 0.2.2：各服务商配置自动保存与设置页信息

2026-11-14：

- 五个服务商选项（含自定义）分别持久保存整套加密配置；编辑即时保存，重新打开页面或应用恢复，空字段草稿也保留。当前编辑服务商与当前已启用配置独立，避免未完成输入影响课堂调用。
- 自动迁移 0.2.1 及以前的单份配置，保留 Key、修改后的 URL 和文本/视觉模型；迁移后删除旧存储字段，不覆盖已有的新格式草稿。
- 模型标签改为“配置”；设置顶部展示动态版本、版权/MIT 许可标注和学校/课堂/老师规定及禁止作弊提示。不展示作者或仓库信息。
- 23 项 JVM 测试、22 项设备测试全部通过，覆盖各服务商独立恢复、Key 隔离与加密、旧配置迁移、编辑草稿不覆盖已启用配置、切换/重新创建页面、清除全部配置及设置文案。
- Debug/Release 构建、lint 通过。日志见 `app/build/verification/provider-persistence-build.log`。
- 本次没有调用真实模型或真实课堂接口；现有真实环境验收限制保持不变。

## 0.2.3：关于页面

2026-11-14：版本、版权、MIT 许可和使用提示移入独立“关于”页面，设置页保留“关于”入口；页面按钮和系统返回均可回到设置。10 项 MobileUiTest、Debug/Release 构建和 lint 通过，日志见 `app/build/verification/about-build.log`。

## 0.3.0：玻璃控件与浅色正文

2026-11-14：

- 参照用户选择的 A 方案重新设计顶栏、六入口底部导航、按钮、下拉菜单和开关区域，正文保持浅色实底、深色文字；设置/关于和齿轮开关行为保留。
- 原生 View 实现，没有接入 Compose / Backdrop。API 33+ 硬件绘制使用装饰色场 RuntimeShader，高光/渐变作为低版本及失败回退；不采样真实网页或正文，不声称实时背景模糊。
- 23 项 JVM 测试、22 项设备测试通过；补齐旧系统左右内外边距和导航触摸反馈后，再次执行全部 22 项设备测试，通过。Debug/Release 构建成功，lint 为 0 errors / 51 warnings，Debug 签名验证通过。
- 人工检查默认尺寸首页、配置和服务商下拉菜单；320dp 宽、1.3 倍字体下检查首页、设置、导航与开关，文字可换行、内容可滚动。检查后恢复模拟器密度和字号。
- 截图：`app/build/verification/glass-home.png`、`glass-config.png`、`glass-dropdown.png`、`glass-narrow.png`、`glass-settings-narrow.png`。构建日志：`glass-checks.log`、`glass-final.log`；APK 摘要更新于 `artifacts.json`。
- 本轮设备运行环境仍只有 Android 16 / API 36 模拟器，低版本降级和不同品牌真机尚未实机验证；没有调用真实模型或向真实课堂提交答案。

## 0.3.1：助手文字按钮与新题目提醒

2026-11-14：

- 顶栏右侧改为“打开助手 / 收起助手”，保留原页面切换行为。标题分两行展示应用名和安卓版本；按钮 14sp、48dp 高，标题 12–14sp 自适应。默认尺寸与 320dp / 1.3 倍字体下人工检查了助手页和网页顶栏，文字可完整显示；模拟器密度和字号已恢复。
- 新题目系统通知默认开启；设置开关随“保存设置”持久保存，并提供系统通知渠道设置入口。提醒与 AI 是否配置、助手页面是否显示无关；实时解锁事件到达时即可提醒，不等待课件或题目详情加载。
- 通知标题包含课堂名称，正文显示总作答时限秒数或“未定时限”；点击跳转对应题目。跨课堂或已断开的旧提醒只返回课堂页并提示，不自动连接或提交。Android 8+ 建立独立高重要性渠道，低版本使用高优先级；Android 13+ 进入课堂时请求通知权限。
- 实时重复事件按服务器/课堂/题目去重，最近 500 条记录跨实例持久保存；历史时间线同步不弹窗。关闭时收到的题目不在重新开启后补弹；已答/已截止题目不提醒。关闭提醒及断开课堂清理题目通知，不删除课堂连接渠道。
- 核对了 API Key 编辑自动保存与点击启用再次保存流程；提示改为“当前配置已保存并启用”。增加点击启用后从新 SettingsStore 读取 Key、验证提示的断言，使用虚构 Key。
- 完整执行 23 项 JVM 测试和 29 项设备测试，全通过；最终按钮文案调整后重新执行 11 项 MobileUiTest，全通过。Debug/Release 构建、Debug 签名校验成功；lint 0 errors / 53 warnings。
- 新覆盖包含：模拟 WebSocket 推题后真实系统通知发布、无 Activity 也能提醒、题目详情未到达仍提醒、时限/未定时限、持久去重、关闭/过期/已答抑制、历史同步静默、提醒开关默认值与页面重建恢复、通知点击与过期课堂跳转。通知点击用例最初暴露 Activity Intent 替换导致生命周期跟踪失配；改为直接处理新 Intent 并只在首次创建时处理启动通知后通过。
- 日志：`app/build/verification/notifications-full-build.log`、`notifications-wording-build.log`；截图：`notifications-home.png`、`notifications-settings.png`、`notifications-narrow.png`；APK 大小与 SHA-256 已更新在 `artifacts.json`。窄屏截图摄于最终“收起助手”文案替换前，两者字数及布局相同。
- 仅在 Android 16 / API 36 模拟器测试。通知实际发布已验证，横幅是否弹出仍取决于系统通知授权、渠道、勿扰、通知冷却及厂商策略；旧安卓和不同品牌真机未验证。没有向真实课堂提交或调用真实模型。

## 0.3.2：后台运行设置引导与配置红点

2026-11-14：

- 设置中新增“后台运行设置”独立页面，展示电池优化豁免、系统后台限制、省电模式状态；解释“允许后台运行”和“屏幕常亮”的区别，以及不同品牌的后台锁定操作。返回系统设置后刷新可读取状态，厂商自启动/锁定状态不冒充可检测。
- 通过标准 Intent 打开本应用详情、电池优化列表；目标页面缺失或拒绝访问时回退。未新增电池直接豁免权限，未自动修改系统电池策略，未调用厂商未公开组件或无障碍锁后台。
- 未启用完整 AI 配置时，配置标签右上角显示红点及无障碍提示；输入草稿不消除，启用后消除，清除配置后恢复，页面重建后状态保持。
- 23 项 JVM 测试与 31 项设备测试全通过；Debug/Release 构建、Debug 签名校验通过；lint 0 errors / 54 warnings。新增测试覆盖红点显示/启用/清除/重建、后台引导页导航、标准系统设置 Intent、状态文字及系统返回键。
- API 36 模拟器人工核对：首页红点可见；“打开应用系统设置”确实进入雨课堂助手的系统 App info 页面；“打开电池优化设置”进入系统 App battery usage 应用列表；返回后恢复引导页并显示当前状态。未在系统页修改电池策略。
- 日志 `app/build/verification/background-build.log`；截图 `background-badge.png`、`background-guide.png`；APK 摘要已更新 `artifacts.json`。
- 小米、华为等操作提示根据 README 中链接的官方说明编写，未在对应品牌真机上验证。后台设置不能保证永久保活，系统清理、强制停止、网络策略及前台服务限制仍适用。

## 0.3.3：设置修改即时保存

2026-11-14：

- 设置页六个开关均调整后立即持久保存并应用，移除“保存设置”按钮。每次使用最新设置复制并更新单项；界面初始化不触发保存，重复值不产生无意义日志。
- 后台状态刷新不再重建设置页，保留滚动位置；程序同步开关状态时抑制保存回调，通知栏暂停等外部修改不会反向覆盖其他设置。系统通知授权提示也原位刷新。
- 23 项 JVM 测试、32 项设备测试通过；Debug/Release 构建和 Debug 签名校验通过；lint 0 errors / 54 warnings。新增覆盖六项立即落盘、其他项保留、重建恢复、滚动位置不变，以及服务端状态动作同步 UI。提醒开关测试改为不点击保存直接验证恢复。
- API 36 模拟器人工检查设置页底部已没有保存按钮。日志 `app/build/verification/autosave-build.log`，截图 `autosave-settings.png`，最新 APK 大小和 SHA-256 见 `artifacts.json`。
- 对用户报告的微信快捷登录进行了独立排查：雨课堂当前登录脚本切换快捷登录后提示“微信桌面端”和“快捷登录需授权浏览器访问本地应用”，授权子页面使用 WxLogin / snsapi_login / fast_login。该网页入口不能凭增加安卓权限变为原生手机微信授权；本版未新增或宣称验证手机微信一键登录。

## 0.3.4：真实测试课堂签到和提交修复

2026-11-14：

- 用户在模拟器登录并进入 test 测试课堂后，原生层一直重连，提示 HTTP 400。检查官网实际请求发现签到带有 `source: 5`；同一登录状态下，不带 source 返回 400 / code 50400，带 source 返回 200 / code 0。
- 安卓签到请求补齐该字段。新增 JVM 回归验证 source=5、课堂大整数 ID 原样保留及 classroomId 参数。24 项 JVM 测试通过，lint、Debug/Release 构建及 Debug 签名验证通过。
- 原位覆盖安装，保留现有网页 Cookie、模型配置和系统设置，重新进入 test。连接恢复“上课中”，AI 读取测试题图片生成 A；手动确认提交一次，助手显示“已作答 / 已提交”。独立重新查询官网课件接口，服务端对应题目结果为 ["A"]。随后保持在线检查，未再次出现重连。
- 验证前暂停自动提交，验证结束恢复用户原有的自动回答开启状态。没有对其他课堂作答。
- 未运行会卸载应用的 connectedAndroidTest，以保留用户真实登录；此前模拟流程结果不替代本次真实课堂核对。该结果只证明这次 test 课堂的签到、连接及本题提交，不代表其他学校、服务器或机型全部验收。
- 日志：`app/build/verification/checkin-source-build.log`；截图：`real-test-submitted.png`；产物 SHA-256 已更新至 `artifacts.json`。日志和文档不保存账号 Cookie、Bearer、课堂令牌或模型密钥。

## 0.3.5：发题通知与自动提交成功通知

2026-11-14：

- 保留新题目实时通知，新增独立的高重要性“自动提交成功”通知渠道。仅自动提交请求被服务端确认、持久提交状态写入后发送“助手已帮你自动提交了一道题，刷新查看”。手动提交、仅 AI 生成、失败和结果未确认均不发成功通知。
- 成功通知按服务器/课堂/题目独立去重，不覆盖原发题通知；两类通知设置均默认开启、独立即时保存。关闭其中一项只清理该类提醒。系统设置入口改为应用通知总页，可分别调整两类渠道。
- 成功通知点击或“刷新查看”按钮复用对应题目导航，并刷新当前课堂网页；网页不在该课堂时加载该课堂页。已断开的旧通知不自动重连。
- 24 项 JVM 测试和 37 项设备测试全部通过，包含自动提交成功/失败、手动提交不误报、重复推送不重复通知、两项设置独立、通知操作按钮与持久去重。
- 设备测试通过 verificationApplicationId 属性使用 com.zaytsev.yuketanghelper.verification 独立包运行，未清除用户原应用的 Cookie、模型配置或课堂状态。随后去掉该参数重建正常 Debug/Release APK，并核对 applicationId 为 com.zaytsev.yuketanghelper、版本为 0.3.5 / code 11，Debug 签名校验通过。
- 构建、lint 通过，未新增 lint error；报告见 app/build/reports。日志：`submission-notification-tests.log`、`submission-notification-build.log`；最新 SHA-256 见 `artifacts.json`。
- 本轮通知与自动提交使用模拟课堂、虚构 Key 和真实系统通知管理器验证，没有向用户真实课堂额外作答；厂商横幅、勿扰和权限策略仍需真机核对。

## 0.3.6：退出全部雨课堂账号

2026-11-17：

- 设置页最底部新增“退出登录”，确认弹窗列明三个服务器和清理范围。取消保留原有登录及课堂；确认后停止课堂、自动回答和后台服务，删除三个服务器的加密 Bearer、全部应用内网页 Cookie、网页存储和缓存，清理课堂、题目、问答草稿、课件图片缓存、提交记录及提醒历史。AI 配置和普通设置保留。
- 销毁旧 WebView 后清理浏览数据，等待 Cookie 删除完成并落盘，再重建页面，避免旧 sessionStorage、历史页面或脚本恢复登录。支持时使用 WebStorageCompat.deleteBrowsingData；旧 WebView 使用 WebStorage.deleteAllData、CookieManager 和 WebView 缓存清理接口。原生迟到响应与网页令牌回调不能恢复已清除的凭据。
- API 36 模拟器使用独立 verification 包运行 38 项设备测试全部通过。新增 LogoutTest 在三个官方来源注入虚构 Cookie、Bearer、localStorage/sessionStorage 和课堂缓存，验证按钮位于底部、取消不清理、确认清空、重建后不恢复，以及 AI Key 和设置保留。未使用或注销用户真实账号。
- 设备测试日志：app/build/verification/logout-device-tests.log；正常包构建、JVM 测试和 lint 日志：app/build/verification/logout-build.log。正常发布产物为 0.3.6 / code 12；本轮旧系统清理降级分支未做真机验证。

## 0.3.7：六个页面统一蓝灰边框

2026-11-17：

- 课堂、题目、AI、课件、配置、设置共用灰蓝底板、2dp 蓝色圆角外框和固定“助手模式”标识；关于和后台运行子页继承同一套样式。正文、输入区、图片占位、默认模型状态以及玻璃按钮、下拉菜单、开关、底部选中项统一为蓝灰色系。成功、失败、测试中的语义提示色保留。
- 助手与浏览器切换时同步切换底板和工具栏颜色；助手外框由不透明底板承托，圆角和外侧留白不会透出下层网页。状态栏与导航栏的留白跟随当前模式。
- 在 API 36 的独立 verification 包上逐一打开六个页面，核对页面标题、“助手模式”与底部入口；截图保存在 app/build/verification/blue-gray-{classroom,problems,ai,courseware,models,settings}.png。收起助手后的浏览器外观截图为 blue-gray-browser.png。
- 320dp 窄屏、1.3 倍字体下检查设置与配置页，标题和六个底部入口均可见，表单及长内容可滚动；截图为 blue-gray-narrow-settings.png、blue-gray-narrow-models.png。检查后恢复模拟器原始分辨率、密度和 1.0 字号。
- 38 项设备回归测试全部通过，使用独立包名 com.zaytsev.yuketanghelper.verification，未覆盖安装或清除用户原应用。日志：app/build/verification/blue-gray-device-tests.log。正常包构建和 JVM/lint 结果见 app/build/verification/blue-gray-build.log；交付版本为 0.3.7 / code 13。
- 正常包的 24 项 JVM 测试通过；lint 0 errors / 61 warnings；Debug/Release 构建成功。已核对交付 APK 的正常 applicationId、版本号和安装签名，Debug APK 可直接安装，Release 仍为未签名产物。大小与 SHA-256 已更新至 artifacts.json。本轮视觉核对限于 API 36 模拟器。

## 0.3.8：题目页码、状态和已提交答案

2026-11-17：

- 题目页顶部与选择列表显示原始课件页码、发布状态（未发布 / 已发布 / 已截止）和作答状态，提交结果未知时追加待核对提示。合并课件不使用题目序号或合并列表位置代替页码；未同步到页码时明确提示。
- 答案模型保留接口 result 中的选择、多选、填空、主观文字和附件数量。已提交内容与 AI 建议、草稿分开显示；无答案内容时不从草稿推测。收到其他设备的已作答事件但没有 result 时，重新请求课件内容。
- 仅收到服务端成功确认后记录本应用提交的答案，失败的补答继续显示上次确认内容并保留待核对标记。确认记录与服务端同步内容保存在原有本地提交缓存中；新返回内容优先于旧缓存，重新连接后可恢复，退出全部账号清除。
- 页面状态及已提交内容更新时保留正在编辑的草稿；到达截止时间会更新状态标签，离开题目页或销毁界面会取消回调。已作答题目不再显示默认“等待作答”。
- ProblemDetailsTest 使用虚构题目核对第 7 / 12 页、未发布 / 已发布 / 已截止、已作答内容与不同草稿分离、编辑中同步和截止更新、逐空展示；截图为 app/build/verification/problem-details-preview.png。预览测试日志：problem-details-preview-test.log；完整设备回归日志：problem-details-device-tests.log；正常构建/JVM/lint 日志：problem-details-build.log。未向用户真实课堂作答。
- API 36 独立 verification 包的 40 项设备测试全部通过，包含其他设备已作答事件触发真实内容同步、权威结果替换缓存、补答失败保留旧答案、重新连接恢复确认答案。本轮未注销或清除用户正常包的登录信息。
- 正常包 25 项 JVM 测试通过，lint 0 errors / 62 warnings，Debug/Release 构建成功；交付 APK 为 0.3.8 / code 14，正常 applicationId 和 Debug 安装签名已核对。最新 APK 摘要保存于 app/build/verification/artifacts.json。旧系统和其他品牌真机未在本轮重新验收。
