export type AutonomyMode = "guide" | "dry_run" | "supervised" | "autonomous";
export type ExecutionMode = "standard" | "live";
export type PriorityLevel = "critical" | "normal" | "background";
export type ScheduleType = "once" | "cron" | "interval" | "chain" | "folder" | "window" | "webhook";
export type NavTab = "jobs" | "schedule" | "logs" | "settings";

export interface SkillStage {
  id: string;
  title: string;
  intent: string;
  guidance: string;
  verifyCondition: string;
  parameters: string[];
}

export interface LivingSkillPlaybook {
  goal: string;
  context: string;
  stages: SkillStage[];
  adaptabilityNotes: string[];
  errorPolicy: string;
}

export interface JobRecord {
  id: string;
  name: string;
  autoNamed: boolean;
  pinned: boolean;
  autonomyMode: AutonomyMode;
  executionMode: ExecutionMode;
  summary: string;
  playbook: LivingSkillPlaybook;
  allowOsUtilities: boolean;
  maxSteps: number;
  createdAt: string;
  updatedAt: string;
}

export interface MessageRecord {
  id: string;
  jobId: string;
  role: "user" | "assistant";
  kind: string;
  content: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface LearnedRuleRecord {
  id: string;
  jobId: string;
  situation: string;
  behavior: string;
  source: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RunRecord {
  id: string;
  jobId: string;
  triggerSource: string;
  autonomyMode: AutonomyMode;
  status: string;
  summary: string;
  errorMessage: string | null;
  startedAt: string;
  endedAt: string | null;
}

export interface RunStepRecord {
  id: string;
  runId: string;
  stepIndex: number;
  observeSummary: string;
  thinkReason: string;
  action: Record<string, unknown>;
  expectedPostcondition: string;
  verifyStatus: string;
  verifyDetail: string;
  screenshotPath: string | null;
  memorySnapshot: Record<string, unknown>;
  durationMs: number;
  createdAt: string;
}

export interface IncidentRecord {
  id: string;
  runId: string;
  jobId: string;
  stepIndex: number;
  title: string;
  context: Record<string, unknown>;
  screenshotPath: string | null;
  status: "open" | "coached" | "dismissed";
  resolvedRuleId: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface ScheduleRecord {
  id: string;
  jobId: string;
  type: ScheduleType;
  config: Record<string, unknown>;
  priority: PriorityLevel;
  maxRuntimeMs: number;
  retryPolicy: { maxRetries: number; backoffMs: number };
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: string | null;
}

export interface QueueItemSummary {
  id: string;
  jobId: string;
  scheduleId: string | null;
  priority: PriorityLevel;
  triggerReason: string;
  startedAt?: string | null;
  enqueuedAt?: string;
  attempt: number;
}

export interface SchedulerStatus {
  paused: boolean;
  queue: {
    paused: boolean;
    active: QueueItemSummary | null;
    queued: QueueItemSummary[];
  };
  nextScheduled: {
    scheduleId: string;
    jobId: string;
    jobName: string;
    nextRunAt: string;
    priority: PriorityLevel;
  } | null;
  webhookUrl: string | null;
}

export interface ProtocolDescriptor {
  id: string;
  label: string;
  category: "local" | "cloud" | "custom";
  defaultBaseUrl: string;
  requiresApiKey: boolean;
  supportsVision: boolean;
  supportsTools: boolean;
  endpointHint: string;
}

export interface LLMConfigView {
  protocol: string;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
}

export interface LLMProfile {
  id: string;
  name: string;
  protocol: string;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
}

export interface LLMRoles {
  standard: string;
  live: string;
  reasoning: string;
  fallback: string;
}

export interface RoleMeta {
  id: keyof LLMRoles;
  label: string;
  description: string;
}

export interface CustomSkillRecord {
  id: string;
  name: string;
  description: string;
  runtime: "python" | "node" | "powershell" | string;
  entryFile: string;
  argsHint: string;
  tags: string;
  packages: string[];
  createdByJobId: string | null;
  useCount: number;
  failCount: number;
  lastVerifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SkillRuntimesInfo {
  skillsDir: string;
  python: { version: string; venv: boolean } | null;
  node: { version: string } | null;
  powershell: { version: string } | null;
}

export interface AudioStatus {
  available: boolean;
  mode: "local-whisper" | "windows-offline-speech" | "web-speech-fallback";
  endpoint: string;
  message: string;
}

export interface TraceEntry {
  atMs: number;
  label: string;
  detail?: string;
}

export interface InteractionPrefs {
  showVirtualCursor: boolean;
  moveRealCursor: boolean;
  cursorSpeed: number;
  humanCursorPath: boolean;
  showClickRipple: boolean;
  keepCursorVisible: boolean;
  humanTyping: boolean;
  typingWpm: number;
  typingJitter: number;
}

export interface KnowledgeEntry {
  id: string;
  topic: string;
  category: string;
  keywords: string;
  content: string;
  source: string;
  sourceUrl: string | null;
  useCount: number;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProcedureRecord {
  id: string;
  jobId: string;
  stageId: string;
  windowHint: string;
  actions: Array<Record<string, unknown>>;
  successCount: number;
  failCount: number;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BootstrapPayload {
  version: string;
  platform: string;
  jobs: JobRecord[];
  schedules: ScheduleRecord[];
  runs: RunRecord[];
  incidents: IncidentRecord[];
  schedulerStatus: SchedulerStatus;
  recording: boolean;
  protocols: ProtocolDescriptor[];
  llmConfig: LLMConfigView;
  llmProfiles: LLMProfile[];
  llmRoles: LLMRoles;
  roleMeta: RoleMeta[];
  skillsDir: string;
  audioStatus: AudioStatus;
  settings: {
    theme: "dark" | "light";
    hotkey: string;
    startAtLogin: boolean;
    schedulerPaused: boolean;
    whisperPort: number;
    defaultAutonomyMode: AutonomyMode;
    defaultExecutionMode: ExecutionMode;
    hasCompletedOnboarding: boolean;
    hideWindowDuringRuns: boolean;
    allowWebResearch: boolean;
    enableFastPath: boolean;
    allowAutoFallback: boolean;
    allowSelfBuiltSkills: boolean;
    interactionPrefs: InteractionPrefs;
  };
}

export interface JobDetailPayload {
  job: JobRecord;
  messages: MessageRecord[];
  rules: LearnedRuleRecord[];
  schedules: ScheduleRecord[];
  workingMemory: { runId: string | null; entries: Record<string, unknown> };
  runs: RunRecord[];
  incidents: IncidentRecord[];
}
