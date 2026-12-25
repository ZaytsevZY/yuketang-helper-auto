# 雨课堂助手桌面版

当前已完成 `coding_plan.md` 的 M0 至 M6 与 M8，M7 暂时跳过。程序可在独立的 `WebContentsView` 中登录和浏览雨课堂，观察、脱敏和导出网络记录；连接课堂时由官方页面完成签到和 WebSocket 建链，Backend 旁路收集课件与题目事件，并通过统一 Facade 验证和提交答案。设置、用户、日志、课件索引及 AI 建议审计记录可在重启后恢复。

## 开发命令

后续开发设计见[笔记模式实现计划](docs/notes-mode-coding-plan.md)，采用与课程网页并列的本地笔记标签，包含产品参考、标签与编辑交互、标注与逐页笔记、本地恢复、课堂跟随及 PPTX 导出的实施阶段和验收标准。该功能当前处于计划阶段。

使用 Node.js 24.x、npm 11.x，在 `ykt-helper-desktop` 目录执行：

```powershell
npm ci --include=dev --include=optional
npm run build
npm test
npm run lint
npm run format:check
```

构建后运行桌面壳：

```powershell
npm start
```

Electron 已声明为项目本地开发依赖，不需要全局安装。首次启动会下载锁定版本的 Electron 运行时。

## 启动故障排查

- 提示找不到 `electron`：先在 `ykt-helper-desktop` 执行上述依赖安装命令，确认成功后再构建、启动。不要用全局 Electron 代替项目依赖。
- 提示找不到 `dist/main/index.cjs`：先执行 `npm run build`，构建成功后再启动。
- 提示 `Cannot find native binding` 或 `Electron failed to install correctly`：先确认错误路径是否位于全局 `npm/node_modules/electron`。若是，请完成项目本地安装后重试；本项目的锁文件不控制全局安装的版本。

若本地 Electron 仍安装失败，可在 `ykt-helper-desktop` 执行以下命令查看完整的原生模块加载错误和安装输出：

```sh
node -e "try { require('@electron-internal/extract-zip') } catch (error) { console.dir(error, { depth: null }); process.exitCode = 1 }"
node node_modules/electron/install.js
```

`Cannot find native binding` 的 npm optional-dependencies 提示不一定是真正原因；Windows 应用控制阻止加载也可能产生该提示（[Electron #52481](https://github.com/electron/electron/issues/52481)）。请根据内层 `cause` 排查，不要直接删除项目锁文件或关闭系统安全策略。下载失败时可使用本文末尾的 Electron 镜像配置后重试安装命令。

## 课堂时间线

在桌面端打开「课堂」，选择并连接课堂。连接按钮下方按时间倒序列出上课、课件放映、发题、答题延时、随机点名、通知和下课记录。普通翻页只更新教师页。可筛选「题目」或「通知」，点击「展开全文」阅读长消息。题目与课件同步后，可从记录跳到题目或对应课件页，再点「返回课堂」。

- 参考 [course_helper 的时间线](https://github.com/AneryCoft/course_helper/blob/d9dc834962dd72fac09d2efb944bf8643bf7c84e/lib/pages/presentation/timeline.dart)，合并实时消息、入场快照、重新同步和课堂回顾返回的事件。回顾数据以服务器实际提供的内容为准。缺少时间的记录显示「—」，排在有时间的记录之后。
- 每个服务器的每节课在内存中保留最近 300 条，默认显示 20 条，可查看更早记录。退出或切换账号会清空本次会话。重连后可以从服务器返回的时间线恢复部分记录。
- 通知正文逐条以纯文本显示，每条最多保留 8192 个字符。系统通知和弹窗保留简短提示。关闭提醒不会关闭时间线。

## 课堂实时事件

课件页显示老师正在展示的课件和页码，用户可独立翻页。桌面端和浏览器脚本共用[事件解析模块](packages/contracts/src/live-classroom.ts)，参考了 [course_helper 的事件类型](https://github.com/AneryCoft/course_helper/blob/master/lib/pages/presentation/connect.dart)。浏览器脚本构建时直接打包此模块，无需先构建桌面端。

- `hello` 优先恢复时间线中的最近放映位置，`showpresentation`、`slide` 和 `slidenav` 更新教师页。课件列表的 `teacherPage` 从 1 开始，课件未加载或页码无法确认时省略。放映结束和断线清除页码，课堂仍可继续。
- `extendtime` 更新倒计时。没有题号时只处理唯一可确认的限时题。没有事件 ID 和时间戳时，同一题两秒内相同的延时按重复消息处理。
- `callpaused` 仅在随机点名命中当前账号时提醒，可在设置中关闭“随机点到我”。`notification` 使用“其他发布和课堂通知”开关。位置签到仅提示用户在官方页面操作。

以上行为已用模拟消息测试，各服务器的真实消息格式仍需分别验证。

## 作业 / 考试

顶部新增“作业”栏。切换到**荷塘雨课堂**，在内嵌网页完成登录，再点击刷新，可查看课程作业、考试、截止时间、剩余时间和逐题作答状态；支持按课程或标题搜索、类型与状态筛选，并可直接打开对应的学生端作业或考试页面。

每次启动软件会尝试收集一次，结果保留在本次应用会话中。刷新首页、全局刷新、切换标签或重新进入作业页都不会重新收集；点击作业页“刷新”才重新读取。未登录时的启动失败也不会自动重试，登录或切换账号后请手动刷新。刷新失败时，作业页保留上次结果并显示错误。

课程日志最多 4 路并发，同一课程的分页按顺序读取；后续作业/考试状态最多 4 路并发。进行中的重复请求会合并，登录失效时停止分派新请求并等待已发出的请求结束。每轮实际收集会记录触发方式、耗时、条目数或错误，便于在应用日志中排查。

接口依据 [OneTHU PR #28](https://github.com/smartThise/OneTHU/pull/28)（`b9b82ef`，含 R16b）的雨课堂协议实现，复用 Electron 持久登录会话，不需要复制 Cookie 或另行扫码。当前仅支持 PR 验证过的 `pro.yuketang.cn`；其他服务器会提示切换。

- 学习日志 `type=19/20` 分别对应作业与考试，`content.score_d` 按毫秒解释；仅保留截止时间在最近 3 个日历月以内及未来的条目，恰好位于边界的条目保留，无截止时间的条目保留。旧条目在读取作答状态前排除，界面、Desktop CLI 和独立 CLI 的缓存读取也会按当前时间清理。不限制未来 30 天。
- 逐题读取 `problems[].user.my_answer.content`，仅向界面传递是否作答，不传递题干或答案。区分未作答、部分作答、全部已答和未知；`answer_count` 只有总数时不会推断每题已答，也不会把有作答记录标成最终交卷。
- 考试使用 `/v/exam/cover?exam_id=…&classroom_id=…`，`result.status=4/5` 显示“已交卷”，6 显示“缺考”；`face_auth_status.monitor_status=2` 优先显示“已作废”。已交卷考试通过 `problem_count - result.unfinished_count` 展示作答总数，不生成逐题明细。无权限、缺少字段或未识别状态仍显示未知，可在官网确认。课程读取失败会显示部分结果警告；登录失效会提示重新登录。刷新失败时保留并标明旧结果。
- “在官网查看”使用学生端 `/ai-workspace/lms-graph/{classroom_id}/exercise/{leaf_id}?is_chapter=1`（作业）或 `quiz/{leaf_id}?is_chapter=1`（考试）；缺少 `leaf_id` 时回退课程学习日志页。不会使用教师端 `/subject` 路由。
- 新增“已批改”标签与筛选。作业按题读取 `user.status` 和 `user.my_score`：3 或 -1（含字符串 `"-1.00"`）表示待批改，4 或有效非负分数提供已批改证据；相关已作答题目中仍有待批改项时不判为已批改。缺少判定字段保持未知。
- 考试已交卷且 `score_finish !== false`、`score` 与 `total_score` 均为有效非负数时显示“已批改”和分数（含零分）；未出分、缺考或作废时不展示分数。封面请求在有 `sku_id` 时一并传递。
- 课程列表 `role=6` 标记“旁听”；正式选课及未知角色不标记。
- 学习日志按每页 200 条读取，最多 50 页，达到上限会提示；作答状态请求并发上限为 4。结果保留在当前应用会话内存中。

CLI 同样通过 Facade 读取本次会话结果：`npm run cli -- assignment list`（默认 `pro`）；显式重新收集使用 `npm run cli -- assignment list --refresh`。

点击作业标题或“查看详情”可阅读题干、选项、作答、附件名称、分数及教师评语，支持加密字体、离线公式和图片回退。符合条件的作业可打开官方作答窗口，关闭后更新当前条目；详情刷新不重新收集全部课程。已交卷、已出分且开放查看的考试可读取详情与已发布参考答案，其余考试保留封面。CLI 使用 `assignment detail <id>`，单题读取使用 `assignment question <id> --index <题号>`。协议及功能边界见 [作业详情说明](docs/assignment-detail.md)。

## 多账号管理

点击顶部账号名，或打开「设置 → 账号管理」。输入本地备注并添加账号，再点击「切换 → 重启并切换」。首次使用时请选择对应服务器，在官方页面登录。每个账号都能使用四个服务器，名称仅用于本地区分。请为不同身份分别创建账号，在同一个空间内直接更换网页登录不会自动分离已有数据。

- 默认账号沿用原有登录、课程记录与设置，无需迁移。其他账号分别保存浏览器会话、课程、作业缓存、日志和 AI 配置。程序记住上次选择，最近切换的账号排在前面。
- 切换会关闭所有标签页、断开课堂连接并重启桌面端。请先保存未完成的内容并关闭作答窗口。切换到当前账号不会重启。
- 账号列表保存在应用数据目录的 `accounts.json`，新账号数据位于 `accounts/<id>/`。当前账号和默认账号不能移除。移除其他账号会把对应本地数据移到系统回收站，网站上的账号不受影响。

桌面端运行时，CLI 与界面共用账号。命令返回 `accounts`、`activeId` 和 `restarting`，请用列表中的固定 ID 操作。添加后仍使用原账号。`switch` 会等待重启并核对当前 ID，超时后可用 `list` 检查。

```sh
npm run cli -- account list
npm run cli -- account add "助教"
npm run cli -- account rename <id> "课程助教"
npm run cli -- account switch <id>
npm run cli -- account switch default
npm run cli -- account remove <id> --commit
```

独立 CLI 使用[单独的会话文件列表](docs/cli-assignments.md#独立账号管理)。参考 [course_helper 的账号管理实现](https://github.com/AneryCoft/course_helper/blob/master/lib/session/account.dart)，本项目在桌面端使用独立的 [Electron 会话目录](https://www.electronjs.org/docs/latest/api/app#appsetpathname-path)。

## CLI 调用

作业/考试命令现支持 **不运行 Desktop 的独立模式**，选定独立账号后追加 `--headless`，或直接追加 `--headless --session-file <path|->`，由纯 Node 会话读取真实接口。支持 `assignment|homework|exam` 的 `list`、`detail`、`question`、`answer`，列表筛选、按原题号提取及跨进程详情缓存。会话格式、命令及权限边界见[独立 CLI 说明](docs/cli-assignments.md)。

桌面程序运行后，可通过本机 Named Pipe 调用同一个 Backend Runtime。CLI 与 GUI
共用同一个 `YuketangFacade`，界面上的所有功能都有对应命令：

```powershell
# 状态与设置
npm run cli -- status
npm run cli -- settings get
'{ "autoAnswer": true }' | npm run cli -- settings update --from -
npm run cli -- settings reset

# 用户、课堂、课件、题目
npm run cli -- user get --environment standard --refresh
npm run cli -- lesson list --environment all --refresh
npm run cli -- browser environment huanghe
npm run cli -- lesson list --environment huanghe --refresh
npm run cli -- lesson connect <lesson-id> --environment standard
npm run cli -- presentation list --lesson <lesson-id>
npm run cli -- presentation export <presentation-id> --lesson <lesson-id> --out deck.pdf
npm run cli -- slide get <slide-id> --lesson <lesson-id>
npm run cli -- slide read <slide-id> --lesson <lesson-id>
npm run cli -- slide download <slide-id> --lesson <lesson-id> --out slide.png
npm run cli -- problem list --lesson <lesson-id>
npm run cli -- problem get <problem-id>

# AI Profile 与 AI 调用
npm run cli -- ai profile list
npm run cli -- ai profile connect --base-url https://ai.example.com --api-key -
npm run cli -- ai profile assign <profile-id> --model gpt --vision-model gpt-vision `
  --ocr-model ocr --translation-model translator --temperature null
npm run cli -- ai profile select <profile-id>
npm run cli -- ai profile refresh <profile-id>
npm run cli -- ai profile delete <profile-id>
npm run cli -- ai ask --prompt "解释这道题" --problem <problem-id>
"解释当前页面" | npm run cli -- ai ask --prompt - --capture-page
npm run cli -- ai translate --text "你好" --to English

# 嵌入浏览器、面板布局、网络实验室
npm run cli -- browser state
npm run cli -- browser environment pro
npm run cli -- browser open https://www.yuketang.cn/web
npm run cli -- browser back
npm run cli -- browser tab-new
npm run cli -- layout --assistant collapsed --network-lab expanded
npm run cli -- network snapshot
npm run cli -- network pause
npm run cli -- network deep-capture on
npm run cli -- network export --out fixture.json

# 课堂本地模拟
npm run cli -- simulate state
npm run cli -- simulate show-slide
npm run cli -- logs list --limit 50

# 在资源管理器中打开内置模块源码（与助手面板“源码”入口一致）
npm run cli -- source open backend
```

CLI 的 stdout 只输出 JSON；诊断和用法信息写入 stderr。`slide read`
会复用桌面 Chromium Session 读取课件图片，再交给当前 AI Profile 的 OCR 模型；
`presentation export` 与 `slide download` 通过同一 Session 渲染/下载并写入
`--out` 指定的路径。文本类参数（提问、翻译、API Key 等）传 `-` 表示从 stdin
读取，避免密钥出现在命令行历史中。

答案校验和提交从 stdin 接收 JSON，提交必须显式提供 `--commit`：

```powershell
'["A"]' | npm run cli -- answer validate <problem-id> --from -
'{"answer":["A"],"proposalId":"<proposal-id>"}' |
  npm run cli -- answer submit <problem-id> --from - --confirmed-by agent --commit
```

`browser`、`layout`、`network`、`presentation export`、`slide download` 以及
`ai ask --capture-page` 依赖正在运行的桌面进程；未运行时返回 `NOT_IMPLEMENTED`
（管道无法连接时为 `DESKTOP_UNAVAILABLE`）。Desktop 模式不直接读取凭据文件或 SQLite；
作业/考试的 `--headless` 模式只读取用户指定或选定的会话文件，不启动浏览器登录，也不读取 Desktop Cookie 数据库。
运行 `npm run cli -- help` 可查看完整命令。

## 当前边界

- `packages/contracts`：共享 DTO、领域事件、错误码、Facade 和 IPC 契约。
- `packages/routing`：Browser Observer、主动 HTTP 客户端、环境适配器、SessionManager 和课堂 WebSocket。
- `packages/storage`：SQLite 应用数据、系统加密凭据文件和受限磁盘资源缓存。
- `packages/backend`：领域模型、每课堂独立状态、工作流、答案验证以及统一 Facade。
- `apps/desktop`：Electron 主进程、受限 preload 和 Vue Renderer。
- `apps/cli`：调用 Backend Runtime 的 JSON 命令行入口。

`npm run boundaries` 会检查内部包依赖方向，并阻止 Renderer 导入 Backend、Routing、Storage、Electron 或 Node 内置模块。

[字体与加密内容规范](docs/font-policy.md) 约束新增接口的字体绑定、加载检测、缓存、失败降级及 AI/复制/导出路径。`npm run font-policy` 已接入 lint，防止把 `inherit` 等全局关键字混入字体列表。作业详情已接入字体渲染；字体显示正常仍不代表原始字符已还原。

## 桌面网页容器

- 在顶部选择雨课堂（`standard`）、荷塘（`pro`）、长江（`changjiang`）或黄河（`huanghe`），在对应网页登录。课堂列表按服务器筛选。
- 登录 Cookie 保存在专用的 `persist:yuketang-browser` Electron session 中。
- 顶部本地控制栏提供后退、前进、刷新、地址和加载状态。
- 远程页面不注入 preload，关闭 Node integration，并启用 context isolation 和 sandbox。
- 主页面导航只允许 HTTPS 的 `yuketang.cn` 及其子域；外部导航、新窗口和权限请求默认拦截。

架构决策记录位于 [`docs/adr`](docs/adr)。

## 网络实验室

「Web 探测」支持从当前页面发现 bundle、还原路由和接口候选、跟进懒加载脚本、搜索源码、复用登录态手动 GET 探测及导出报告。操作流程与解析边界见 [Web 探测说明](docs/web-probe.md)。

底部网络实验室默认通过 Electron `webRequest` 捕获 HTTP 元数据。课堂收集器通过 CDP 旁路读取官方页面必要的课件响应和 WebSocket 帧，但不会把原始正文写入持久化存储；开启“深度捕获”后才会将受限、脱敏的正文和帧显示在实验室中。打开远程页面 DevTools 会占用或断开 CDP，界面会显示对应状态。

常规模式下，官方课件与课堂回顾的文本响应可分块读取至 64 MiB。分块不完整时可回退至 Chromium 的临时响应缓存，单响应上限为 32 MiB，每个启用课堂收集的浏览器视图有 64 MiB 的缓存额度。网络日志和磁盘缓存各自使用独立的上限。

Parser 开发时可用独立的未脱敏 recorder 启动桌面端：

```powershell
npm run build
npm start -- --debug
```

`--debug` 只在未打包的 Electron 中生效，会用开发 recorder 替换网络实验室 recorder、自动开启深度捕获，并将单响应上限提高到 32 MiB。界面会持续显示“DEBUG · 未脱敏”警告，导出的 fixture 也可能包含 Cookie、Token、个人信息和完整 API 正文，禁止提交到版本库或公开分享。开发 recorder 使用独立构建文件，`prepare:desktop` 不会把它复制到正式发行包。

记录进入界面前会脱敏 Cookie、Authorization、Token、API Key 等字段，并受到以下限制：

- 单个文本正文或帧最多保留 64 KiB。
- 内存中最多保留 1000 条、合计约 2 MiB。
- 二进制响应体不读取。
- 导出内容使用同一批已脱敏记录。

实验室支持 HTTP、WebSocket、领域事件过滤、全文搜索、暂停、清空和 fixture 导出。合成 fixture 可在真实课堂流量到达前验证 normalizer：

```powershell
npm run build
npm run fixture:replay -- tests/fixtures/network-sample.json
```

## Backend 离线回放

M3 将旧脚本中的课件、题目、题型、答案和超时规则迁入纯 TypeScript Backend，不依赖 DOM、Vuex、toast、GM API 或 localStorage。可使用脱敏后的标准课堂事件 fixture 重现题目解锁流程：

```powershell
npm run build
npm run lesson:replay -- tests/fixtures/lesson-unlock.json
```

## 浏览器课堂收集与主动操作

[服务器清单](packages/contracts/src/browser.ts)同时控制桌面端入口、课堂 API 和 WebSocket 地址、CLI 环境选项及浏览器脚本的登录入口。Cookie 从 Electron 专用 session 读取，Bearer 与 `Set-Auth` 由 `SessionManager` 管理。

## 课堂事件与本地模拟

桌面端同时兼容对象和标量形式的 `unlockproblem` 消息，并可按事件类型与提醒方式分别控制课堂通知。设置中的“课堂期间保持屏幕常亮”只在当前标签处于课堂页面时生效。

课堂监听建立前返回的课件会在内存中短暂保留。每个环境最多保留 4 条，30 秒后不再复用。若响应带有课堂 ID，只有对应课堂能接收。没有目标课件 ID 且存在多份不同课件时，不猜测归属。

在设置中开启 **自动识别题目页** 后，助手会将带题目的课件图片发送给当前配置的 OCR 服务，可能产生模型费用。此开关默认关闭，不影响主动发起的 AI 分析。后台同时最多识别两页，成功识别的文字在本机缓存 7 天。关闭开关后，后台识别、LLM 自动生成和打开 AI 页自动分析均不会发起 OCR 请求，已经发出的请求可能继续完成。视觉推理模型仍可直接读取课件图片。

如果使用纯文本模型推理，请将 LLM 和 VLM 设为同一个纯文本模型，并为 OCR 单独选择支持图片的模型。主动分析课堂题目时，助手会把题目图片发给 OCR 服务，再把识别文字交给推理模型。追问沿用原对话的题面。若无法识别且课堂只提供了占位题干，助手会提示检查 OCR 配置。

题目列表和详情会标注识别来源。选项以原始字母为准，遇到重复、缺失或数量不一致时请对照原课件核对。手动确认只适用于选项映射，不能跳过题型和答案格式校验。

顶部“模拟”页提供独立的本地教师端与学生端，可发送课件发布、对象题目、标量题目和课堂结束事件。这些事件经过与真实课堂相同的 Backend 正规化与提醒链路，但不会连接雨课堂服务器，也不会写入网络实验室。

连接课堂不再由助手调用 `/lesson/checkin` 或新建独立 WebSocket。桌面端先登记目标课堂，再打开官方 `/lesson/fullscreen/v3/:lessonId` 页面，收集页面自身的 presentation 响应、WebSocket hello、timeline、题目解锁与下课事件。这与旧浏览器插件的旁路收集方式一致，也避免维护另一套签到协议。

答题和补交仍是明确的主动操作，经嵌入网页相同的 Chromium Session 发送，并沿用相同的凭据脱敏规则。

当前 UI 不会自动签到或提交；相关能力只通过 Backend Facade 和受限 IPC 暴露，等待后续课堂与题目界面显式调用。

## 本地存储

M5 使用 Node 内置 SQLite 保存普通设置、用户信息、脱敏日志和课件 JSON；图片、PDF 等二进制资源保存在独立缓存目录，默认总上限 256 MiB、单项上限 32 MiB，并识别 `Cache-Control`、`Expires`、`ETag` 和 `Last-Modified`。Electron 的持久 session 继续负责网页 Cookie 与 Chromium 自身缓存。

雨课堂 Authorization Token 不进入 SQLite：当前网页 localStorage 和主动请求返回的 `Set-Auth` 会同步到 Electron `safeStorage` 加密的凭据文件，失效响应会清除旧值。设置中出现 Cookie、Token、API Key、Password 等敏感字段会被拒绝，日志和课件元数据在写入前统一脱敏。

凭据文件的读写按路径串行执行，使用同目录临时文件、落盘同步和原子替换，避免退出时留下半写入 JSON 或并发更新丢失 API Key；每次成功写入也保存加密的 `.bak` 副本。读取损坏文件时优先从备份恢复，并保留 `.corrupt-*` 文件、记录脱敏恢复日志。历史零字节文件且无备份时自动修复为空存储；读取 Profile 列表或生成请求时直接删除没有 API Key 的 Profile，并更新当前选择。没有可用 Profile 时，左上角显示“无可用 Profile”，可在“模型”页正常连接服务。非空损坏文件且无有效备份时明确报错，不覆盖原文件。

默认数据位于 Electron `userData/storage`。也可使用隔离 profile 启动：

```powershell
npm start -- --debug-profile
npm start -- --portable
```

`--debug-profile` 使用独立调试数据目录；`--portable` 将整个 Electron userData（包括 Cookie、网页缓存和应用数据库）放到可执行文件旁的 `ykt-helper-data`。

## AI 工作流

M8 将模型调用收敛到统一 `AiProviderPlugin` 接口，默认提供 OpenAI-compatible 实现。Provider 只负责模型发现和文本生成，无权调用答题提交服务；其他协议可以通过注入同一接口接入。

题目分析会返回结构化 `AnswerProposal`，包含建议状态、答案、解释、上下文来源、置信度、校验问题和失败原因。每条建议会写入 SQLite；手动采用建议后仍需在题目页校验并确认，提交记录会保存建议答案与最终答案的差异及确认主体。

软件默认启用 AI，不提供单独的 LLM 总开关。开启“自动确认提交”后，新题会由 Agent 调用模型、校验答案并直接提交，相关日志以 `confirmedBy: agent` 标记；未配置模型或调用失败不会阻断课堂和人工答题功能。

提交经服务端确认后立即标记当前题为已作答。题目与课件分别同步，较早轮询的迟到响应不能覆盖提交后的状态；单次同步失败仍保留已提交结果并允许继续处理下一题。同一道题的托管提交会合并正在进行的请求，模型返回时若该题已作答或已切换课堂则跳过提交。AI 审计记录或日志保存失败不会改变服务端已确认的提交结果，审计失败会尽可能写入警告日志；真实提交失败仍按失败处理，不自动重发。

## macOS 发行包

在 macOS 上安装依赖后运行（需要 Xcode Command Line Tools）：

```sh
npm run make:mac
# 也可分别构建 Apple Silicon / Intel 版本：
npm run make:mac -- --arch arm64
npm run make:mac -- --arch x64
```

默认构建当前机器架构，不生成 universal 包。`.app` 位于 `desktop/out/macos/local/雨课堂助手-darwin-<arch>/`，DMG 和 ZIP 位于该输出根目录的 `make/` 下，文件名形如 `Yuketang-Helper-v2.0.0-preview-macOS-arm64-Local.dmg`。将 DMG 内的“雨课堂助手”拖入“应用程序”后运行。macOS 使用固定 Bundle ID `cn.yuketang.helper.desktop`，不会运行 Windows 的 locale 清理、`ykt.cmd` 或 Portable 标记逻辑。

DMG 生成依赖 `macos-alias` 和 `fs-xattr` 的原生模块，安装依赖时应允许安装脚本执行。若曾使用 `--ignore-scripts`，出现缺少 `volume.node` 或 `xattr` 的错误，可在 macOS 上执行 `npm rebuild macos-alias fs-xattr` 后重试。

`make:mac` 使用完整应用包的 ad-hoc 签名，适合本机开发验证；它没有 Apple 公证，不能作为正式发行包，也不能据此保证系统通知已获得授权。开发态 `npm start` 仍运行 Electron 开发壳，不会变成已签名的正式应用。通知应使用安装后的应用实际测试，并检查系统授权及应用日志。

正式发行前，将 **Developer ID Application** 证书和私钥安装到构建机钥匙串，并通过 `xcrun notarytool store-credentials` 保存公证凭据。构建时只传证书名称和凭据配置名称，不把密码或私钥放进仓库：

```sh
export YKT_MAC_SIGN_IDENTITY='Developer ID Application: Your Name (TEAMID)'
export YKT_MAC_NOTARY_PROFILE='ykt-helper-notary'
npm run make:mac:release -- --arch arm64
# Intel 发行包另行构建：
npm run make:mac:release -- --arch x64
```

正式产物输出到 `desktop/out/macos/release/`，文件名形如 `Yuketang-Helper-v2.0.0-preview-macOS-arm64.dmg`。正式流程启用 Electron 默认的分进程权限配置及 Hardened Runtime，签名、公证任一步失败都会终止构建，不会降级成未签名发行物。签名完成后不修改应用包内容。签名及公证使用 [Electron Forge 官方流程](https://www.electronforge.io/guides/code-signing/code-signing-macos)。

运行桌面端后，可调用包内 CLI（无需另外安装 Node.js）：

```sh
"/Applications/雨课堂助手.app/Contents/Resources/ykt" status
```

macOS 包不提供 Portable 模式。打包只读取构建产物，不删除或迁移现有用户数据；开发壳与发行包可能使用不同的默认用户目录和钥匙串身份，首次使用发行包时应重新登录并配置模型，保留原开发环境数据。

## Windows 发行包

`desktop/` 是 Electron Forge 的完整应用目录。根目录脚本会先构建桌面端与单文件 CLI，再把运行文件同步到该目录并生成发行物：

```powershell
npm run make:win
npm run make:portable
```

在 Windows 上生成发行包时，Squirrel.Windows 安装器输出到 `desktop/out/windows/installer/`，文件名形如 `Yuketang-Helper-v2.0.0-preview-Windows-x64-Setup.exe`。便携 ZIP 输出到 `desktop/out/windows/portable/`，文件名形如 `Yuketang-Helper-v2.0.0-preview-Windows-x64-Portable.zip`。桌面文件名使用本次打包的目标架构。发行版本名由 `desktop/package.json` 的 `version` 和 `releaseChannel` 组成，当前为 `2.0.0-preview`。运行桌面端后，可通过应用根目录中的 `ykt.cmd` 执行 `status` 等 desktop-attached CLI 命令。Portable 会把 Cookie、缓存和应用数据写到可执行文件旁的 `ykt-helper-data`。

若当前网络无法访问 GitHub 的 Electron 分发地址，可在构建终端临时指定镜像后重试：

```powershell
$env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
npm run make:win
```
