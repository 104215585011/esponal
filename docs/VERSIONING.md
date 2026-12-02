<!-- Timestamp: 2026-12-02 09:06 -->
# Esponal / LinguaMind 版本号与发版规范

> 适用于 Android 客户端（`C:\e`）与 GitHub Releases 移动端分发通道。从 `v1.0.41` 之后开始执行，已发布的旧版本不回退。

## 1. SemVer 版本号规则（`MAJOR.MINOR.PATCH[-prerelease]`）

| 变更类型 | 升级规则 | 示例 | 说明 |
|---|---|---|---|
| **MAJOR（大版本）** | `X+1.0.0` | `2.0.0` | 架构级改版、商业化/账号体系重大变更、不兼容旧客户端 |
| **MINOR（功能版）** | `X.Y+1.0` | `1.1.0`, `1.2.0` | 新增用户可感知的完整功能模块（如新语种、离线词库、大交互升级） |
| **PATCH（修复版）** | `X.Y.Z+1` | `1.0.42`, `1.1.1` | Bug 修复、崩溃修复、文案/样式微调、无新功能的体验打磨 |
| **内测版（管理员专属）** | `X.Y.Z-beta.N` / `X.Y.Z-rc.N` | `1.1.0-beta.1` → `1.1.0-beta.2` → `1.1.0` | 仅推送给管理员账号真机验收，普通用户完全不可见 |

**版本号大小顺序**（后端 `/api/mobile/app-version` 与客户端 `compareVersion` 严格遵循）：

```text
1.1.0  >  1.1.0-rc.1  >  1.1.0-beta.10  >  1.1.0-beta.2  >  1.1.0-beta.1  >  1.0.41
```

## 2. Android `versionCode` 规则

- 位于 `C:\e\app.json` 的 `expo.android.versionCode`，**每次发包（含内测包）必须严格递增**（Android 覆盖安装硬约束）。
- 建议从下一个功能版开始按规律编码，或每次发包 `+1`（当前 `1.0.41` 为 `59`，只要新包严格大于上一包即可；如需对应版本号可采用 `MAJOR*10000 + MINOR*100 + PATCH*10 + betaSeq`，例如 `1.1.0-beta.1` → `10101`，`1.1.0` → `10109`）。

## 3. 正式通道 vs 管理员内测通道

| 通道 | GitHub Release 标记 | Tag 约定 | 资产文件名 | 谁能收到 App 内更新弹窗 |
|---|---|---|---|---|
| **正式版（`stable`）** | `prerelease: false` | `mobile-v1.1.0` | `esponal-v1.1.0.apk` | **所有用户**（含未登录） |
| **内测版（`beta`）** | `prerelease: true` | `mobile-v1.1.0-beta.1` | `esponal-v1.1.0-beta.1.apk` | **仅管理员账号**（`easternwang123@gmail.com`） |

### 内测 → 转正标准流程

1. 开发新功能时，不急着发正式包，先攒齐一个完整功能或一组关联改动；
2. 需要真机测试时，在 `C:\e\app.json` 写 `version: "1.1.0-beta.1"`、`versionCode` 递增，推送 `mobile` 分支构建 APK；
3. 创建 GitHub Release：Tag `mobile-v1.1.0-beta.1`，**勾选 `prerelease: true`**，上传 `esponal-v1.1.0-beta.1.apk`；
4. 管理员在手机上打开 App（登录管理员账号）自动收到「管理员内测版」更新弹窗，一键覆盖安装验收；此时所有普通用户仍看到上一正式版（如 `1.0.41`），不会被频繁打扰；
5. 验收发现问题 → 发 `1.1.0-beta.2` 继续内测；
6. 验收通过 → 改 `version: "1.1.0"`、`versionCode` 递增，发布正式 Release `mobile-v1.1.0`（`prerelease: false`），向全体用户推送升级。

## 4. 发版纪律

- **避免碎包**：多个连续小体验优化攒在同一批次内测并一次性转正，不要每个小提交都发正式 Release。
- **不跳过校验**：发版前必须执行 `npx tsc --noEmit`、验证 APK 直链 `HTTP 200`、验证 `/api/mobile/app-version` 返回值（正式版验证匿名请求返回目标版本；内测版验证匿名请求仍停留在上一正式版、管理员请求返回内测版）。
