<div align="center">

![Winbows11](./public/assets/images/presentation.png)

# Winbows11

在浏览器中运行的 Windows 11 风格桌面环境，具备可持久化存储的虚拟文件系统、签名应用程序包，以及自己的应用程序运行环境。你可以运行应用程序、管理文件、通过 Microhard Store 安装软件包，并使用命令行 Shell。

<br>

[![GitHub License](https://img.shields.io/github/license/Siyu1017/winbows11)](./LICENSE)
[![GitHub Stars](https://img.shields.io/github/stars/Siyu1017/winbows11?style=flat)](https://github.com/Siyu1017/winbows11/stargazers)
[![GitHub Forks](https://img.shields.io/github/forks/Siyu1017/winbows11?style=flat)](https://github.com/Siyu1017/winbows11/forks)
[![GitHub Issues](https://img.shields.io/github/issues/Siyu1017/winbows11)](https://github.com/Siyu1017/winbows11/issues)
[![Stable](https://img.shields.io/badge/stable-main-0078D4)](https://winbows11.vercel.app)
[![Beta](https://img.shields.io/badge/beta-beta-orange)](https://winbows11-beta.vercel.app)

[English](./README.md) | [繁體中文](./README.zh-TW.md) | 简体中文

</div>

## 试试 Winbows11

Winbows11 可以直接在浏览器中运行，无需安装即可使用。

| 版本 | 分支 | 说明 | 网站 |
| :---: | :-: | --- | --- |
| **Stable** | `main` | 当前稳定版本 | [winbows11.vercel.app](https://winbows11.vercel.app) |
| **Beta** | `beta` | 包含最新功能与架构变更的版本 | [winbows11-beta.vercel.app](https://winbows11-beta.vercel.app) |

## 关于 Winbows11

这个项目由 [WebOS](https://github.com/Siyu1017/WebOS) 演变而来。最初我受到 [Win11 in React](https://win11.blueedge.me/) 的启发，决定自己编写一个网页版 Win11，并将其命名为 WebOS。后来又在原有桌面模拟的基础上逐步加入自己的 runtime、文件系统、进程管理、Shell、窗口管理和其他系统功能，一路发展成了现在的 Winbows11。

目前 Winbows11 主要包含：

- Winbows Runtime（WRT）应用程序运行环境
- 以 IndexedDB 为主要持久化后端的虚拟文件系统
- 进程、信号、子进程与 stdio 模型
- 基于命名管道概念的 IPC
- Shell 与终端
- `WApplication` / `BrowserWindow` 应用程序与窗口框架
- 任务栏、开始菜单、Task View
- 文件资源管理器、设置、Command Prompt 及其他以软件包形式分发的应用程序
- 签名应用程序包，以及提供安装、更新与卸载功能的 Microhard Store
- Developer Tools、SDK 与系统 API
- HMGR 硬件抽象层，目前主要提供网络适配器模拟

> [!IMPORTANT]
> Winbows11 是独立开发的项目，与 Microsoft 不存在任何隶属、授权或合作关系。<br>
> 请勿将其与 Microsoft Windows、Windows 365 或其他 Microsoft 产品混淆。

## 界面展示

### 桌面与应用程序

桌面可以同时打开多个应用程序窗口并使用桌面快捷方式，也可以将设备上的文件或文件夹拖放到桌面，在 Winbows11 中使用。

![Winbows11 desktop and applications](./public/assets/images/screenshots/desktop.png)

### Task View

Task View 会显示当前打开的窗口，让用户能够快速查看并切换正在运行的应用程序。

![Winbows11 Task View](./public/assets/images/screenshots/taskview.png)

### Snap 与多任务

窗口可以 Snap 到桌面的不同区域，让多个应用程序同时保持可见并一起操作。

![Winbows11 window snapping and multitasking](./public/assets/images/screenshots/multitask.png)

### Developer Tools

Developer Tools 内置任务列表、控制台、性能监视器、终端、存储空间和网络面板，可以直接查看当前运行中的进程、性能、文件系统信息和网络请求，也可以通过控制台和终端与 Winbows11 环境交互。

![Winbows11 Developer Tools](./public/assets/images/screenshots/devtool.png)

## 功能

### 桌面环境

- 窗口拖动与缩放
- 最小化、最大化、全屏与窗口 Snap
- 可重新排列应用程序图标的任务栏
- 开始菜单
- Task View
- 桌面快捷方式
- 锁屏
- 右键菜单
- 自定义主题与壁纸
- Mica 风格视觉效果

### 内置应用程序

应用程序以软件包形式分发。核心系统应用程序会在启动时部署，其他应用程序则可通过 Microhard Store 安装。目前提供的应用程序包包括：

- 文件资源管理器
- Microhard Edge
- VSCode
- Command Prompt
- 画图
- Info
- 任务管理器
- FPS Meter
- 照片
- 记事本
- 设置
- Microhard Store

各应用程序的功能完整度不同，部分设置页面仍在开发中。

### Developer Tools

Developer Tools 目前包含：

- 任务列表，可查看 Runtime ID、PID 等进程信息
- 控制台
- 性能监视器，可查看 FPS 与 JavaScript heap 使用情况
- 终端
- 存储空间面板，支持文件夹树状浏览，并可查看文件大小与最后修改时间
- 网络面板，可查看请求与响应

## 软件包与 Microhard Store

Winbows11 将应用程序构建为签名软件包，并在安装前使用受信任的密钥验证。Microhard Store 可用于浏览目录、安装应用程序、检查更新、更新或卸载软件包、启动已安装的应用程序，以及打开安装文件夹，也支持将应用程序固定到任务栏和开始菜单。

启动时会部署必要的系统软件包，并安装配置列表中的默认应用程序，包括 Edge 和 Info。文件资源管理器、Command Prompt 和 Microhard Store 不可卸载，丢失时会自动恢复。可选的系统应用程序可以卸载，系统会在后续启动时记住这项选择。

## Winbows Runtime

**WRT（Winbows Runtime）** 是 Winbows11 的应用程序运行环境，为浏览器中的应用程序提供部分 Node.js-like APIs。部分设计概念受到 [Windows 96](https://windows96.net/) 启发，但 WRT 本身是 Winbows11 项目中的独立实现，并不代表与 Windows 96 共享源代码、具有衍生关系或保证 API 兼容性。

目前 WRT 包含：

- 进程 ID 与父进程 ID
- 进程生命周期与状态管理
- 进程信号
- 环境变量
- 进程参数
- `stdin`、`stdout` 与 `stderr`
- TTY 流
- 子进程
- `spawn()`、`exec()`、`execFile()` 与 `fork()`
- 模块加载与缓存
- 系统 API
- 通过 `WApplication` 创建 GUI 应用程序
- 与 Winbows11 IPC、Shell、VFS 及窗口系统集成

## 文件系统

Winbows11 使用可持久化存储在浏览器中的虚拟文件系统，目前支持：

- 支持卷的文件系统模型
- 独立的 `C:` 系统卷
- 以 IndexedDB 为主要持久化存储后端
- 类似 Node.js 的文件系统 API
- 类似 Node.js 的路径处理工具
- 文件与文件夹操作
- 文件系统事件
- 旧版文件系统数据迁移

> [!IMPORTANT]
> 在某些情况下 IndexedDB 无法使用时，Winbows11 会尝试使用内存作为存储载体，将使用中的文件临时存储在内存中，这些文件会在页面刷新或关闭后丢失

## Shell 与终端

Command Prompt 与 WRT 进程都使用 Winbows11 的 Shell，目前支持：

- 内置命令（可在 Command Prompt 中输入 `help` 命令查看）
- WRT 程序
- 使用 `|` 的命令管道
- 使用 `<` 的输入重定向
- 使用 `>` 与 `>>` 的输出重定向
- 使用 `2>` 与 `2>>` 的错误输出重定向
- 使用 `&` 分隔多个命令
- 使用 `%NAME%` 的环境变量展开
- 文件与文件夹相关命令
- 文本处理命令

例如：

```text
dir | find ".js" > files.txt
```

## 应用程序框架

GUI 应用程序可以通过 `WApplication` 和 `BrowserWindow` 创建及管理窗口，目前可以使用：

- 主窗口
- 子窗口
- 弹出窗口
- 窗口生命周期事件
- 窗口颜色主题
- WRT 脚本加载
- 可访问应用程序窗口中的 DOM
- 使用 `BrowserWindow.loadFile()` 直接加载本地 HTML
- 基于软件包的应用程序注册
- 通过应用程序目录提供命令、URI 协议与扩展名关联

## 浏览器支持

Winbows11 主要在 Google Chrome 和 Microsoft Edge 等基于 Chromium 的浏览器上开发与测试，而 Safari 目前只做过部分兼容性修复，例如处理隐私浏览模式下 IndexedDB 无法使用的情况，还没有经过完整测试，因此其他浏览器虽然可能也能正常使用，目前仍不保证兼容性。

Winbows11 支持一次在单个浏览器标签页中正常运行。同时打开多个 Winbows11 标签页不受支持，可能造成文件系统或软件包操作冲突及数据丢失。

## TODO

Winbows11 仍在持续开发中，目前主要规划包括：

### 应用程序

- [ ] 计算器
- [ ] 媒体播放器
- [ ] 完成更多设置页面与设置功能

### 系统

- [ ] 扩展软件包管理与 Store 目录
- [ ] 扩展卷支持
- [ ] 改善文件系统监视与事件行为
- [ ] 扩展文件类型与默认应用程序关联
- [ ] 扩展 HMGR，加入 NIC 以外的虚拟硬件接口
- [ ] 扩展系统 API 与 Shell 内置命令

### 桌面与窗口

- [ ] 加入开始菜单搜索功能
- [ ] 加入应用程序列表
- [ ] 加入小组件（Widgets）
- [ ] 扩展个性化功能
- [ ] 改善多窗口与模态／弹出窗口行为

### 开发体验

- [ ] 扩展 WRT SDK 与示例
- [ ] 持续同步 WRT TypeScript 类型声明与运行环境 API
- [ ] 提供更完整的应用程序开发文档
- [ ] 改善 Developer Tools 性能

### 兼容性与本地化

- [ ] 提升 Safari 与其他非 Chromium 浏览器的兼容性
- [ ] 扩展更多语言
- [ ] 改善不同屏幕尺寸与移动设备上的使用体验

> TODO 内容不代表固定的开发顺序，实际实现项目与优先级可能会随着 Winbows11 的架构调整而变化。

## 开发

### 更新本地软件包

如果 `public/packages/` 已有验证通过的软件包，且密钥匹配，修改 Settings 后可以保留桌面并执行以下命令。官方维护者可以使用现有密钥。使用独立密钥的新工作目录请先按照下方步骤执行 Bootstrap。

```bash
npm run packages:build-app -- Microhard.Winbows.Settings --local
```

执行 `npm run packages:build-app -- --local` 可一次构建并更新全部本地软件包。使用 `--watch` 时仍须指定一个软件包名称。

在 Store 依次选择“检查更新”、“更新”和“打开”。重新加载可能会自动安装系统软件包。本地签名沿用当前的 Catalog Sequence，发布历史和快照保持原样。首次初始化正式历史时，请先确认使用的是已验证的正式发布基准，再进行本地更新。

### 独立开发密钥

请在独立的开发工作目录使用 Node.js 24。Git 会忽略生成的 HTML 页面、软件包、构建信息、Scripts 和 Styles。先安装依赖并生成两组独立的 Ed25519 密钥。

生成前可在 `.env.local` 中指定 `WINBOWS_SYSTEM_PRIVATE_KEY_PATH` 和 `WINBOWS_CATALOG_PRIVATE_KEY_PATH`。默认使用 `.env` 中的路径，公钥会写入对应私钥的目录。以下为默认路径。

```dotenv
WINBOWS_SYSTEM_PRIVATE_KEY_PATH=keys/winbows-system-private.pem
WINBOWS_CATALOG_PRIVATE_KEY_PATH=keys/winbows-catalog-private.pem
```

```bash
npm ci
npm run keys:generate
```

替换现有密钥时，请完整输入生成器显示的确认句。其他输入会取消整个操作。官方密钥受到保护。

将 `keys/winbows-system-public.pem` 的公钥填入 `src/shared/packages/system-key.js` 的 `SYSTEM_PACKAGE_PUBLIC_KEY`，并将 `keys/winbows-catalog-public.pem` 的公钥填入 `src/shared/packages/catalog-key.js` 的 `SYSTEM_CATALOG_PUBLIC_KEY`。保留两个 `OFFICIAL_*` 常量。

```bash
npm run packages:bootstrap
npm run build:dev
npm run start:dev
```

如果旧工作目录已有官方签名软件包，首次请改用 `npm run packages:bootstrap -- --replace-published-baseline`。密钥与发布历史保留在 Git 忽略的 `keys/` 目录。

修改系统软件包后，根据需要执行该 App 原有的构建、停止本地服务器，再执行 `npm run packages:bootstrap -- Microhard.Winbows.FileExplorer`（替换为对应软件包名称）来启用新的签名快照。签名密钥或记录的 Catalog Identity 发生变化时，重新构建内核并启动服务器。浏览器会使用构建时嵌入的公钥验证自定义软件包。

监视源代码变更并自动重新构建：

```bash
npm run build:watch
```

运行 TypeScript 检查：

```bash
npm run type-check
```

创建正式版本：

```bash
npm run build
```

官方发布命令会核对两组官方公钥。详见[本地发布指南](RELEASE.md)。

使用 GUI、CLI 或 Rollup 模板创建应用程序包骨架：

```bash
npm run packages:create-app
```

应用程序源代码位于 `src/packages/apps/`，系统应用程序源代码位于 `src/packages/system-apps/`。WRT TypeScript 类型声明维护于 `types/wrt/`，可运行的 SDK 示例位于 `public/User/Documents/sdk-v1/examples/`。

如需添加软件包翻译或贡献 Winbows11 显示语言，请参阅 [WRT 软件包本地化指南](src/os/kernel/wrt/README.md#localizing-a-wrt-package)。

## 项目结构

```text
winbows11
├─ src/
│  ├─ os/                 核心运行环境与 runtime
│  ├─ packages/           应用程序包源代码（apps/ 与 system-apps/）
│  ├─ lib/                共享 UI 与库资源
│  ├─ pages/              网站与安装页面
│  └─ shared/             共享模块与工具
│
├─ types/
│  └─ wrt/                WRT TypeScript 类型声明
│
├─ scripts/
│  ├─ build.js            构建流程
│  ├─ build-packages.js   软件包打包、签名与目录生成
│  └─ create-app.js       应用程序骨架创建 CLI
│
├─ public/
│  ├─ assets/
│  │  ├─ images/          静态图片与截图
│  │  ├─ scripts/         生成的 JavaScript
│  │  └─ styles/          生成的样式表
│  ├─ Winbows/            系统文件与内置应用程序
│  └─ User/               默认用户文件系统
│
├─ server.js
├─ tsconfig.json
└─ webpack.config.js      Webpack 构建配置
```

## 参与开发

欢迎提交错误报告、建议或代码贡献，报告问题时请附上足以复现问题的信息，并说明预期行为与实际行为。

## 变更记录

版本历史与主要变更请参阅 [CHANGELOG.md](./CHANGELOG.md)。

## 许可证

许可信息请参阅 [LICENSE](./LICENSE)。
