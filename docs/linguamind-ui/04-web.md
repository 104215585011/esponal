# 04 · Web 全站改版执行图

记录时间 2026-12-21 14:24 · 本机 Web 工作树 · 34 个 `page.tsx`，含兼容页与设计原型。以下为设计交接，组件名、现有路径和现状用于定位，改法与验收均待执行。每次只取本次批号对应的段落，先复查涉及的页面、组件和对应设计票。

## P1　先让内容在两种主题都能读

`src/app/layout.tsx` 保留现有字体、`color-theme` 首屏初始化、服务工作线程和单例 `AppShell`。从 `src/app/globals.css` 和现有主题变量向下修，优先查写死的白底、浅灰小字、暗色下的深文字以及半透明叠层。正文、导航和查词卡分别检查浅色与暗色，直接刷新深链也应有正确底色。

同页只挂一个真正的播放器、焦点弹层或动画。桌面与窄屏尽量调整布局顺序，避免用两份隐藏的组件重复取数、播放、计费。长西语标题可折行，正文与字幕不截断。鼠标悬停提供的动作在键盘与触屏上也要可达。加载占位和最终内容同宽同高，局部失败保留其余内容。

## P2　导航和首页

- **桌面**　`src/app/components/web/SiteHeader.tsx` 与 `SiteNav.tsx` 保留 64px 吸顶导航。首页、字母、视频、课程、阅读、对话、语法仍在学习区，拆解、语料库归工具区。视频实际指向 `/watch`，`/search` 也高亮视频。保留搜索、导入、倍速、主题、积分和头像入口。768–1023px 沿用收合导航，把宽屏隐藏的关键操作收进现有菜单。1024px 起先压缩搜索框，再收合工具，检查右端头像完整可点。
- **移动网页**　沿用 `src/app/components/shell/AppShell.tsx`、`routes.ts` 和 `useShellBack`。小于 768px 的五个底栏项依次为 `/`、`/watch`、`/lectura`、`/review`、`/me`。二级页只留返回顶栏，`/watch?v=…` 进入沉浸，`/auth/*`、`/offline` 无壳。沿用 `body[data-shell]` 的 52px 顶栏和底部安全区，清点各页重复留白。导入面板先关闭再返回，列表恢复原滚动位置。补登记本地阅读和管理页，直接打开时分别退回阅读和我的。

| 页面文件与现状 | 改法 |
|---|---|
| `src/app/page.tsx`　两个断点各渲染一份 `HomeHero`，`ContinueLearning` 在下方 | 合并为一份。左侧展示上次材料标题、一句原文或段落位置、一个主按钮。右侧放快速复习入口，下方再放学习路径和统计。窄屏按主按钮、快速复习、路径的顺序排，首屏无需横滑选任务。 |
| `src/app/home/page.tsx`　旧仪表盘 | `routes.ts` 注释提到重定向，但当前文件仍独立渲染。检查部署端规则后，建议旧链接在服务端统一转到 `/`，保留合法查询参数，避免维护两份推荐逻辑。 |

**主按钮取值顺序**

1. 已登录时，在当前账号、适用语种内，按可靠的最近活动时间选择可打开且未完成的材料。视频有真实有效的 `position` 才传 `/watch?v=…&t=秒数`，短文用 `/lectura/[slug]?p=段落索引`。先验证来源、权限和位置，失效时顺延。
2. `src/lib/continueLearning.ts` 取到的是收词场景。仅有视频例句时间戳时写「重听收藏的这句」，课程写「回到这节课」。`/api/watch/history` 的位置可能为空。首页现有已读数按记录计数，改展示「已读」前须只计 `completed=true`。
3. 无合格断点且快练有卡时优先「复习 N 张」，此时不再重复放右栏入口。两者都没有的已登录西语用户可直达 `/lectura/la-tortuga-y-la-liebre`，游客用公开的 `/learn/foundation/day-1`。游客点受保护的字母页会先登录。其他语种只选已有对应内容，无匹配时给可用入口。加载失败给重试，避免把失败判成新用户。

**验收**　分别以游客、无记录、仅收词、有进度、内容失效账号刷新首页。主按钮文案与真正落点一致。旧链接、登录回跳、浏览器后退都不会进入循环。

## P3　查词与复习

| 页面文件与现状 | 改法 |
|---|---|
| `src/app/review/page.tsx`　移动网页复习入口 | 首页和此处共用快速复习入口，保留完整队列和语料库两条去路。以实际可练数写「复习 3 张」，无可练词时引导阅读或查看可用起步词。 |
| `src/app/vocab/page.tsx`　`VocabDashboard`、`CorpusMobile` | 先显示搜索与筛选，再列词形、短释义和来源。`VocabAccordion` 展开后看原句并回原视频。窄屏工具折叠，返回保留搜索、展开项和位置。来源失效仍展示已保存的原句。 |
| `src/app/vocab/review/page.tsx`　`ReviewClient` | 普通访问保留快速、最近、到期与起步词。练习时突出原句和揭晓按钮，揭晓后显示释义、声音与四档评分，界面文案用「忘了／费劲／记得／很熟」。保留评分值、队列规则和结束后的口语入口。 |

**新增页面参数**　`/vocab/review?start=quick5`。现有 API 支持队列，页面仍需接参。只接受白名单值，概览成功且 `counts.quick5 > 0` 时调用现有 `startSession("quick5")` 一次，消费后替换当前历史项移除该参数。并发返回空队列时回到说明和其他入口。网络失败可重试，未评分不写复习结果。保留 `recent` 与 `due` 各自的揭晓逻辑，起步词当前固定 `es`。

**共用查词**　从 `src/app/watch/LookupCard.tsx` 入手。短文用 `LookupCardStack`，导入音频直接用 `LookupCard`，两种都要验证。宽屏贴词定位并避开边界，窄屏靠下显示，原词始终可见。有短语时允许在词和词组间切换，保存中锁定，成功原位显示「已加入词库」，失败保留原句重试。关闭后焦点回原词，播放仅在查词触发暂停且用户未另行操作时恢复。

**验收**　验证空队列、不足五张、重复点击、提交失败和返回。若加快捷键，空格揭晓、数字 1–4 评分仅在对应阶段生效，输入框、按钮、弹层、按键连发与提交中不拦截。

## P4　视频、搜索与听力

| 页面文件与现状 | 改法 |
|---|---|
| `src/app/watch/page.tsx`　无 `v` 是 `WatchHomeDiscovery` | 保留 `OpenVideoInput` 和 `lang/level/channel`。首行突出继续看或一条可用推荐，下接筛选和视频列表。封面角落放时长，标题下只放已知难度、来源等。空结果提供清除筛选，未知字幕状态不承诺有字幕。 |
| 同一文件带 `v` 是 `WatchClient` | 桌面左侧视频，右侧可独立滚动的字幕。突出当前句，译文降一级，相关推荐下移。手动滚动后暂停自动跟随，显示「回到当前句」。窄屏沿用 `WatchMobileLayout`，播放器在上，字幕在下，退出沉浸回到原列表。 |
| `src/app/search/page.tsx`　`VideoCard` | 与发现页统一卡片。保留 `q/order/region/page/fresh`，换关键词重置分页，看片后返回保留结果。搜索失败、无结果、配额不足按真实响应区分。 |

`src/app/watch/loading.tsx` 与播放页对齐。切换侧栏、点词或字幕重试不能重建播放器。无字幕保留视频，嵌入失败提供重试和原站入口，视频简介不得作为字幕。当前无独立 `/listening` 网页，导入音频沿用下面的精听播放器。

**验收**　带 `t` 深链进入后，依次手滚字幕、回到当前句、查词、关闭、后退。检查时间、原始暂停状态、筛选及滚动位置。

## P5　阅读和导入

| 页面文件与现状 | 改法 |
|---|---|
| `src/app/lectura/page.tsx`　`LecturaDiscoveryClient` | 首行继续读，右侧保留导入书架，下面分开精选和外部来源。用标题、一行真实摘句、难度帮助选文。服务端初始语言为 `es`，切语言前先核对内容返回，避免错标。 |
| `src/app/lectura/[slug]/page.tsx`　`LecturaReader` | 桌面居中单栏纸张，宽度建议 62–70ch。段落间留白，字号与查词方式留给 `ReadingPreferences`。`ReadingDock` 和窄屏操作条让开查词卡。保留句段朗读、短语、标记已读和下一篇。`p` 从 0 起，合法参数优先，然后恢复 `lastParagraphIndex`。 |
| `src/app/import/page.tsx`　`UnifiedImportClient` | 先展示现有可选来源和保存位置，再展示选取、处理和结果。选择前讲清文件留在哪里，涉及上传或转写时说明发送范围。失败保留可重试项。 |
| `src/app/import/library/page.tsx`　`UnifiedFolderBookshelf`、`AudioAlbumShelf` | 标题旁标来源，保留目录层级与专辑。桌面按名称、类型和可用进度对齐，手机保留两行。删除放次级菜单，`ImportDeleteButton` 确认时说明影响范围。 |
| `src/app/import/[id]/page.tsx`　账号内资料 | 文字沿用 `ImportReaderClient` 的正文和查词能力，音频用 `AudioIntensivePlayer`，把播放、逐句和速度控制靠近当前句。保留所有权校验与无权限时的 404。 |
| `src/app/import/local/[id]/page.tsx`　`LocalImportViewerClient` | 直说「本机文件」。区分找不到文件、授权失效与当前浏览器不支持，只提供实际可执行的重新选择或回书架。保留 `userId/localId` 隔离，无自动上传。 |

**验收**　打开 `/lectura/la-tortuga-y-la-liebre?p=3` 应定位第 4 段。切字号、查词、朗读、返回，未主动完成时仍能续读。另测本地文件失联、切账号和音频播放时展开查词。

## P6　课程、工具和对话

| 页面文件 | 改法与保留项 |
|---|---|
| `src/app/learn/page.tsx` | 路线按阶段纵向排列。每阶段给一个可进入的课名和学习目标，缺记录时不画完成率。 |
| `src/app/learn/foundation/page.tsx` | 七天骨架词目录用短列表，每行一天、一组词、一个例句，保留 `day-N` 链接。 |
| `src/app/learn/foundation/[day]/page.tsx` | 每天先放一组例句，解释和扩展在下方，保留 `SpanishText` 与目录返回。 |
| `src/app/learn/phase-1/page.tsx` | 发音规则与词表分节，声音按钮纵向对齐，播放下一条时停止上一条。 |
| `src/app/learn/[slug]/page.tsx` | 单元沿用阅读栏宽，例句旁保留 `AudioButton`，文末明确上一课与下一课。 |
| `src/app/phonics/page.tsx` | `AlphabetGrid` 显示当前发音字母，`PhonicsIntro` 和 `PhonicsProsody` 分节，选字母不移动整个网格。 |
| `src/app/grammar/page.tsx` | 按现有主题组排列，保留 `GrammarTopicSelect`，窄屏折叠长目录。 |
| `src/app/grammar/[slug]/page.tsx` | 首屏放规则与示例，例外下移。保留原文交互和回主题入口。 |
| `src/app/dissect/page.tsx` | `DissectorClient` 保留输入。提交后就近显示结构和解释，窄屏上下排，用文字标明成分，失败保留原文。 |
| `src/app/talk/page.tsx` | 角色卡优先说明语言和可练场景，保留真实角色入口，避免重复介绍。 |
| `src/app/talk/[characterId]/page.tsx` | `TalkCharacterShell` 沿用 `session` 恢复。对话记录占主体，输入框随软键盘上移。明显区分录音、等待、播放和失败，失败后保留可重发内容。 |

**验收**　临界宽度下课程顺序不乱，未知课节和角色维持 404。回到指定会话不新建重复会话，拒绝麦克风后仍能使用已有文字交互。

## P6　账户、管理与边界页面

| 页面文件 | 改法与保留项 |
|---|---|
| `src/app/auth/sign-in/page.tsx`、`src/app/auth/sign-up/page.tsx` | 单列表单，错误贴字段，显式提交中。保留 `src/middleware.ts` 和登录页 `safeCallbackUrl`，表单切换时接续合法站内回跳地址。 |
| `src/app/me/page.tsx` | 按资料、学习资源、会员与积分、设置分组。退出独立放末尾，游客展示登录，管理入口仅对已验证管理员显示。 |
| `src/app/settings/page.tsx` | `SettingsClient` 的主题和播放偏好分组。语料库、导入库、积分、扩展归快捷链接，避免收进发音设置。 |
| `src/app/account/credits/page.tsx` | 余额与额度先显示，`CreditHistoryClient` 的明细保留时间、原因、增减方向，未知额度显示待获取。 |
| `src/app/membership/page.tsx` | 沿用 `MembershipTabs` 展示实际权益与可用操作，无可用购买能力时不增加付款入口。 |
| `src/app/admin/page.tsx` | `AdminDashboard` 将用量查询与用户调整分区。写入前显示目标和变化，提交中防重复，成功后刷新。保留 `findAdminUser`，非管理员仍返回 404。 |
| `src/app/extension/page.tsx` | 下载、安装步骤、试用视频、常见问题顺排，保留原压缩包地址。手机说明在电脑安装。 |
| `src/app/offline/page.tsx` | 离线提示和重试不依赖在线资源。恢复后回到原页面，无有效来源再回首页。 |
| `src/app/design-preview/page.tsx` | 孤立的旧版视觉原型，保留供对照，不加入生产导航，避免把示例数据带入首页。 |

**验收**　游客打开带参数视频后登录，返回同一视频位置。普通账号直达管理页仍受限，管理员调整失败时不提前改余额。离线页无重复顶栏。

## P6　外壳补漏和浏览器扩展

- `src/app/global-error.tsx` 是脱离正常布局的兜底页。保留错误上报与 reset，文案说明如何恢复，按钮沿用高对比组合，不把错误对象、用户原文或凭据展示给用户。让断网重试页和渲染出错页能区分。校验键盘可点及重试后的恢复路径。
- `src/app/components/web/MobileNav.tsx` 与 `src/app/components/shell/AppShell.tsx` 先核实实际挂载关系。小屏只有一个主导航，登出、返回、横屏和 767 → 768 宽变化都不能遗失可达入口。菜单打开时锁定背景焦点，关闭后还给触发按钮。
- `extension/popup.html`、`extension/popup.js` 沿用现有尺寸和 recentHarvest、toggleChinese、openApp。先显示当前字幕状态，再给「隐藏中文翻译」或「显示中文翻译」，最后是「打开网页版」。最近记录区无记录就收起，不在不支持的页面显示成功。切换后重新打开弹窗，状态与视频页一致。
- `extension/content.js` 在原站只处理扩展自己的字幕、划词和查词框。避免污染宿主页样式或劫持输入和快捷键。全屏、退出全屏、切视频和关闭面板后检查字幕不重复，原播放状态可恢复。沿用现有权限、数据范围和登录入口，扩展安装引导页不能误作插件弹窗。回归 `tests/extension.test.mjs`，另用浏览器加载本地扩展实测。

## P7 与 P8　最后验证动效与回访

首页沿用静态背景，大水波只放在导入音频主播放区。输入、正文、字幕、管理表格保持静止。切到后台或开启减少动态效果时停止绘制，关闭动画仍能完成同一任务。回访先用真实材料小范围验证，例如上述短文第 1 和第 4 段均有 `despacio`，按 [跨端约定](03-flows.md) 在次日主动听另一段，先验证能否准确回到保存的原句。没有来源位置就退回材料，不能根据浏览次数宣称已掌握。
