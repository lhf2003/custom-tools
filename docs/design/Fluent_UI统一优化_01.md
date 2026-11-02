# FlowHub 原生 Fluent UI 分析与优化

**创建日期**: 2026-11-02
**作者**: Codex
**版本**: v1.0
**状态**: 评审中

## 设计决定

用户在本次会话确认：工作台采用 Mica，启动器保留 Acrylic，统一字体、间距与控件，保留深色专注和暖色便签。此决定替代此前工作台 Acrylic 与 20px 外圆角规范；双入口、任务栏子窗口和业务数据行为保留。

## 当前项目为何难以保持一致

1. **窗口与页面重复控制外观。** 原主窗口外层8px、启动器内层16px、工作台20px圆角与 DWM 圆角同时存在；原生 Acrylic 上再叠整窗 CSS blur。多处独立调参使边缘与透明度难以判断。
2. **两套视觉语言并行。** 工作台采用 Segoe 系统字体，主窗采用 HarmonyOS 字体；工作台大量10px辅助文字，工具页的搜索框、按钮和分区间距各自定义。
3. **主题 token 职责混用。** elevated 同时用于浮层和 hover，disabled 同时用于禁用态和正常时间/说明；浅色状态文字和背景对比不足。
4. **交互状态比静态视觉更薄弱。** 输入焦点被清除；三点按钮只有 Tooltip；设置开关只报“开启/关闭”；代码复制按钮在键盘聚焦时仍透明。

## 实现

### 原生层

- `src-tauri/src/workbench_native.rs`：工作台 Mica 读取已保存外观并随设置即时更新；深色/橘子海使用深色族，浅色使用浅色，system 随系统变化。上一版固定 Light 已按用户反馈纠正。
- 保留现有 `shadow(false)` 与 DWM ROUND 请求；不新增兼容回退，不改任务栏挂接、显示位置、失焦保护或启动器 Acrylic。
- 删除工作台整窗 CSS blur、自绘外边框和20px外轮廓；主窗和启动器不再分别裁剪不同外圆角。

### 共享规范

- `src/styles/desktop.css`：统一系统字体、32px图标按钮尺度、6px控件/8px分区圆角、焦点与减少动态效果。
- `src/index.css`：共享 toolbar/search/icon-button/title；hover/selected 分离；浅色内容和浮层保持明亮，操作反馈统一使用 hover token。
- 清除没有消费者的历史材质 fallback CSS，避免继续维护第二套窗口效果入口。
- 编辑器正文和导出沿用同一系统字体。生产构建不再打入约24.6 MB的三份 HarmonyOS TTF；原字体资产未删除。

### 核心界面

| 页面 | 改进 |
| --- | --- |
| 工作台 | 随外观设置变化的 Mica 底层、单层内容表面、增大辅助文字、缩小无意义圆角，保留专注与便签重点 |
| 启动器 | 单一原生外缘、减少图标底框、区分悬停和选中、保留搜索及键盘流程 |
| 设置 | 单层分组、统一间距和开关尺寸，开关可访问名称包含设置项 |
| 剪贴板 | 搜索/工具栏统一，过滤按钮有名称及状态，正常辅助文字不再使用禁用色 |
| 密码 | 字段详情扁平化，去除重复卡片；长内容可滚动，显隐与复制操作保留 |
| JSON | 共享工具栏、明确显示模式状态、树节点深浅主题焦点可见 |
| 聊天 | 输入框使用整组焦点反馈；代码复制键盘可见；录音状态不被通用悬停覆盖 |
| 共享导航/菜单 | 按钮名称、展开状态和悬停反馈明确；返回、主操作与菜单尺度一致 |

## 验证

- 前端生产构建通过（TypeScript + Vite）；原有 chunk 体积和 Browserslist 提示仍存在。
- 改动 TypeScript/TSX 定向 ESLint 无错误；部分既有可访问性 warning 未扩展处理。
- `cargo check -p flowhub` 通过，存在原有未使用变量 warning。
- `cargo build -p flowhub` 库编译完成，写入 debug EXE 时被运行中的开发实例占用而失败（os error 5）。没有停止该实例，也没有替换已安装版本。
- 隔离浏览器使用生产 React 组件和 Tauri mockIPC 测试数据，覆盖深色/浅色/橘子海的启动器、设置、剪贴板、JSON、聊天和密码，以及窄窗口和工作台，共30个布局场景：无横向溢出、无无名称按钮、无页面异常。危险悬停、模拟录音色、输入/树节点焦点和减少动态效果检查通过。730字符的假密码在640px宽窗口可纵向滚动，标题与网址分行。截图仅证明内容布局，不能证明 Windows Mica。
- 最终机器检查见 [验收产物](fluent-ui-01/results.json)；布局截图：[工作台](fluent-ui-01/workbench-1040.png)、[浅色设置](fluent-ui-01/light-settings.png)、[深色剪贴板](fluent-ui-01/dark-clipboard.png)、[窄窗密码详情（假数据）](fluent-ui-01/narrow-password.png)。

## 主题同步修复（2026-11-02）

用户指出深色设置下工作台仍浅色。回归脚本在修复前复现：`data-theme-family` 缺失，主内容表面为白色。修复覆盖共享主题 CSS、首次主题缓存与保存值、跨窗口通知、系统主题，以及原生 Mica；常规区域、对话框和暖色便签均按明暗族适配。回归命令与环境变量见 `scripts/diagnostics/workbench-theme-regression.mjs` 文件头。修复前失败，修复后17项检查通过（含保存值优先于过期缓存、实际跨页storage事件、后端通知、system与固定主题切换）；[结果](workbench-theme-01/results.json)、[修复前结果](workbench-theme-01/before-results.json)、[深色截图](workbench-theme-01/startup-dark.png)。前端构建和 Rust 检查通过。

## 系统监控主题补全（2026-11-02）

用户指出系统监控仍为浅色。修复前普通面板和紧凑悬浮均复现：HTML/CSS 固定浅色，独立入口缺少主题控制器，原生 Acrylic 使用固定浅色 tint。

- 抽取 `src/components/WindowAppearanceController.tsx` 与 `src/hooks/useNativeQuery.ts`，工作台和系统监控共用首次设置读取、外观通知与跨窗口缓存同步；监控 HTML 增加共享防闪屏 bootstrap。
- 监控表面、文字、图表、输入框、下拉选项、异常与空状态使用共享主题 token；紧凑模式移除单独浅色覆盖，两种模式共用主题及不透明度。移除整窗 CSS blur 和白色高光，模糊由原生 Acrylic 提供。
- 原生 `window_theme.rs` 共用模式映射；监控创建、设置更改与系统 `ThemeChanged` 都同步原生明暗和 Acrylic tint，保留现有窗口尺寸及行为。
- `system-monitor-theme-regression.mjs` 修复前2项失败，修复后27项通过，覆盖三主题×两种模式、过期缓存、storage/后端通知、system与固定模式、错误/空状态；错误文字最低对比度5.425:1。共用控制器后的工作台17项回归也通过。前端构建、定向 ESLint、Rust 检查及差异空白检查通过。
- [修复前结果](system-monitor-theme-01/red-results.json)、[监控结果](system-monitor-theme-01/green-results.json)、[工作台回归](system-monitor-theme-01/workbench-regression-results.json)、[深色普通面板](system-monitor-theme-01/startup-regular-dark.png)、[深色紧凑悬浮](system-monitor-theme-01/startup-compact-dark.png)。截图使用生产组件与模拟硬件数据，不证明真实采集或原生 Acrylic 效果。

## 原生材质遮挡修复（2026-11-02）

用户进一步指出 Acrylic/Mica 未呈现。只读原生探针确认当时三个 HWND 的 DWM 属性38为3/2/3，查询 HRESULT 均为0，系统透明效果开启。实际保存的背景不透明度为90%；工作台卡片再叠85%、监控卡片再叠90%，底层材质贡献分别只剩1.5%与1%。这证明此前仅验证主题颜色不足以验收材质。

用户明确批准原生材质优先：深浅主题整窗背景透明，普通卡片轻透明，橘子海/专注/便签保留。实现共享 `--app-material-bg` 和 `--app-material-surface`，主窗、工作台和监控统一消费；设置页明确不透明度只影响橘子海和提示浮窗。未改写用户保存值。补齐启动器原生主题同步，三窗材质请求后回读 DWM 属性，失败输出 warning。

内容层回归先实际失败，再通过工作台17、监控27、启动器/设置6项，共50项；检查深浅整窗 alpha=0、普通卡片深色5%/浅色50%、橘子海渐变、主题同步及内容可见性。前端构建、定向 ESLint、Rust检查通过。[证据目录](native-material-01/) 中 browser 前缀产物只证明内容层不遮挡，不证明原生像素效果。

用户已授权实窗验收后恢复当前外观；工具在切换主题前因无法可靠识别当前浏览器 URL 而停止电脑操作。本轮没有切换用户主题或不透明度，真实窗口材质呈现验收仍未完成。不可将 DWM 属性查询、编译成功或浏览器截图当作最终视觉验收。

### 原生验收边界

原生 Mica/Acrylic、系统外缘、多显示器与各 DPI 档位尚未完成本轮真窗口验收。浏览器预览不绘制模拟原生材质壁纸，因此截图底层显示普通浏览器背景。系统监控主题修复期间观察到开发进程已重建 debug EXE 并重新运行；本轮未手动停止该实例，也未替换已安装版本。

本轮保留任务开始时已有的工作台、系统监控、笔记等未提交改动。未执行 git commit。

## 参考

- 用户引用的 [Tauri UI难设计原因](chatgpt-conversation://6ae7ec00-c01c-83ea-b5d8-fd92af550918)。其中 Vue 示例只作为职责划分参考，项目实际仍是 React。
- [Tauri WindowConfig](https://v2.tauri.app/reference/config/#windowconfig)
- [Microsoft Mica](https://learn.microsoft.com/en-us/windows/apps/design/style/mica)
- [Microsoft Acrylic](https://learn.microsoft.com/en-us/windows/apps/design/style/acrylic)
