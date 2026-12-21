const FORMAT_VERSION = "omnitask.job.v1";

function exportJobBundle(memory, jobId) {
  const job = memory.getJob(jobId);
  if (!job) throw Error(`Job not found: ${jobId}`);
  return {
    format: FORMAT_VERSION,
    exportedAt: new Date().toISOString(),
    job: {
      name: job.name,
      summary: job.summary,
      autonomyMode: job.autonomyMode,
      allowOsUtilities: job.allowOsUtilities,
      maxSteps: job.maxSteps,
      playbook: job.playbook,
    },
    learnedRules: memory.listRules(jobId, { includeInactive: true }).map((r) => ({
      situation: r.situation,
      behavior: r.behavior,
      source: r.source,
      active: r.active,
    })),
    schedules: memory.listSchedules({ jobId }).map((s) => ({
      type: s.type,
      config: s.config,
      priority: s.priority,
      maxRuntimeMs: s.maxRuntimeMs,
      retryPolicy: s.retryPolicy,
      enabled: false, // Imported schedules start disabled until user confirms.
    })),
  };
}

function importJobBundle(memory, bundle) {
  if (!bundle || typeof bundle !== "object" || bundle.format !== FORMAT_VERSION) {
    throw Error("Invalid .omnitask.json file format.");
  }
  if (!bundle.job || typeof bundle.job.name !== "string") {
    throw Error("Imported bundle is missing job definition.");
  }

  const job = memory.createJob({
    name: bundle.job.name,
    autoNamed: false,
    summary: bundle.job.summary || "",
    autonomyMode: bundle.job.autonomyMode || "supervised",
    allowOsUtilities: false, // Safety default: require explicit opt-in after import.
    maxSteps: bundle.job.maxSteps || 25,
    playbook: bundle.job.playbook || {},
  });

  for (const r of Array.isArray(bundle.learnedRules) ? bundle.learnedRules : []) {
    if (r?.situation && r?.behavior) {
      memory.addRule(job.id, {
        situation: r.situation,
        behavior: r.behavior,
        source: r.source || "manual",
        active: r.active !== false,
      });
    }
  }

  for (const s of Array.isArray(bundle.schedules) ? bundle.schedules : []) {
    if (s?.type) {
      memory.createSchedule({
        jobId: job.id,
        type: s.type,
        config: s.config || {},
        priority: s.priority || "normal",
        maxRuntimeMs: s.maxRuntimeMs || 600_000,
        retryPolicy: s.retryPolicy || { maxRetries: 1, backoffMs: 5000 },
        enabled: false,
      });
    }
  }

  return job;
}

function exportJobMarkdown(memory, jobId) {
  const job = memory.getJob(jobId);
  if (!job) throw Error(`Job not found: ${jobId}`);
  const rules = memory.listRules(jobId);
  const lines = [
    `# ${job.name}`,
    "",
    job.summary ? `> ${job.summary}` : "",
    "",
    `- **Autonomy Mode:** \`${job.autonomyMode}\``,
    `- **OS Utilities Allowed:** \`${job.allowOsUtilities}\``,
    `- **Max Steps:** \`${job.maxSteps}\``,
    "",
    "## Goal",
    job.playbook?.goal || "_Not defined yet._",
    "",
    "## Context",
    job.playbook?.context || "_General desktop environment._",
    "",
    "## Semantic Stages",
  ];

  const stages = job.playbook?.stages || [];
  if (!stages.length) {
    lines.push("_No stages compiled yet._");
  } else {
    stages.forEach((s, i) => {
      lines.push(
        `### ${i + 1}. ${s.title}`,
        `- **Intent:** ${s.intent}`,
        `- **Guidance:** ${s.guidance}`,
        `- **Verify:** ${s.verifyCondition}`,
        s.parameters?.length ? `- **Parameters:** ${s.parameters.join(", ")}` : "",
        "",
      );
    });
  }

  lines.push("## Permanent Rules");
  if (!rules.length) {
    lines.push("_None learned yet._");
  } else {
    for (const r of rules) {
      lines.push(`- **WHEN** ${r.situation} **-> DO** ${r.behavior}`);
    }
  }

  lines.push("", "## Error Policy", job.playbook?.errorPolicy || "_Default pause & incident log._", "");
  return lines.filter((l) => l !== undefined).join("\n");
}

module.exports = {
  FORMAT_VERSION,
  exportJobBundle,
  importJobBundle,
  exportJobMarkdown,
};
