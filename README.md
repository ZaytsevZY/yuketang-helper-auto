<p align="center">
  <a href="https://github.com/ZaytsevZY/yuketang-helper-auto/pulls">
    <img src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg" alt="PRs Welcome">
  </a>
  <a href="https://github.com/ZaytsevZY/yuketang-helper-auto/blob/main/LICENSE">
    <img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="license"/>
  </a>
  <a href="https://github.com/ZaytsevZY/yuketang-helper-auto/releases/tag/v2.0.0-preview">
    <img src="https://img.shields.io/badge/Desktop-2.0.0--preview-blue.svg" alt="桌面版 2.0.0-preview">
  </a>
  <a href="#简介">
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Android%20%7C%20Chrome%20%7C%20Edge-green.svg" alt="适配平台">
  </a>
</p>

![](./static/logo.png)

<html>
    <h1 align="center">
       雨课堂助手
    </h1>
    <h3 align="center">
       Yuketang Helper AI
    </h3>
</html>


## 简介

雨课堂助手是基于[原版雨课堂助手](https://github.com/hotwords123/yuketang-helper)开发的开源学习工具，提供课堂提醒、课件浏览和 AI 问答。项目采用 [MIT 许可证](./LICENSE)。

### 电脑版 · Windows / macOS

按系统和处理器选择 v2.0.0-preview 的下载包。Windows ZIP 解压后运行 `YuketangHelper.exe`。打开应用后选择雨课堂服务器并登录，再在「课堂」里选择课程，点击「连接所选课堂」。

- [Windows x64 安装版（EXE）](https://github.com/ZaytsevZY/yuketang-helper-auto/releases/download/v2.0.0-preview/Yuketang-Helper-v2.0.0-preview-Windows-x64-Setup.exe)
- [Windows x64 解压版（ZIP）](https://github.com/ZaytsevZY/yuketang-helper-auto/releases/download/v2.0.0-preview/Yuketang-Helper-v2.0.0-preview-Windows-x64-Archive.zip)
- [macOS Apple 芯片版（arm64，DMG）](https://github.com/ZaytsevZY/yuketang-helper-auto/releases/download/v2.0.0-preview/Yuketang-Helper-v2.0.0-preview-macOS-arm64.dmg)

[桌面版发行说明](https://github.com/ZaytsevZY/yuketang-helper-auto/releases/tag/v2.0.0-preview) · [桌面端文档](./ykt-helper-desktop/README.md)

<img src="./static/desktop/7.png" alt="电脑版的雨课堂登录页面和课堂列表" width="720">

### 手机版 · Android

适用于 Android 6.0 及以上。下载安装 APK 后打开应用，点击「打开雨课堂登录」。登录后回到「课堂」选课，就可以查看题目和课件。

[下载 Android v0.3.8 APK](https://github.com/ZaytsevZY/yuketang-helper-auto/releases/download/android-v0.3.8/Yuketang-Helper-v0.3.8-Android-universal-debug.apk) · [预发行说明](https://github.com/ZaytsevZY/yuketang-helper-auto/releases/tag/android-v0.3.8) · [手机版使用说明](./ykt-helper-android/README.md#使用) · [源码构建说明](./ykt-helper-android/README.md#构建与验证)

<img src="./static/android/problem-details.png" alt="Android 版课堂题目、课件页码和已提交的答案" width="300">

### 浏览器插件版 · Chrome / Edge

先安装 Tampermonkey（篡改猴），再安装雨课堂助手脚本。登录雨课堂并进入课堂后，从页面左下角打开助手工具栏。

[安装 Tampermonkey](https://www.tampermonkey.net/) · [一键安装脚本](https://update.greasyfork.org/scripts/531469/AI%E9%9B%A8%E8%AF%BE%E5%A0%82%E5%8A%A9%E6%89%8B.user.js) · [浏览器版安装说明](./README_origin.md#安装方法)

<img src="./static/ppt.png" alt="浏览器插件版在课堂页面左下角的工具栏" width="650">

使用 AI 问答前，请先[配置模型 API](#附录1-api-申请与配置)。

- 本项目供学习参考，请独立思考并遵守课程规则。
- 调用模型 API 可能产生费用。
- 本项目不会在线存储用户的个人信息或其他敏感信息。
- 当前源码支持标准、荷塘、长江和黄河雨课堂的课堂功能。桌面端在顶部选择服务器，Android 在「设置」中选择，浏览器脚本按访问的站点识别。桌面端的作业、考试和课程进度目前仅支持荷塘雨课堂。

## 从源码运行桌面端

- 安装 [Node.js](https://nodejs.org/en) 24.x 和 npm 11.x。

```sh
git clone https://github.com/ZaytsevZY/yuketang-helper-auto.git
cd yuketang-helper-auto/ykt-helper-desktop
npm ci --include=dev --include=optional
npm run build
npm start
```

## 源代码

|文件夹|适用平台|状态|
|---|---|---|
|`ykt-helper`|Edge/Chrome 浏览器|`1.21.5` 正在更新|
|`ykt-helper-desktop`|Windows/macOS 独立客户端（不包含编译后的软件）|`2.0.0-preview`正在更新|
|`ykt-helper-android`|Android 移动端|`0.3.8`，可从源码构建|


## 功能

![](./static/desktop/3.png)

![](./static/desktop/1.png)

![](./static/desktop/2.png)

![](./static/desktop/4.png)

![](./static/desktop/5.png)

![](./static/desktop/6.png)

![](./static/desktop/8.png)

1. **信息提醒** :bell: 
- 在发布新题目，考试开始，课程开始/结束等雨课堂事件发生事进行提醒
- 支持自定义提醒方式：弹窗，声音和通知
- 支持统计用户在雨课堂上的课程、作业和考试
- 支持自动进入正在上课的课堂

2. **查看课件和幻灯片** :receipt: 
- 支持在课程开始后提前查看课件/习题表，包括已经结束的课程
- 支持对课件进行批量化管理和PDF/图片格式下载
- 对课件进行了特殊缓存，能够缓解切换课件卡顿问题

3. **AI辅助学习** :robot: 
- 支持对课件内容进行文字识别、自定义语言翻译
- 支持对课件内容进行AI提问和多轮对话
- 支持对课堂习题内容进行提问和AI答题（有风险）
- 支持对作业和已结束的考试进行逐题AI解答
- 支持在一定时间内补交习题

4. **模拟和开发** :gear:
- 支持模拟 Chrome 浏览器行为
- 为开发者提供了模拟事件、网络实验室和诊断工具

5. **多账号管理**

点击桌面端顶部账号名可添加、改名、切换或移除本地账号。原有登录和配置保留在默认账号中。切换会重启桌面端，请先保存未完成的内容。详见[桌面端和 CLI 账号管理](./ykt-helper-desktop/README.md#多账号管理)及[独立 CLI 会话](./ykt-helper-desktop/docs/cli-assignments.md#独立账号管理)。

## AI 辅助开发

![](./static/desktop/9.png)

如果你有多余 token，需要使用 Codex/Claude Code 或者其他 agent 访问本项目，或者需要开发新功能，我们建议使用 ykt-cli。

```
# 你可以让 agent 将 ykt-cli 命令简写为 ykt []

# 状态与设置
npm run cli -- status
npm run cli -- settings get
'{ "autoAnswer": true }' | npm run cli -- settings update --from -
npm run cli -- settings reset

# 用户、课堂、课件、题目
npm run cli -- user get --environment standard --refresh
npm run cli -- lesson list --environment all --refresh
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

在源码构建版本中，推荐的使用方式形如：

```
npm run cli -- lesson list --environment all --refresh
npm run cli -- presentation list --lesson <lesson-id>
npm run cli -- slide read <slide-id> --lesson <lesson-id>
npm run cli -- answer propose <problem-id>
'["A"]' | npm run cli -- answer validate <problem-id> --from -
```

## 推荐项目

- 对于THU同学，我们推荐[OneTHU](https://github.com/smartThise/OneTHU)，本项目的大部分功能已经在该项目中内置；本项目可能对非荷塘雨课堂的其他服务器缺少支持，欢迎PR

- 项目灵感来自于：[雨课堂助手](https://github.com/hotwords123/yuketang-helper.git)，本项目兼容至`ykt-helper v1.5.1`。

- 项目兼容：[清华大学荷塘雨课堂助手-AI版](https://github.com/DragonAura/THU-Yuketang-Helper-AI)，但是不建议同时使用2种AI答题。

- 项目兼容：[雨课堂考试助手](https://github.com/soundstarrain/yuketang-assistant)，如果有考试测试需要，请移步该项目。我们不同意任何使用 LLM 的作弊行为。

---

## 附录1 API 申请与配置

1. 登录 [DeepSeek 开放平台](https://platform.deepseek.com/)，在 [API Keys](https://platform.deepseek.com/api_keys) 页面创建并复制密钥。
2. 在对应版本中打开下表列出的设置入口，粘贴 API Key 并填写接口地址。电脑版和 Android 版可以直接选择 DeepSeek 服务商。
3. 将文本模型设为 `deepseek-flash`。如果要用课件图片提问，也可以将图像模型设为 `deepseek-flash`。保存配置后，可用一条简短的提问确认连接。按需充值，费用见 [DeepSeek 官方价格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)。

|版本|设置入口|接口地址|
|---|---|---|
|电脑版|助手面板 → 模型 → 连接模型服务|`https://api.deepseek.com`|
|Android 手机版|配置 → DeepSeek → 启用当前配置|`https://api.deepseek.com`|
|浏览器插件版|课堂工具栏 → 设置 → 新增配置|`https://api.deepseek.com/chat/completions`|

[DeepSeek 官方 API 文档](https://api-docs.deepseek.com/zh-cn/)

三个版本的模型配置均使用 OpenAI 兼容接口。

也可以在以下平台申请 API Key。

|API提供商|url|购买KEY|
|---|---|---|
|硅基流动|https://api.siliconflow.cn/v1/chat/completions|[硅基流动](https://cloud.siliconflow.cn/me/models)|
|阿里云|https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions|[阿里云百炼](https://bailian.console.aliyun.com/)|
|并行科技|https://ai.paratera.com/v1/chat/completions|[清华](https://easycompute.cs.tsinghua.edu.cn/home) / [其他学校](https://ai.paratera.com/#/lms/api)|

可以在设置中管理所有 API key 和当前使用的 API key
