# LinguaMind 前端改版 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal**　用户能一次点击继续、就地查词、稍后回到同一句，第二天可自愿试听另一段。

**Architecture**　复用已有入口、共享控件、服务端排序和账号权限。先把单端布局和数据选择拆开验证，再连接现有页面。仅在有效记录支持时提供精确续播。不统一重写组件库，不迁移数据，不随改版增加转写、推送、埋点或付费调用。

**Tech Stack**　Android 使用 Expo Router、React Native 与 Reanimated，Web 使用 Next.js App Router、Tailwind、TypeScript，扩展沿用原生 HTML 和 JS。服务端回归用 Node test runner。

2026-12-21 14:34 · UI-001 提案 v1.0。各项均为待办。其他 AI 没有上述技能时直接按下列步骤与项目角色要求逐项执行。未授权发布。参见 [总览和提示词](../../linguamind-ui/README.md)。

---

## 拿一个编号开始

- A 在 `C:/e`，W 在 `C:/Users/wang/esponal`，X 在 Web 仓库下的 `extension`。下列编号为交接用的小任务名。实施前由项目负责人对上真实 ticket，核对 `AGENTS.md`、对应角色、进展、在办项、交接、[禁区](../../UI-DESIGN-CONSTRAINTS.md) 和 Gemini1 的设计票。本文不自动批准开工、合并或上线。
- **第一次只做 P1-A**。可用时间有限时下一步选 P2-A1 → P3-A1 → P3-A2。对应网页任务可由另一位 AI 分开进行。P4、P5 各自复用 P3 的来源约定。P7 依赖稳定的音频播放。P8 依赖真实来源、快练和续读，默认关闭。
- **一次一个方框**。若同一方框列了多个功能，就按一个目标页或一个共享组件拆成多次。不要把本表当作一次全站重构请求。

### 每个方框共用的工作步骤

- [ ] 记录分支、提交、时间和 `git status --short`，只读相关页面、直接依赖与正式设计稿。列出「现状 / 改动 / 维持不变 / 缺数据时」四项。先查已实现的部分，避免覆盖并行开发。
- [ ] 用下面的验收例复现，记录改前画面。涉及逻辑时先写会失败的用例，验证失败源于行为差异。纯视觉先量对比度和实际点击区域。发现现状已满足时只补证据。
- [ ] 实现本条最小差异，优先在现有元素调整。没有数据时执行明示的降级。不要顺便改接口、权限、收费或添加依赖。新增行为可回到原路径，保留用户本地数据。
- [ ] 执行对应回归和该端类型检查，用相同设备、账号状态和素材重拍。测试与实际操作分开记录。未通过不提交，未实测不写已验证。按仓库指令更新证据与交接，仅明确授权后提交和发布。

## P1　先把字和按钮做对

参见 [01 视觉规范](../../linguamind-ui/01-style.md)、[02 Android](../../linguamind-ui/02-android.md)、[04 Web](../../linguamind-ui/04-web.md)。

- [ ] **P1-A**　只动 `app/lectura/[slug].tsx` 的纸张前景与按钮配色。在第 4 段分别测白、暖、夜下的普通、选中、朗读中、禁用、译文和链接。三纸的实际字色分别按 01 第 2 节取值，先测暖纸上的 modePillText。切一次纸、切回来，阅读位置与音频不重置。
- [ ] **P1-A2**　按单个组件依次检查 `app/(tabs)/index.tsx` 的 heroPrimaryText 与同组图标、`src/components/LookupSheet.tsx`、`app/(tabs)/review.tsx` 的实心亮绿按钮。仅修不达标组合。同屏截图验证白字没有被全局替换。
- [ ] **P1-A3**　检查 `app/_layout.tsx`、`app/(tabs)/_layout.tsx` 与 `app/+not-found.tsx`。只补底部占位、栏名、返回与安全区。最后一项在小窗和键盘上方可点，全局媒体只挂一份。静态外壳 `app/+html.tsx` 无需求不动。
- [ ] **P1-W**　先用 `src/app/globals.css`、`tailwind.config.ts` 和 `src/app/layout.tsx` 查现有变量。选一个实际失效的控件修复，复测一个内容页和一个表单。浅、暗、跟随系统直接刷新无闪白，Tab 键有可见焦点，按钮普通字达到 4.5:1。通过后按控件逐个推广。

## P2　一个明确的首页行动

以 [03 续学约定](../../linguamind-ui/03-flows.md) 的表格为准。候选比较可各端独立写成纯函数，不跨仓互相 import。

- [ ] **P2-A1**　从 `app/(tabs)/index.tsx`、`src/lib/watchProgress.ts` 找到取第一条历史及断点来源。仅替换主卡选择与落点。测试 7 秒排除、8 秒纳入、92% 排除、完读排除、后到的旧语言响应排除。兼有视频 02:16 和更新的阅读 p=3 时，应点到第 4 段，卡下不重复。若旧缓存归属不明，走可靠服务端记录或不显示继续。
- [ ] **P2-A2**　同一首页按主卡、快练或听力、最近、工具、统计排序。快练尚未接通时用「查看复习」。检查首次使用、无分段内容的语言、单接口失败三种落点。听力直达留给 P4-A3。
- [ ] **P2-W1**　`src/app/page.tsx`、`src/app/components/web/HomeHero.tsx`、同目录 `ContinueLearning.tsx`。合并重复首页，按 03 区分真实断点和收词时间。游客走公开首课，已登录无断点时按快练和当前语言材料降级。用同一人不同历史刷新，检查首屏仅一个主按钮且点击落点正确。
- [ ] **P2-W2**　`src/app/components/web/SiteHeader.tsx`、`SiteNav.tsx`、`MobileNav.tsx` 和 `src/app/components/shell/`。逐一确认手机底栏、二级页返回、平板菜单与桌面工具。直接开本机阅读和管理页也有正确返回。核实 `src/app/home/page.tsx` 的旧流量与重定向后再单独决策是否合并，未批准保留原路由。

## P3　昨天收藏的词可以找回来

- [ ] **P3-A1**　`app/watch/[videoId].tsx` → `src/components/LookupSheet.tsx`。点词时保留该行语境、开始秒和播放状态。在 136 秒回查 42 秒字幕，保存请求携带 42。关面板后回到原滚动行，手动暂停的播放器不启动。首句 0 秒是合法新值，老记录回退按 03。
- [ ] **P3-W1**　`src/app/watch/WatchClient.tsx`、`src/app/watch/LookupCard.tsx`。同步 P3-A1 同一用例。短文与导入音频共用查词也验，关掉卡片后焦点回原词。保存失败保留本次选择。
- [ ] **P3-A2**　`app/(tabs)/review.tsx` 接入 `/review?tab=queue&start=quick5` 后再接 `app/(tabs)/index.tsx`。先测试三张、零张、重复聚焦和已有活动队列。一次点击只开一轮，显式评分一次只提交一次。首页将真实可练数量写入按钮。
- [ ] **P3-W2**　`src/app/review/page.tsx`、`src/app/vocab/review/ReviewClient.tsx`，最后接首页。页面 `/vocab/review?start=quick5` 一次性消费，接口 `mode=quick5` 保留。普通访问仍选模式，切德语后不混入西语起步词。揭晓、播放、返回均不写评分。
- [ ] **P3-A3 / P3-W3**　每次只做一端。安卓改 `src/components/VocabListPanel.tsx` 或 `PhrasesListPanel.tsx`，Web 改 `src/app/vocab/VocabDashboard.tsx`、`CorpusMobile.tsx` 或 `src/app/components/vocab/VocabAccordion.tsx`。以「搜词 → 展开 → 原句 → 返回」验收搜索词、位置和展开状态。精准回放尚无法隔离时留在文本。

## P4　让视频、播客和分段盲听各自顺手

- [ ] **P4-A1 / P4-W1**　安卓 `app/(tabs)/watch.tsx` 与 `app/search.tsx`，网页 `src/app/watch/WatchHomeDiscovery.tsx` 与 `src/app/search/page.tsx`。沿用混合推荐和现有筛选。校验从筛选列表第三屏点入再返回、清空筛选、搜索响应乱序。列表不换批，无字幕信息时不贴保证标签。
- [ ] **P4-A2 / P4-W2**　安卓 `app/watch/[videoId].tsx`，网页 `src/app/watch/WatchClient.tsx` 与 `WatchMobileLayout.tsx`。先做手动滚动暂停跟随，再做回到当前句。无字幕、视频失败分开恢复。切横屏、移动断点及关闭查词都不重建播放器，不丢讲义入口。
- [ ] **P4-A3**　`app/listening/index.tsx`、`app/listening/[slug].tsx`。普通入口仍到播客，明确盲听入口才直达有效分段。下一段重新隐藏原文和无障碍答案。没有可用分段时文案与入口一起退回播客。
- [ ] **P4-A4 / P4-W4**　播客 `app/listening/podcast.tsx` 和导入音频 `app/import/audio.tsx` 各做一次，Web 对应 `src/app/import/[id]/AudioIntensivePlayer.tsx`。分别检查无时间轴、部分字幕就绪、转写失败、后台再回来。用户只听时不触发转写，简介永远不用作同步字幕。

## P5　读完这一段，找得到下一段

- [ ] **P5-A1 / P5-W1**　`app/(tabs)/lectura.tsx` 或 `src/app/lectura/LecturaDiscoveryClient.tsx`。先放续读，再放筛选和内容。测试一条来源失败、已完读、列表空与语言切换。其他有效来源能继续读。
- [ ] **P5-A2 / P5-W2**　`app/lectura/[slug].tsx` 或 `src/app/lectura/LecturaReader.tsx`、`ReadingDock.tsx`。普通续读恢复段号，显式 p=3 定位第 4 段。放大字号、展开译文、查词和返回不跳段。只在主动确认后算完读。另测旧分享链接与无效段号。
- [ ] **P5-A3 / P5-W3**　安卓 `app/imports.tsx`、`src/components/ImportShelfPanel.tsx`，Web `src/app/import/UnifiedImportClient.tsx`、`library/UnifiedFolderBookshelf.tsx`。选择前明确保存位置，选后说明结果。取消导入、失去权限、离线、切账号、移除云端各验一次。默认不上传本地文件。
- [ ] **P5-A4 / P5-W4**　安卓 `app/import/[id].tsx` 和 `app/downloads.tsx`，Web `src/app/import/[id]/ImportReaderClient.tsx` 和 `src/app/import/local/[id]/LocalImportViewerClient.tsx`。按单页分开。PDF 无文字、章节恢复、重选文件、讲义生成失败都要有出口。检查「移除记录」「删除本地」「删除云端」是否按真实能力准确命名。

## P6　工具和账户分组，不增加层级

准确路由见 02、04 对应 P6。优先复用现有返回方式。每项按页面或一对列表与详情单独交付。

- [ ] **P6-A1 / P6-W1**　安卓 `app/phonics.tsx`、`app/grammar/`，网页 `src/app/learn/`、`phonics/`、`grammar/`、`dissect/`。逐个模块用「一个例句 → 查看解释 → 返回」走查。发音不叠音，难表能横滑，未开通语种不显示空目录。
- [ ] **P6-A2 / P6-W2**　安卓 `app/talk/`，网页 `src/app/talk/`。按语种优先现有会话。用真实会话参数恢复，拒绝录音可打字，额度不足保留草稿，失败不会自动二次扣费。
- [ ] **P6-A3 / P6-W3**　安卓 `app/sign-in.tsx`、`app/(tabs)/me.tsx`、`app/settings.tsx`，网页 `src/app/auth/`、`me/`、`settings/`。逐项检查登录回跳、各设置直达、取消退出。不把退出或管理员入口藏进发音。退出后清旧账号内容。
- [ ] **P6-A4 / P6-W4**　安卓 `app/credits.tsx`、`src/components/AdminSettings.tsx`，网页 `src/app/account/credits/`、`membership/`、`admin/AdminDashboard.tsx`。余额与用量的单位、周期、更新时间和估算标记只取真实数据。测试普通用户无入口、管理员取消零写入、失败无假成功。只用测试账号及模拟响应，不碰真实用户余额和权限。
- [ ] **P6-W5 / P6-X**　`src/app/global-error.tsx`、`src/app/offline/page.tsx`、`src/app/extension/page.tsx` 和 `extension/popup.html`、`popup.js`、`content.js`。分别检查恢复、安装说明、弹窗字幕开关、宿主站点全屏返回。旧 `design-preview` 保持隔离。

## P7 与 P8　可分别撤下的实验

- [ ] **P7-A**　先在 `src/components/LuminousEffects.tsx` 实现 [05](../../linguamind-ui/05-motion.md) 的波形与静态退路，只有 `app/import/audio.tsx` 启用。录制静止、播放、暂停、重听、离屏和系统减少动效，记录 60 秒开关对照。未达性能目标切回原版。
- [ ] **P7-W**　只在 `src/app/import/[id]/AudioIntensivePlayer.tsx` 试一处。测试切后台停止绘制、缩放无模糊、卸载无残余循环，关闭时仍可拖动、查词、循环。
- [ ] **P8-A / P8-W**　只选一端。分别从 `app/(tabs)/index.tsx` 或 `src/app/components/web/HomeHero.tsx` 下方入口试点。用 03 所列第 1 段收词，第 4 段听音。用模拟本地时钟测试当日、次日、隔日、切账号与无来源。次数上限一条，可跳过，未命中不占位，不评分。观察一周再决定是否扩词。

## 回归和交接

在 Web 根目录执行适用的行。下列已有回归只覆盖部分行为，不能替代新增用例或真机录屏。新增逻辑优先随同模块已有测试，先验证旧代码能复现问题。通过标准为相关用例全绿，没有新增错误。项目全量基线若失败，记录用例名和环境原因，单独交给 QA 核对。

```powershell
# P1、P2
node --test tests/ui_refactor_qa_fix.test.mjs tests/mobile002.test.mjs
# P3
node --test tests/vocab-learning.test.mjs tests/vocab-ui.test.mjs tests/corpus001-ui.test.mjs
# P4
node --test tests/video-pool-logic.test.mjs tests/watch009.test.mjs tests/import-audio.test.mjs
# P5、P8
node --test tests/lectura-catalog.test.mjs tests/import034.test.mjs tests/mobile-v1017-fixes.test.mjs
# P6，按已改模块选择
node --test tests/auth001.test.mjs tests/admin-controls.test.mjs tests/credits-fe001.test.mjs
node --test tests/talk007-voice.test.mjs tests/extension.test.mjs
# Web 发布前按仓库流程，在有权限的测试环境执行
npm run lint:encoding
npm test
npm run build
# Android 在 C:/e 下单独执行，随后用项目现有开发包验收
Set-Location -LiteralPath C:/e
.\node_modules\.bin\tsc.cmd --noEmit
```

| 范围 | 最小验收证据 |
|---|---|
| 共通 | 同账号、同材料、改前与改后，正常和失败各一组。样例信息脱敏。切西语与德语、断网恢复、较长标题。未接通语种不加假入口 |
| 安卓 | 360 宽和一台常规真机，130% 字体、手势与三键，键盘、小窗、减少动态效果。音频还要测息屏、耳机打断及返回 |
| Web | 窄屏 320、390，断点 767/768、1023/1024，桌面 1280 或 1440。明暗主题、键盘、触摸、200% 缩放。只测受影响的布局 |
| 角色 | 公开页测游客和登录回跳，资料页测普通用户和切账号，管理员页额外测越权直达与取消。禁止拿生产数据做演示 |
| P7/P8 | 除截图外提供短录屏和开关关闭证据。动画记录设备与帧率，实验记录符合条件的样本数、实际操作与未回答数 |

**最后交给下一位 AI 的一条记录**　写清任务号、分支与版本、修改文件、已验证路径、命令和结果、截图位置、没测什么、回退办法、下一项。交接到 `session-handoff.md` 并按项目要求同步 `feature_list.json` 与 `claude-progress.md`。只把真实证据写进已验证，保留 QA 和视觉评审。回退只撤本任务的差异，不删除用户断点、既有文件或其他人的改动。发布另按 [版本规范](../../VERSIONING.md) 及用户授权执行。
