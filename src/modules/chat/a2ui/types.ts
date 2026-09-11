// A2UI v1.0 协议类型（与后端 a2ui.rs 校验器、render_ui 工具描述对齐）
// v1.0 与 v0.9 的唯一差异：createSurface 可内联 components/dataModel 一条消息建面

export interface A2uiTheme {
  primaryColor?: string;
  iconUrl?: string;
  agentDisplayName?: string;
}

export interface A2uiComponentDef {
  id: string;
  component: string;
  weight?: number;
  [prop: string]: unknown;
}

export interface A2uiMessage {
  version: string;
  createSurface?: {
    surfaceId: string;
    catalogId?: string;
    theme?: A2uiTheme;
    sendDataModel?: boolean;
    /** v1.0 内联形态：创建时直接携带组件表 */
    components?: A2uiComponentDef[];
    /** v1.0 内联形态：创建时直接携带数据模型 */
    dataModel?: unknown;
  };
  updateComponents?: { surfaceId: string; components: A2uiComponentDef[] };
  updateDataModel?: { surfaceId: string; path?: string; value?: unknown };
  deleteSurface?: { surfaceId: string };
}

/** jarvis:surface 事件负载 / chat_messages(content_type='a2ui') 的 content 结构 */
export interface SurfacePayload {
  sessionId?: number;
  surfaceId: string;
  messages: A2uiMessage[];
}

/** 消息数组应用后的 surface 快照（组件表 + 服务端数据模型） */
export interface SurfaceState {
  surfaceId: string;
  created: boolean;
  deleted: boolean;
  theme?: A2uiTheme;
  sendDataModel: boolean;
  components: Record<string, A2uiComponentDef>;
  dataModel: unknown;
}

/** 动态值：字面量 | 数据绑定 | 函数调用（checks/formatString 的 args 同构） */
export type DynamicValue =
  | string
  | number
  | boolean
  | null
  | { path: string }
  | { call: string; args?: Record<string, unknown> };

export interface A2uiCheck {
  call?: string;
  condition?: { call: string; args?: Record<string, unknown> };
  args?: Record<string, unknown>;
  message?: string;
}

export interface A2uiAction {
  /** event 型：按钮点击组装「用户操作」文本走聊天回传（LLM 语义代理） */
  event?: {
    name: string;
    context?: Record<string, unknown>;
  };
  /** invoke 型：直接调用 Tauri command（绕过 LLM），command 必须在后端白名单内 */
  invoke?: {
    command: string;
    args?: Record<string, unknown>;
  };
}
