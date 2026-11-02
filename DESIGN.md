---
name: FlowHub
description: Windows 桌面效率中枢——启动器、剪贴板、密码本、笔记与陪伴，唤起即用。
colors:
  signal-indigo: "#6366f1"
  signal-indigo-light: "#818cf8"
  secondary-violet: "#a855f7"
  action-blue: "#2563eb"
  action-blue-deep: "#1d4ed8"
  surface-base: "#1e1e21"
  surface-sidebar: "#26262a"
  surface-card: "#2e2e33"
  surface-elevated: "#38383e"
  surface-pressed: "#45454c"
  ink-primary: "#f4f4f5"
  ink-secondary: "#d4d4d8"
  ink-tertiary: "#a1a1aa"
  ink-disabled: "#71717a"
  ink-placeholder: "#9a9aa2"
  status-success: "#22c55e"
  status-warning: "#f59e0b"
  status-error: "#ef4444"
  status-error-text: "#f87171"
  status-info: "#2563eb"
  scrim-white-5: "#ffffff0d"
  scrim-white-10: "#ffffff1a"
  light-surface-base: "#ffffff"
  light-surface-sidebar: "#f3f3f5"
  light-surface-card: "#f9f9fb"
  light-surface-elevated: "#ffffff"
  light-surface-pressed: "#e4e4e7"
  light-ink-primary: "#18181b"
  light-ink-secondary: "#3f3f46"
  light-ink-tertiary: "#52525b"
  light-ink-disabled: "#a1a1aa"
  light-ink-placeholder: "#65656e"
  light-signal-indigo: "#6366f1"
  light-signal-indigo-light: "#4f46e5"
  light-status-success: "#166534"
  light-status-warning: "#92400e"
  light-status-error: "#dc2626"
  light-scrim-black-5: "#0000000d"
  light-scrim-black-10: "#0000001a"
  light-syntax-blue: "#2563eb"
  light-syntax-green: "#16a34a"
  light-syntax-emerald: "#059669"
  light-syntax-red: "#dc2626"
  light-syntax-amber: "#d97706"
  light-syntax-yellow: "#b45309"
  light-syntax-violet: "#7c3aed"
  light-syntax-purple: "#9333ea"
  light-syntax-rose: "#e11d48"
  light-syntax-cyan: "#0891b2"
  light-syntax-teal: "#0d9488"
  light-syntax-orange: "#ea580c"
  light-syntax-sky: "#0284c7"
  light-syntax-pink: "#db2777"
  light-syntax-slate: "#64748b"
  sea-surface-base: "#1a2024"
  sea-surface-sidebar: "#21282c"
  sea-surface-card: "#2a3236"
  sea-surface-elevated: "#343d42"
  sea-surface-pressed: "#414b51"
  sea-ink-primary: "#f5f2eb"
  sea-ink-secondary: "#dbd8cf"
  sea-ink-tertiary: "#a9ada7"
  sea-ink-disabled: "#71766f"
  sea-ink-placeholder: "#949a92"
  sea-brand-orange: "#fb923c"
  sea-brand-orange-light: "#fdba74"
  sea-brand-teal: "#2dd4bf"
  sea-action-deep: "#c2410c"
  sea-action-deeper: "#9a3412"
  sea-sky-top: "#4d3828"
  sea-sky-mid: "#33403c"
  sea-sky-bottom: "#1b3a45"
typography:
  workbench-system:
    fontFamily: "'Segoe UI Variable', 'Segoe UI', 'Microsoft YaHei UI', sans-serif"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.6
  display:
    fontFamily: "'Segoe UI Variable', 'Segoe UI', 'Microsoft YaHei UI', sans-serif"
    fontSize: "18px"
    fontWeight: 400
    lineHeight: 1.4
  title:
    fontFamily: "'Segoe UI Variable', 'Segoe UI', 'Microsoft YaHei UI', sans-serif"
    fontSize: "14px"
    fontWeight: 600
    lineHeight: 1.4
  body:
    fontFamily: "'Segoe UI Variable', 'Segoe UI', 'Microsoft YaHei UI', sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.6
  label:
    fontFamily: "'Segoe UI Variable', 'Segoe UI', 'Microsoft YaHei UI', sans-serif"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.3
rounded:
  sm: "6px"
  md: "8px"
  lg: "12px"
  xl: "16px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
components:
  button-primary:
    backgroundColor: "{colors.action-blue}"
    textColor: "#ffffff"
    rounded: "{rounded.md}"
    padding: "8px 16px"
  button-primary-hover:
    backgroundColor: "{colors.action-blue-deep}"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.ink-tertiary}"
    rounded: "{rounded.md}"
    padding: "6px 12px"
  button-ghost-hover:
    backgroundColor: "{colors.scrim-white-10}"
    textColor: "{colors.ink-primary}"
  input-search:
    backgroundColor: "transparent"
    textColor: "{colors.ink-primary}"
    typography: "{typography.display}"
  list-item:
    rounded: "{rounded.md}"
    padding: "12px"
  list-item-selected:
    backgroundColor: "{colors.scrim-white-10}"
  tooltip:
    backgroundColor: "{colors.surface-elevated}"
    textColor: "{colors.ink-secondary}"
    rounded: "5px"
    padding: "4px 8px"
  panel-glass:
    backgroundColor: "transparent"
    rounded: "system"
  panel-glass-light:
    backgroundColor: "transparent"
    rounded: "system"
---

## 已批准的原生 Fluent 方向（2026-11-02）

### 独立工作台与快捷卡片（同日后续确认，优先于下文旧入口描述）

- 完整工作台为可调整大小的独立 Mica 窗口；应用运行时保留任务栏图标，关闭或 Esc 保存便签后最小化，失焦不隐藏。置顶按钮只控制置顶，入口位置变化不再移动工作台。
- 任务栏内入口改为紧凑胶囊，保留原位置与空间不足隐藏策略。子窗口以逐像素透明绘制内容及很薄的命中底层，透出任务栏自身材质，不用固定浅底，也不把 GDI 称作 Acrylic。
- 鼠标在胶囊上停留 300ms，应用展开并激活独立的 Acrylic 快捷卡片窗口。点击胶囊会立即展开并激活。展开完成即可用鼠标或键盘操作卡片，Esc 可随时收起。指针离开入口、面板和两者之间的连接区域 350ms 后自动收起。Windows 绘制外缘和系统阴影，深浅主题的 WebView 根层保持透明。
- CPU、GPU、内存、待办、专注为五张独立卡片，顺序与开关在设置页持久保存，完整工作台和快捷卡片共享待办与专注状态。多 GPU 逐张列出名称/占用率，缺测与过期不显示伪造的 0%。监控图表使用语义色，专注计时数字可用 34px 紧凑尺寸。
- 不透明度滑杆仅在选择橘子海时显示；保留已保存值及对提示浮窗的作用，不调整深浅原生材质透明度。

### 任务栏胶囊形变动效（2026-11-02 后续确认）

- LHF 已选定先宽后高的形变方案（B）。原生 Acrylic 窗口从实际任务栏胶囊矩形展开到卡片矩形，完整展开为 240ms，完整收起为 200ms。
- 常规开合采用 cubic-out。宽度和横坐标跟随展开进度 `p`，上下边缘跟随 `p²`。开头约 30ms 宽度走完约 33%，高度走完约 11%。收起沿同一路径返回。
- 四格图标单独绘制，起点对齐任务栏图标，终点对齐“速览”标题。前端根据原生客户区的实际尺寸定位图标并控制内容交接。文案在进度 0→0.25 淡出，卡片在 0.45→0.9 同步淡入。画布保持最终字号。
- 途中反向会先减速，最多 24ms，原方向额外移动不超过全程的 2%。连续再次改向时继承当前速度。正式动效预览支持播放、三倍慢放、中途折返和减少动态效果。
- 悬停确认后立即激活快捷卡片窗口。悬停展开后首次点击任务栏原胶囊会确认并保持展开，再次点击收起。移出后自动收起的途中返回，可以从当前姿态再次展开。点击形变中的胶囊标题或按 Esc 可以打断形变。减少动态效果时直接显隐，保留 300ms 悬停确认和 350ms 移出宽限。外缘与圆角由 Windows 管理。
- 详细编排与验证边界见 `docs/design/底部胶囊展开收起动效_01.md`。

用户已确认：工作台改用 **Mica**，启动器保留 **Acrylic**，统一系统字体、间距和控件，并保留深色专注与暖色便签。本节取代 2026-10-25 工作台方向中有关 Acrylic、20px 外圆角及双字体的规定；其他已批准业务与任务栏行为保留。

- **窗口职责**：Windows 绘制原生材质与外轮廓。用户再次确认原生材质优先：工作台 Mica、启动器与系统监控 Acrylic；深浅主题的 WebView 整窗背景保持透明（`--app-material-bg`），不叠加整窗 CSS blur、色罩、边框或自绘圆角。普通卡片使用 `--app-material-surface`（深色白色5%、浅色白色50%），避免高不透明度多层叠加遮住材质。橘子海仍使用主题渐变，专注与暖便签保留特色。DWM ROUND 是系统偏好，不承诺固定像素半径。当前原生 `shadow(false)` 保留。
- **统一字体**：`Segoe UI Variable`、`Segoe UI`、`Microsoft YaHei UI`、sans-serif。共享定义在 `src/styles/desktop.css`。正文 13–14px、辅助文字 11–12px、分区标题 13px/600，搜索框 18px。专注数字例外为 44px/tabular-nums。编辑器正文与导出使用同一系统字体，代码保持等宽字体。
- **控件**：图标按钮 32×32px，普通工具栏最小 48px，控件圆角 6px、分区圆角 8px；页内边距 16–20px，分区间距 16px。共用 `ui-toolbar`、`ui-search-field`、`ui-icon-button`、`ui-section-title`，允许场景所需的紧凑变体。
- **工作台**：保持上层中转站/待办，下层专注/随手记/最近应用；Mica 明暗与外观设置同步；深色使用深灰表面和亮色文字，浅色使用半透明白色表面和石墨文字。专注保持 `#29323d`；暖色便签浅色为 `#f7efd8`，深色为 `#3c3525`，文字同步适配。不铺模拟壁纸，不使用常驻外投影堆叠层级。
- **主题**：主窗继续支持深色、浅色、橘子海和跟随系统。工作台、系统监控与主窗共用外观设置和 `src/styles/theme.css`；独立窗口使用 `WindowAppearanceController`，首次打开读取保存值，外观切换即时同步，跟随系统模式响应系统变化。三窗原生材质的明暗也同步设置。监控常规面板与紧凑悬浮均不叠深浅整窗色罩，硬件图表、传感器、输入框和异常状态同步适配。不透明度设置仅影响橘子海和未使用原生材质的提示浮窗，用户保存值不被自动改写。此前固定浅色以及高不透明度色罩遮挡原生材质均已按用户反馈纠正。
- **状态**：hover 与 selected 分开；普通说明/时间使用 tertiary，disabled 只用于不可用控件。浅色 success `#166534`、warning `#92400e` 可用于小字，色值和 RGB token 同步。对比度仍须按实际叠加背景检查。
- **交互**：按钮、表单和树节点必须有可见焦点；组合搜索框用 focus-within 底边表达焦点。Tooltip 不代替 accessible name，开关名称必须包含设置项。减少动态效果时统一关闭位移/缩放及平滑滚动。
- **验证边界**：浏览器只验证内容、主题、响应式和键盘；原生材质、外缘与任务栏必须在 Windows 真窗口验证。保留原入口的 236/144/36px 三档、上下任务栏定位和空间不足隐藏策略。

## Acrylic / Mica 材质规范

本节是窗口材质的现行规范，优先于后文历史的玻璃面板底色、整窗圆角和透明度描述。

| 窗口 | 原生材质 | DWM 类型 | 深浅主题内容底层 |
| --- | --- | --- | --- |
| 启动器及主窗口 | Desktop Acrylic | `DWMSBT_TRANSIENTWINDOW`（3） | 透明 |
| 工作台 | Mica | `DWMSBT_MAINWINDOW`（2） | 透明 |
| 任务栏快捷卡片 | Desktop Acrylic | `DWMSBT_TRANSIENTWINDOW`（3） | 透明 |
| 系统监控（普通、紧凑） | Desktop Acrylic | `DWMSBT_TRANSIENTWINDOW`（3） | 透明 |
| 临时菜单与选择浮层 | 独立原生窗口的 Desktop Acrylic | `DWMSBT_TRANSIENTWINDOW`（3） | 所有外观均透明，保留主题文字与交互色 |
| 未配置原生材质的提示浮窗 | CSS 主题表面 | 不冒充原生材质 | `--app-panel-bg` |

### 绘制职责与透明度

- Rust 为窗口设置原生材质，WebView 与 `html/body/#root` 保持透明；深浅主题的窗口根面板统一消费 `--app-material-bg: transparent`。
- 普通内容卡片消费 `--app-material-surface`：深色为白色5%，浅色为白色50%。禁止在其下叠高不透明度整窗底色；90%窗底再叠90%卡片会遮挡99%的底层材质。
- 不用 CSS blur、模拟壁纸、外投影或自绘整窗圆角冒充原生材质。系统外缘由 DWM 管理；按钮、输入框与内部卡片仍使用组件圆角。
- 橘子海保留 `--app-panel-bg` 渐变，专注和暖便签保留专属配色。`panel_alpha` 仅调整橘子海及未配置原生材质的提示浮窗，不遮盖深浅主题的原生背景，不自动改写用户保存值。
- 输入框、对话框可使用局部实色保证阅读与操作对比度；必须检查实际合成背景上的文字和焦点可见性。

### 主题与生命周期

- 窗口首次创建读取已保存外观；深色及橘子海使用原生深色，浅色使用原生浅色，跟随系统使用系统偏好。切换、恢复默认和系统主题变化都同步原生材质与网页主题。
- 主题 CSS 位于 `src/styles/theme.css`；独立窗口复用 `WindowAppearanceController`，原生映射复用 `window_theme.rs`。不得为单个窗口新增独立主题表。
- 现代 Windows 的系统 Acrylic 不依赖传入的 tint 参数调整明暗，不能把修改 tint 当作原生主题同步。材质请求后回读 DWM 类型和明暗属性；失败或不一致记录告警，不以库返回成功代替验证。
- 不新增未经用户要求的兼容分支或备用材质。Mica 取桌面壁纸与主题形成不透明基底；Acrylic 使用背景模糊，两者不能按同一种透视效果验收。失焦、系统关闭透明效果等状态可能让材质显示为纯色。

### 临时菜单与选择浮层

- 页面操作、全局/插件/笔记/密码右键、文件分类、剪贴板划词工具条、模型与思考选择、会话历史、语言选择、可搜索下拉框、日期范围选择器，统一使用 `NativePopup`。它将 React 内容 portal 到同源 `window.open` 文档，由 Rust `native_popup.rs` 的 `on_new_window` 创建带 Acrylic 的所属窗口。普通网页内 `createPortal(..., document.body)` 与 `backdrop-filter` 不等于原生 Acrylic。
- 弹窗根层禁止整面实色、渐变和 CSS 模糊；使用共享字体、主题 token、悬停/选中/危险状态色。外缘、小圆角及阴影交给 DWM，内容只保留轻边界。橘子海菜单保留橙色交互色，根层仍透明。
- 右键菜单和划词工具条以非激活 Acrylic 窗口显示，原页面保持激活外观，编辑器保留焦点与选区。原页面接收方向键、回车和 Escape，鼠标可直接点击菜单项。切换到其他应用时关闭菜单。
- 搜索、日历等需要键盘焦点的选择器打开时由子窗口接收输入，关闭时按操作返回触发区域。临时弹窗依附触发窗口，遵循原窗口的失焦隐藏设置。窗口隐藏、跨屏重新唤起、页面卸载及创建中取消均须清理弹窗。
- 坐标从所属窗口客户区的 CSS 像素转换为桌面物理坐标，按目标显示器 DPI 和工作区钳制，空间不足时上翻，长列表内部滚动。不得继续沿用原页面 `100vw/100vh` 作为弹窗屏幕边界。
- 普通菜单支持方向键、Home/End、Enter、Escape 和 Tab；复杂控件保留搜索输入、禁用项跳过、日历草稿取消/确认、历史列表导航。跨文档事件不能依赖原窗口的 `instanceof HTMLInputElement`；剪切/复制/粘贴保留原选区并先恢复原窗口焦点。
- 模态确认对话框、图片预览、纯文字 tooltip 和通知不是临时菜单，不在本次迁移范围内。不得把其现有 CSS 表面标注为原生 Acrylic。

### 材质与交互验收

1. 浏览器检查主题、布局及透明度契约：深浅整窗 alpha 为0、卡片使用轻透明表面，橘子海渐变保留；这些检查不证明原生效果。
2. 在实际运行的 Windows 二进制上回读 DWM 属性，核对三个窗口类型3/2/3与当前主题；属性正确仍不等于最终像素正确。
3. 真窗口分别检查激活/失焦、深浅/跟随系统、监控普通/紧凑、外缘及不同DPI。Acrylic 检查背景模糊，Mica 检查壁纸着色与表面层次，不要求透出后方应用内容。
4. 保存真实窗口证据，注明运行版本、系统透明效果和焦点状态；浏览器截图必须明确标注。当前内容层及DWM配置检查已通过，真实材质视觉验收尚未完成，不得标记为通过。

参考：[Microsoft Acrylic](https://learn.microsoft.com/en-us/windows/apps/design/style/acrylic)、[Microsoft Mica](https://learn.microsoft.com/en-us/windows/apps/design/style/mica)、[DWM_SYSTEMBACKDROP_TYPE](https://learn.microsoft.com/en-us/windows/win32/api/dwmapi/ne-dwmapi-dwm_systembackdrop_type)。

# Design System: FlowHub

## 1. Overview

**Creative North Star: "The Crafted Native"**

系统原生的形，手工打磨的心。FlowHub 的设计目标是让用户忘记它是一个第三方应用——它驻留在 Windows 桌面，靠全局快捷键唤起，窗口材质、动效、字体渲染都向 Windows 11 Fluent 与 macOS 的系统级质感看齐，Mica/Acrylic 材质是界面的一部分，而不是一层装饰皮肤。但"原生"只是底线，不是终点：面板的打磨程度向 Arc 看齐——每一档灰阶、每一个圆角、每一次 hover 反馈都经过手工推敲，像操作系统里被最讲究的团队打磨过的那一部分。设计服务于"唤起 → 输入 → 回车 → 完成"这条肌肉记忆链路，任何减慢这条链路的视觉决策都是错的。

这套系统是深色单色的：zinc 灰阶构成连续的表面，品牌色只做点睛。灰阶保持中性无色相，层次完全靠明度差建立——五档表面的明度均匀拉开，面板从背景中"浮出"而非"贴上"。它明确拒绝 SaaS 营销风的大标题大圆角、AI 花哨感的渐变与霓虹、企业后台感的控件堆叠、卡片套卡片的层级滥用，以及游戏外设软件式的灯效堆砌。层级靠字重、字号、间距与灰阶建立；边框和阴影是最后手段。

2026-08-06 起支持浅色主题（设置 → 通用 → 外观，跟随系统/深色/浅色三档）。2026-11-02 起浅色采用 Fluent 表面层次：导航稍沉，内容与浮层明亮；与深色保持语义角色一致，不再机械镜像五档明度。切换由 CSS 变量驱动（`[data-theme='light']` 覆盖 `--app-*`，Tailwind 类与 THEME 常量全部走 var() 自动跟随），token 命名保持语义一致（surface/ink/scrim 同义，值反向）。

**Key Characteristics:**
- 深色一体表面（#1e1e21 基座），五档表面明度均匀拉开（相邻档差 ≥0.03 OKLCH L）
- 浅色采用 #f3f3f5 导航、#f9f9fb 内容控件和 #ffffff 浮层，交互状态使用黑色纱层
- OS 窗口材质（Mica/Acrylic/Blur）即分层的第一手段
- Signal Indigo 点睛，面积 ≤10%
- 无营销级大字号；最大字级是 18px 搜索框
- 状态驱动阴影：静止时平坦，阴影只响应 hover/激活/模态
- 键盘优先，所有反馈 ≤200ms

## 2. Colors

一套以 zinc 灰阶为体、Signal Indigo 为睛的克制深色方案。灰阶保持中性无色相，靠明度差而非色温变化分层（2026-08-05 重定档差）。

### Primary
- **Signal Indigo** (#6366f1): 品牌点睛色。只用于品牌时刻——启动器选中项文字、品牌标识、关键强调。不出现在大色块、背景或渐变中。
- **Signal Indigo Light** (#818cf8): Signal Indigo 的深色表面安全变体（实测 5.6:1 on Surface Base）。深色背景上需要靛蓝文字（如选中态名称）时永远用它，不用原色（原色文字对比度不达标）。
- **Secondary Violet** (#a855f7): Signal Indigo 的辅助色，仅用于需要第二品牌色相的场合（如内置工具图标底）。使用频率低于 Indigo。

### Secondary
- **Action Blue** (#2563eb): 系统级操作色。主按钮、选中态、链接、info 状态。语义是"这是一个可执行的操作"，与 Indigo 的"这是品牌"分工明确。Hover 加深至 Action Blue Deep (#1d4ed8)。白字对比度 5.17:1，WCAG AA 达标（原 #3b82f6 仅 3.68:1，2026-07-22 降档）。

### Neutral
- **Surface Base** (#1e1e21, OKLCH L≈0.24): 应用主背景，一切表面的基座。2026-08-05 从 #27272a 加深一档——基座更沉，深色氛围更稳，浮层才有处可浮。
- **Surface Sidebar** (#26262a, L≈0.27): 侧边栏背景。与基座保持可感知的明度差，分区靠这一档之差暗示，不加边框。
- **Surface Card** (#2e2e33, L≈0.30): 卡片、输入框、内嵌容器。
- **Surface Elevated** (#38383e, L≈0.34): 悬浮层——下拉、tooltip、浮起按钮。
- **Surface Pressed** (#45454c, L≈0.39): 按压/选中态表面。
- **Ink Primary** (#f4f4f5): 主文字，深色表面上的最高对比。
- **Ink Secondary** (#d4d4d8): 次要文字、正文。
- **Ink Tertiary** (#a1a1aa): 辅助说明、图标默认色（在 Elevated 上实测 4.54:1，刚好守住 4.5:1——不得再往暗调）。
- **Ink Disabled** (#71717a): 禁用态文字。仅用于真正的禁用元素（WCAG 豁免）；可交互文字禁用此色。
- **Ink Placeholder** (#9a9aa2): 输入框 placeholder 专用（实测 5.95:1 on Surface Base、4.84:1 on Surface Card，双达标）。2026-08-05 从 #8e8e96 提亮：旧值在 Card 表面上仅 4.15:1，低于 4.5:1 底线。
- **Scrim White 5/10** (#ffffff0d / #ffffff1a): 白色透明度纱层，用于列表选中、hover 底色——玻璃体系里"提亮"的唯一方式。

### 状态色
- Success (#22c55e) / Warning (#f59e0b) / Error (#ef4444) / Info (#2563eb)：仅用于语义状态，不做装饰。
- **Error Text** (#f87171): 深色表面上需要错误「文字」时（内联错误条、加载失败说明）使用的提亮变体（实测 ≥5.9:1 on Surface Base）；Error 原色直接作文字对比度不达标，仅用于图标/底色语义，不作正文。

### 浅色主题（[data-theme='light'] 镜像 token）
浅色是深色系统的明度镜像：zinc 浅档（50→400）反向映射表面五档，文字换深档（900/700/600），品牌与状态色换深档保对比。同一语义、同一步骤、同一色相，只有方向相反。

- **Light Surface Base** (#ffffff): 浅色主背景基座。2026-08-06 从 #fafafa 提亮为纯白——与 sidebar 的 OKLCH L 差从 0.016 拉到 0.032，Even Tiers 达标，浅色系基座为最亮档（镜像深色基座最暗）。
- **Light Surface Sidebar / Card / Elevated / Pressed** (#f4f4f5 / #e4e4e7 / #d4d4d8 / #a1a1aa): 五档表面反向映射，档差与深色对称（相邻差 ≥0.03 OKLCH L，镜像 Even Tiers）。
- **Light Ink Primary / Secondary / Tertiary** (#18181b / #3f3f46 / #52525b): 浅底上的文字档，Tertiary 在 Card 上实测 ≥5.4:1。
- **Light Ink Placeholder** (#65656e): 浅色 placeholder 专用（实测 5.53:1 on Base、4.55:1 on Card，双达标）。2026-08-06 从 #71717a 加深：旧值在 Card 表面上仅 3.81:1。
- **Light Signal Indigo** (#6366f1): 品牌色在浅色下保持原值（白底 4.8:1 达标）。
- **Light Signal Indigo Light** (#4f46e5, indigo-600): **浅色下品牌文字必须用深档**——原 #818cf8 在浅底对比不足，禁止跨主题复用。
- **Light Scrim Black 5/10** (#0000000d / #0000001a): 浅色纱层镜像——"提亮"在浅底不可用，翻转为黑色透明度系。存量 `bg-white/N`、`border-white/N` 类在浅色下经类级覆盖自动翻黑（见 Do's）。
- **Light 状态色**: Success (#16a34a) / Warning (#d97706) / Error (#dc2626)：功能色换深档保证浅底 ≥4.5:1；Error Text 在浅色下直接用深档 (#dc2626)。
- **Light 语法/分类深档色**（light-syntax-*）: 存量彩色浅档文字（blue-300/400、emerald-300、amber-300 等）与分类图形色（文件类型图标、数据圆点、JSON 语法高亮）的浅色深档映射：blue #2563eb、green #16a34a、emerald #059669、red #dc2626、amber #d97706、yellow #b45309、violet #7c3aed、purple #9333ea、rose #e11d48、cyan #0891b2、teal #0d9488、orange #ea580c、sky #0284c7、pink #db2777、slate #64748b。文字场景 ≥4.5:1，图形场景 ≥3:1。

### 浅色类级覆盖机制（2026-08-06 全面补齐）
浅色兼容不走逐组件改写，而是在 index.css 用 `[data-theme='light']` 类级覆盖集中翻转存量深色类：

- **白纱文字**：`text-white/N`（含 hover/placeholder 变体）按档位映射语义墨阶——80~90→Ink Primary、60~70→Secondary、40~50→Tertiary、25~35→Placeholder；纯 `text-white` 翻 Primary，但品牌/状态色按钮（`bg-blue-600`、`bg-violet-500`、`bg-app-status-info`、`bg-app-status-error/90`）与暗幕（`bg-black/80` 图片放大态）内的白字由恢复规则保留。
- **彩色浅档文字**：`text-{blue|green|red|yellow|amber|emerald|violet|purple|rose|cyan|orange|sky}-200~400`（含 hover、alpha、任意值 `text-[#...]`、prose 变体）统一换 light-syntax-* 深档。
- **深色纱底徽章**：`bg-{red|emerald}-900/30` 翻同色相 12% 浅纱，配深档文字。
- **分隔线/边框**：`divide-white/5`、`focus:border-white/20~25` 翻黑纱。
- **text-zinc-500**：浅色下对齐 Placeholder。
- **prose-invert 回翻**：聊天 Markdown 的 invert 变量换回浅底墨阶，行内代码底换黑纱。
- **prose 之外的 JSON 语法色**：`--json-*` 变量承载（ClipboardDetail 内联引用），与 JsonTreeView 的 Tailwind 类覆盖同值，两处 JSON 渲染保持同一副面孔。
- **分类/图形标识色**：`--cat-*` 变量承载（Everything 文件图标、数据空间圆点），浅色换深档。
- **阴影**：tailwind.config.js 把 `shadow-lg/xl/2xl` 映射 `--app-shadow-*` 词表，浅色自动降档。
- **原生控件**：`:root` 声明 `color-scheme`，日期选择器等系统控件随主题。
- **防闪屏**：index.html 内联脚本在 React 挂载前预读 localStorage 缓存的主题模式（`flowhub-theme-mode`，由 ThemeController 写入）并解析 `prefers-color-scheme`，消除首帧深色闪屏。
- **陪伴 Toast 跟随主题**：companion-toast.html 同款内联脚本（与主窗口同 origin 共享 localStorage），组件的 `bg-zinc-900/95` 经 zinc 映射 + Tailwind color-mix 自动换浅色，`text-white/*` 由类级覆盖翻墨阶。
- **导出图片跟随主题**：JSON Canvas 导出（jsonCanvas.ts PALETTE_DARK/LIGHT）与 Markdown 导出（export.ts STYLE_CONTENT_*，react-markdown + rehype-highlight 渲染，hljs 补丁深/浅双套内联）均读 `document.documentElement.dataset.themeFamily` 出对应明暗族的图片。

### 主题族架构与橘子海（2026-08-06）
外观系统升级为两层：`data-theme` 是具体主题（dark / light / orange-sea），`data-theme-family` 是明暗族（dark / light）。全部浅色类级覆盖挂 `[data-theme-family='light']`，深色族新增主题（如橘子海）对覆盖层零改动。新主题登记三处：`ThemeController.tsx` 的 `THEME_FAMILY`、index.css 的 `[data-theme='<id>']` token 块、两个 html 防闪屏脚本的 FAMILY 映射。`theme=system` 只在 zinc dark/light 间跟随，变体主题一律显式选择。

**橘子海（orange-sea，深色族）**：暮色氛围变体——青相深色表面（#1a2024→#414b51 五档，档差节奏同深色族）浮在暖橙→亮青的海面渐变上（2026-08-12 暖化/提亮：主渐变 #553521→#384944→#234c59，天橙光晕 rgb(240 120 52)、海底光晕 rgb(46 130 148)、30% 暗角）。墨阶暖白纸透青灰尾（#f5f2eb / #dbd8cf / #a9ada7 / #71766f / placeholder #949a92 双达标）；品牌橘 #fb8432 点睛（选中文字用更亮的 #fdae6c，≈9:1），海青 #2dd4bf 作第二品牌色；主按钮实体底用深橘 #c2410c（白字 5.18:1，hover #9a3412）。海面渐变由 --app-panel-bg 承担（逐层 fixed，--app-panel-alpha 乘进色标随全局透明度滑杆；勿挂 body，会被不透明面板盖死），放弃 OS 材质穿透——材质即暮色，是本系统「Material-First」的极限表达。设置页主题预览卡（GeneralSettings.tsx）按主渐变三色 + 品牌橘硬编码示意，调色时同步。

### Named Rules
**The One Voice Rule.** Signal Indigo 在任何单屏面积 ≤10%。它的稀缺性就是它的意义——满屏靛蓝等于没有品牌。

**The Zinc Monolith Rule.** 背景分层只允许在 zinc 灰阶内上下浮动一档（base → sidebar → card → elevated）。禁止引入灰阶以外的表面色；需要"更亮"时用白色纱层（Scrim White 5/10），不是新颜色。

**The Even Tiers Rule（深色）.** 相邻表面档的明度差必须可感知（OKLCH L 差 ≥0.03）。档位挤在一起的灰阶等于没有分层——如果要眯眼才能分清 sidebar 和 base，该做的是拉开档差，不是加边框。

**The Mirror Rule.** 浅色主题是深色系统的明度镜像：同 zinc 色系、同档差、同语义，方向相反。禁止为浅色引入深色系统没有的新色相或新表面色；浅色无法表达时，回到深色找对应物，而不是发明。

**The Black Scrim Rule.** 浅色表面上的纱层一律用黑色透明度系（Scrim Black 5/10 镜像 Scrim White 5/10）。白色纱层在浅底上不可见，等于没有反馈。

**The Deep Brand Rule.** 浅色下品牌与状态文字的对比度必须重新验证：Signal Indigo Light 换深档 (#4f46e5)、Error Text 换深档 (#dc2626)、Warning 换深档 (#d97706)。深色下成立的对比度在浅色下不成立，跨主题复用色值即违规。

## 3. Typography

**Display / Body Font:** 全窗口共用系统字体 `Segoe UI Variable / Segoe UI / Microsoft YaHei UI / sans-serif`。字体、焦点和基本尺寸由 `src/styles/desktop.css` 维护，避免工作台与主窗产生两套视觉语言。

**Label/Mono Font:** 标签使用系统字体；代码场景使用编辑器已有等宽栈。

**Character:** 字重使用 400 / 500 / 600，不用合成粗体。无需网络字体或加载打包字体来完成窗口首次呈现。历史 HarmonyOS 字体文件保留在资源目录，本轮不做资产清理。

### Hierarchy
- **Display** (400, 18px, 1.4): 唯一职责是启动器搜索框。它是全应用最大的字级——这是工具，不是落地页。
- **Title** (600, 14px, 1.4): 区块标题（如"最近使用"），配 Ink Tertiary 降低存在感，让内容成为主角。
- **Body** (400, 14px, 1.6): 正文、按钮文字、列表主行。
- **Label** (400, 12px, 1.3): 辅助标签、网格项名称、次级操作。最小用到 10px 仅限聊天 mode 标签等微标识，且必须配 600 字重。

### Named Rules
**The System Stack Rule.** UI 与正文统一采用系统字体，代码采用等宽字体。导出文字使用同一栈；不引入远程字体请求。

**The 18px Ceiling Rule.** 界面文字上限 18px。需要更强层级时，用字重（400→600）与灰阶（Tertiary→Primary）解决，不是放大字号。

## 4. Elevation

本系统是"材质优先"的混合方案：OS 窗口材质（Mica/Acrylic/Blur）负责窗口与桌面的分层；CSS 阴影只负责元素的状态反馈。表面静止时是平坦的——没有常驻投影的卡片。

### Shadow Vocabulary
- **Resting** (`0 2px 8px rgba(0,0,0,0.2)`): 极少量用于需要微弱浮起的静态元素，如 tooltip（`0 4px 12px rgba(0,0,0,0.2)`）。
- **Search Bar** (`0 4px 24px rgba(0,0,0,0.2)` + 1px 白色 5% 描边): 启动器搜索栏专用，应用唯一的"主角"阴影。
- **Elevated** (`0 8px 32px rgba(0,0,0,0.3)`): 下拉菜单、弹出层。
- **Modal** (`0 25px 60px rgba(0,0,0,0.6)`): 模态与玻璃覆盖层，全应用最重阴影，只许出现在模态。

### Named Rules
**The Flat-At-Rest Rule.** 表面静止时平坦。阴影是对状态（hover、浮起、模态）的响应，不是装饰。如果你给一个静止元素加阴影"让它更立体"，方向就错了——用灰阶抬升表面色。

**The Material-First Rule.** 分层的第一手段是窗口材质与灰阶差，不是 box-shadow。阴影词表只有四档，超出即违规。

浅色主题阴影：浅底阴影可见度更高，四档 alpha 各降一档（SM 0.2→0.08、MD 0.2→0.10、LG 0.3→0.12、XL 0.6→0.20），值由 `--app-shadow-*` 变量承载，随主题自动切换。

## 5. Components

组件整体手感：**精致而克制**。反馈明确（hover 必有响应、时长 ≤200ms），但绝不炫技——没有弹性曲线、没有炫目粒子，细节打磨体现在圆角一致、焦点可见、字距得当。

### Buttons
- **Shape:** 统一 6px 控件圆角（rounded-md）；图标按钮同形等边（w-7~w-9 方形或圆形 profile 按钮）。
- **Primary:** Action Blue 底 + 白字，padding 8px 16px，hover 加深至 Action Blue Deep。每屏至多一个 Primary。
- **Ghost:** 透明底 + Ink Tertiary 字，hover 铺 Scrim White 10 底并提亮至 Ink Primary。工具栏、次级操作的默认形态。
- **Hover / Focus:** 全部 200ms 内完成的色彩过渡；键盘焦点必须有可见焦点态，不得依赖 outline: none 后无替代。

### Chips / Tags
- 6px 圆角小标签（rounded-sm），10–12px 字号，语义色 10–20% 透明度底 + 同色相亮字。只承载分类/状态信息，不做装饰。

### Cards / Containers
- **Corner Style:** 12px 圆角（panel-glass）；内嵌卡片 8–12px。
- **Background:** Surface Card 或玻璃面板（70% Surface Base + backdrop blur）。
- **Shadow Strategy:** 遵守 Flat-At-Rest——静止无阴影。
- **Border:** 1px 白色 5%（玻璃面板）或 30% 灰阶边框（实体容器），二选一，不叠加。
- **Internal Padding:** 12–16px。

### Inputs / Fields
- 搜索框是无框的：透明底、18px Display 字级、placeholder 用 Ink Placeholder，焦点靠存在本身而非边框发光。
- 表单输入框：Surface Card 底 + 1px 灰阶边框，focus 时边框提亮至 50% 灰阶或 Action Blue；Error 态用 Error 红边框 + Error Text 红字说明。

### Navigation
- 应用内导航当前为即时切换；视图过渡的目标形态是 300ms 透明度 + 0.98→1 缩放（Fluent 连贯感），尚未接线实现。
- 侧边栏项：Ghost 按钮形态，选中铺 Scrim White 10；图标默认 Ink Tertiary，hover/选中提亮。

### Lists
- 列表项 8px 圆角、12px 内边距；选中铺 Scrim White 10，不用边框或左侧色条标示选中。
- hover 必有响应（底色或图标提亮），150–200ms 过渡。

### Tooltip
- Surface Elevated 底、5px 圆角、4px 8px 内边距、12px 字号、8px 背景模糊。单行不换行，纯信息不交互。

### Toast / 陪伴弹窗
- 独立小窗：zinc-900 95% 底 + backdrop blur、12px 圆角、1px 白色 10% 描边、Modal 级阴影。动作按钮遵循 Primary/Ghost 分工。

## 6. Do's and Don'ts

### Do:
- **Do** 用字重与灰阶建立层级；Ink Tertiary 的 14px 600 比 20px 大标题更符合本系统。
- **Do** 让表面分层可感知：相邻档明度差 ≥0.03 OKLCH L（The Even Tiers Rule）。分层看不出来等于没有分层，但永远用明度差解决，不用新颜色。
- **Do** 让选中态统一用 Scrim White 10 铺底——列表、侧边栏、网格项共用同一种"被选中的样子"。
- **Do** 把品牌时刻留给 Signal Indigo：选中项文字、关键确认、品牌标识。一屏一处。
- **Do** 动画控制在 150–300ms、ease-out 或 cubic-bezier(0.4,0,0.2,1)；`prefers-reduced-motion` 下降级为交叉淡入或即时切换。
- **Do** 保持 placeholder 与次要文字对比度 ≥4.5:1；深色玻璃背景上先验证再提交。
- **Do** 优先使用 Tailwind 语义 token（app-bg / app-text / app-border / app-brand），与 index.css 的 CSS 变量保持一致。
- **Do** 写浅色主题时把存量 white-alpha 类翻转为黑纱：类级覆盖（`[data-theme='light'] .bg-white\/10` 等）已在 index.css，新代码直接引用语义变量（app-bg-hover / app-alpha-*），不要再用裸 `bg-white/N`。
- **Do** 在浅色下重新验证对比度：品牌文字用 Light Signal Indigo Light (#4f46e5)、状态文字用浅色深档，正文保持 ≥4.5:1。

### Don't:
- **Don't** 引入 SaaS 营销风：大标题、大圆角（>16px）、大面积留白构图、hero 区。这是工具，不是落地页。
- **Don't** 制造 AI 花哨感：渐变文字（background-clip: text）、满屏渐变、霓虹色、无目的玻璃拟态、装饰性粒子。
- **Don't** 滑向企业后台感：密不透风的表格控件堆叠、无边距的表单墙、12 列栅格式仪表盘。
- **Don't** 滑向游戏外设软件感：RGB 控制中心式的高对比撞色、发光边框、性能仪表盘式面板堆砌。这是效率工具，不是灯控台。
- **Don't** 卡片套卡片。容器内需要分区时用间距与灰阶差，嵌套卡片永远错误。**例外**：承载状态语义的行内底色（如「待处理/需行动」条目的 `bg-white/5` 强调）不是装饰嵌套，允许使用——它回答的是「这条需要我处理」，而非「让层级更立体」。
- **Don't** 用侧边色条（border-left/right >1px 的彩色条纹）标示选中或分类。
- **Don't** 给静止元素加常驻阴影；违反 Flat-At-Rest Rule。
- **Don't** 超过 18px 字级；违反 18px Ceiling Rule。
- **Don't** 引入 Web 字体；违反 System Stack Rule。
- **Don't** 为浅色主题发明新色相或新表面色；违反 Mirror Rule——浅色是镜像，不是新设计。
- **Don't** 在浅色下沿用深色系纱层（bg-white/N 不翻黑 = 无反馈）；违反 Black Scrim Rule。
- **Don't** 跨主题复用深色下验证过的品牌/状态色值（#818cf8 浅底、#f87171 浅底均不达标）；违反 Deep Brand Rule。
