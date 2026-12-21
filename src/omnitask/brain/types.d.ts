export type AutonomyMode = "guide" | "dry_run" | "supervised" | "autonomous";
export type PriorityLevel = "critical" | "normal" | "background";
export type ScheduleType = "once" | "cron" | "interval" | "chain" | "folder" | "window" | "webhook";
export type RunStatus = "queued" | "running" | "paused" | "completed" | "failed" | "stopped";
export type VerifyStatus = "verified" | "recovered" | "failed" | "simulated" | "guided";
export type IncidentStatus = "open" | "coached" | "dismissed";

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
  summary: string;
  playbook: LivingSkillPlaybook;
  allowOsUtilities: boolean;
  maxSteps: number;
  createdAt: string;
  updatedAt: string;
}

export interface LearnedRuleRecord {
  id: string;
  jobId: string;
  situation: string;
  behavior: string;
  source: "interrupt" | "incident" | "manual" | "chat";
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface IncidentRecord {
  id: string;
  runId: string;
  jobId: string;
  stepIndex: number;
  title: string;
  context: Record<string, unknown>;
  screenshotPath: string | null;
  status: IncidentStatus;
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
