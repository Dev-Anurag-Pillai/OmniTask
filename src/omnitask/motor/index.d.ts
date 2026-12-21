export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface WindowInfo {
  id: string;
  handle?: string;
  title: string;
  pid: number;
  processName?: string;
  bounds?: Rect;
  isActive?: boolean;
  isMinimized?: boolean;
}

export interface ControlElement {
  id: string;
  role: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  state?: boolean;
  number?: number;
}

export interface ScreenCaptureOptions {
  mode?: "display" | "window" | "crop";
  displayId?: string;
  windowId?: string;
  includeControls?: boolean;
  includeEditControls?: boolean;
  includeBadges?: boolean;
  includeOcr?: boolean;
  cropBox?: { x: number; y: number; w: number; h: number };
}

export interface ScreenCaptureResult {
  image: string; // data URL (JPEG/PNG)
  bounds: Rect;
  scaleFactor: number;
  activeWindow: WindowInfo | null;
  controls: ControlElement[];
  badges?: Array<{ number: number; x: number; y: number; controlId: string }>;
  ocrText?: string;
  timestamp: number;
}

export interface PointerHighlight {
  action: "box" | "label" | "line" | "pointer";
  x: number;
  y: number;
  w?: number;
  h?: number;
  text?: string;
  slow?: boolean;
}

export interface DragOptions {
  steps?: number;
  stepDelayMs?: number;
  button?: "left" | "right";
}

export interface LLMProtocolDescriptor {
  id: string;
  label: string;
  category: "local" | "cloud" | "custom";
  defaultBaseUrl: string;
  requiresApiKey: boolean;
  supportsVision: boolean;
  supportsTools: boolean;
  endpointHint: string;
}

export interface LLMMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | Array<Record<string, unknown>>;
  tool_call_id?: string;
  tool_calls?: Array<Record<string, unknown>>;
}

export interface LLMToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface LLMRequest {
  protocol: string;
  baseUrl?: string;
  apiKey?: string;
  model: string;
  messages: LLMMessage[];
  tools?: LLMToolDefinition[];
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  jsonMode?: boolean;
}

export interface LLMResponse {
  text: string;
  toolCalls: Array<{
    id: string;
    name: string;
    arguments: Record<string, unknown>;
  }>;
  raw?: unknown;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
  };
}

export interface ConfirmationRequest {
  kind: "click" | "type" | "press" | "delete" | "send" | "pay" | "utility" | "custom";
  title: string;
  details?: string;
  previewImage?: string;
  riskLevel?: "low" | "medium" | "high";
  signal?: AbortSignal;
}

export interface OmniMotor {
  captureScreen(options?: ScreenCaptureOptions): Promise<ScreenCaptureResult>;
  diffFrames(beforeDataUrl: string, afterDataUrl: string, area?: { x: number; y: number; w: number; h: number }): boolean;
  probeControlAt(point: Point): Promise<ControlElement | null>;
  pointer: {
    move(point: Point, options?: { virtualOnly?: boolean; slow?: boolean }): Promise<void>;
    click(point: Point, options?: { button?: "left" | "right"; count?: number; virtual?: boolean }): Promise<void>;
    doubleClick(point: Point, options?: { virtual?: boolean }): Promise<void>;
    rightClick(point: Point, options?: { virtual?: boolean }): Promise<void>;
    drag(from: Point, to: Point, options?: DragOptions): Promise<void>;
    scroll(dy: number, point?: Point): Promise<void>;
    highlight(mark: PointerHighlight): void;
    showBadges(points: Array<{ x: number; y: number }>): void;
    clearMarks(): void;
  };
  keyboard: {
    type(text: string): Promise<void>;
    press(chord: string): Promise<void>;
  };
  apps: {
    listWindows(): Promise<WindowInfo[]>;
    getActiveWindow(): Promise<WindowInfo | null>;
    focusWindow(target: string | { pid?: number; handle?: string; titlePattern?: string }): Promise<boolean>;
    launchApp(target: string, args?: string[]): Promise<{ launched: boolean; name: string }>;
  };
  audio: {
    status(): Promise<{
      available: boolean;
      mode: "local-whisper" | "web-speech-fallback";
      endpoint: string;
      message: string;
    }>;
    startServer(): Promise<string | null>;
    transcribeWav(wavDataUrl: string, options?: { language?: string; signal?: AbortSignal }): Promise<string>;
    stopServer(): void;
  };
  llm: {
    listProtocols(): LLMProtocolDescriptor[];
    listModels(config: { protocol: string; baseUrl?: string; apiKey?: string; signal?: AbortSignal }): Promise<string[]>;
    testConnection(config: { protocol: string; baseUrl?: string; apiKey?: string; model?: string; signal?: AbortSignal }): Promise<{ ok: boolean; message: string; models: string[] }>;
    complete(request: LLMRequest): Promise<LLMResponse>;
  };
  safety: {
    armEscape(handler: () => void): void;
    disarmEscape(): void;
    isArmed(): boolean;
    abort(reason?: string): void;
    resetAbort(): AbortSignal;
    isAborted(): boolean;
    getSignal(): AbortSignal;
    snapshotHands(): { clicks: number | null; strokes: number | null };
    checkTakeover(baseline?: { clicks: number | null; strokes: number | null }): boolean;
    requestConfirmation(request: ConfirmationRequest): Promise<boolean>;
  };
  dispose(): void;
}
