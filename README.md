# DSH 插件分享包

给 **DeepSeek Harness（DSH）桌面版** 用的 7 个小插件。不用懂代码，下载、解压、点几下就能装。当前版本适配 **DSH 0.3.0-rc.1**。

## 下载

| 平台 | 发行版（推荐，直接下 zip） | 源码 |
|---|---|---|
| **GitHub** | [DSH-plugins-v1.4.0.zip](https://github.com/abcrabbit/dsh-plugins/releases/download/v1.4.0/DSH-plugins-v1.4.0.zip) | [仓库](https://github.com/abcrabbit/dsh-plugins) |
| **Gitee** | [DSH插件包-v1.4.0.zip](https://gitee.com/bcrabbit/dsh-plugins/releases/download/v1.4.0/DSH%E6%8F%92%E4%BB%B6%E5%8C%85-v1.4.0.zip) | [仓库](https://gitee.com/bcrabbit/dsh-plugins) |

也可以用页面上的 **Code → Download ZIP** 拿源码包，效果一样。

解压后应该看到 `plugins`、`setup`、`安装说明.md`。

## 安装（3 分钟）

1. 解压到固定位置，比如 `D:\DSH-插件`
2. 打开 DSH → **设置 → 插件 → 添加插件 → 本地目录**
3. 逐个选 `plugins\` 里的文件夹
4. 只有 `preview-popout` 要额外一步：右键 `setup\build-native.ps1` → 使用 PowerShell 运行，然后再装它
5. 重启 DSH

详细说明见 [安装说明.md](安装说明.md)。

## 插件列表

| 插件 | 作用 | Windows | macOS |
|---|---|---|---|
| `screenshot-insert` | 截屏标注插入：输入框截图标注，确认后插入 | ✅ | ✅（需屏幕录制权限） |
| `prompt-enhance` | 提示词增强 | ✅ | ✅ |
| `deliverable-hover-menu` | 交付物悬浮菜单 | ✅ | ✅ |
| `deliverable-link-route` | 交付物链接操作（宿主端） | ✅ | ✅ |
| `session-delete-v3` | 会话删除队列 | ✅ | ✅ |
| `deepseek-usage` | 余额与用量：Token 消耗 + 多平台余额 | ✅ | ✅ |
| `preview-popout` | 预览独立窗口：标签拖出独立窗口 | ✅ | ❌ 原生壳是 Windows exe |

## 兼容性

- 适配 DSH **0.3.0-rc.1**（插件声明 `engines.dsh: ^0.3.0-rc.1`）；0.2.2 及更早版本请使用 v1.3.2
- 插件源码不含任何个人数据、凭据或业务内容
- 自用分享，不保证长期维护

## 更新

- 普通人：重新下载 ZIP，覆盖 `plugins` 目录，重启 DSH
- 用 Git 的：`git pull`
## 更新记录

- **v1.4.0**（2026-12-14）适配 DSH **0.3.0-rc.1**：移除已下线的 `connection` 鉴权与旧桌面文件接口、改用新 API；全部插件声明 `engines.dsh: ^0.3.0-rc.1` 并统一中文名。随包版本：`screenshot-insert` 1.3.4、`deepseek-usage` 1.3.2、`deliverable-hover-menu` 1.0.5、`deliverable-link-route` 1.0.2、`preview-popout` 1.0.5、`prompt-enhance` 1.0.3、`session-delete-v3` 3.0.4

- **v1.3.2**（2026-11-22）screenshot-insert 1.3.1：客户端截图流程修复

- **v1.3.1**（2026-11-21）修复包名调整后客户端插件失效的问题（模块 id 动态解析）

- **v1.3.0**（2026-11-21）screenshot-insert 1.3.0（跨屏截图 + 窗口选择）；deepseek-usage 1.2.1

- **v1.2.0**（2026-11-21）包名去掉 `@local` 前缀，新增插件索引（可在「发现」页直接安装）

- **v1.1.0**（2026-11-21）`deepseek-usage` 升到 1.2.0：新增 UncensoredLLM 中转余额与本机 Token 用量；适配 DSH 0.2.2-rc.5

- **v1.0.1**（2026-11-17）preview-popout 修复：预热窗口不再自己弹出来（只有真正拖出或恢复失败时才显示）
- **v1.0.0** 首个版本：7 个插件 + 安装说明
