const { uid } = require("./db");
const { searchKnowledge, formatKnowledgeForPrompt } = require("./knowledge");
const { formatUserFoldersLine } = require("../motor/apps");
const { isQuotaError } = require("../motor/llm/router");

const RUN_INTENT_RE = /^(?:please\s+)?(?:run|start|execute)(?:\s+(?:this|the))?(?:\s+job|\s+task|\s+workflow|\s+it)?(?:\s+now)?[.!]*$/i;

function isRunCommand(text) {
  return RUN_INTENT_RE.test(String(text || "").trim());
}

function extractJsonObject(rawText) {
  const text = String(rawText || "").trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidate = fenced ? fenced[1].trim() : text;
  const first = candidate.indexOf("{");
  const last = candidate.lastIndexOf("}");
  if (first === -1 || last <= first) return null;
  try {
    return JSON.parse(candidate.slice(first, last + 1));
  } catch {
    return null;
  }
}

function autoNameFromText(instruction) {
  const clean = String(instruction || "")
    .replace(/[\r\n]+/g, " ")
    .replace(/^(please|can you|i want you to|teach you to|help me)\s+/i, "")
    .trim();
  if (!clean) return "Untitled Job";
  const words = clean
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 6);
  const title = words.join(" ");
  return title ? title.charAt(0).toUpperCase() + title.slice(1) : "Untitled Job";
}

function normalizeStage(raw, idx, { isDraft = false } = {}) {
  return {
    id: typeof raw?.id === "string" && raw.id.trim() ? raw.id.trim() : uid("stg"),
    title: String(raw?.title || `Stage ${idx + 1}`).trim().slice(0, 120),
    intent: String(raw?.intent || raw?.description || "").trim(),
    guidance: String(raw?.guidance || raw?.instructions || raw?.intent || "").trim(),
    verifyCondition: String(
      raw?.verifyCondition || raw?.verify_condition || "Confirm expected visual state changed cleanly.",
    ).trim(),
    parameters: Array.isArray(raw?.parameters)
      ? raw.parameters.map((p) => String(p).trim()).filter(Boolean)
      : [],
    ...(isDraft || raw?.isDraft === true ? { isDraft: true } : {}),
  };
}

function mergePlaybooks(existing, update) {
  const base = existing || {
    goal: "",
    context: "",
    stages: [],
    adaptabilityNotes: [],
    errorPolicy: "Pause and log an incident when blocked.",
  };

  const incomingIsReal = update?.isDraft !== true && Array.isArray(update?.stages) && update.stages.length > 0;
  // Drop prior raw sentence-split draft stages once a real LLM-compiled playbook arrives.
  const priorStages = Array.isArray(base.stages) ? base.stages : [];
  const mergedStages = incomingIsReal
    ? priorStages.filter((s) => s?.isDraft !== true).map((s, i) => normalizeStage(s, i))
    : [...priorStages];

  for (const rawStage of Array.isArray(update?.stages) ? update.stages : []) {
    const incoming = normalizeStage(rawStage, mergedStages.length, { isDraft: update?.isDraft === true });
    const matchIndex = mergedStages.findIndex(
      (s) =>
        s.id === incoming.id ||
        s.title.toLowerCase() === incoming.title.toLowerCase(),
    );
    if (matchIndex >= 0) {
      mergedStages[matchIndex] = {
        ...mergedStages[matchIndex],
        ...incoming,
        id: mergedStages[matchIndex].id,
        parameters: [
          ...new Set([...(mergedStages[matchIndex].parameters || []), ...incoming.parameters]),
        ],
      };
      if (!incoming.isDraft) delete mergedStages[matchIndex].isDraft;
    } else {
      mergedStages.push(incoming);
    }
  }

  const notes = [
    ...new Set([
      ...(Array.isArray(base.adaptabilityNotes) ? base.adaptabilityNotes : []),
      ...(Array.isArray(update?.adaptabilityNotes)
        ? update.adaptabilityNotes.map((n) => String(n).trim()).filter(Boolean)
        : []),
    ]),
  ];

  let nextGoal = String(base.goal || "").trim();
  const incomingGoal = String(update?.goal || "").trim();
  const baseGoalWasDraft = base?.goalIsDraft === true;
  if (incomingGoal) {
    if (!nextGoal || update?.replaceGoal === true || (incomingIsReal && baseGoalWasDraft)) {
      nextGoal = incomingGoal;
    } else if (
      Array.isArray(base.stages) &&
      base.stages.length > 0 &&
      incomingGoal.toLowerCase() !== nextGoal.toLowerCase()
    ) {
      // Preserve the broader end-to-end goal when adding later stages so the
      // newest step description never erases the overall workflow objective.
      if (incomingGoal.length >= nextGoal.length * 1.15 && incomingGoal.toLowerCase().includes(nextGoal.slice(0, 16).toLowerCase())) {
        nextGoal = incomingGoal;
      } else if (!nextGoal.toLowerCase().includes(incomingGoal.toLowerCase())) {
        nextGoal = `${nextGoal}; then ${incomingGoal}`.slice(0, 480);
      }
    } else {
      nextGoal = incomingGoal;
    }
  }

  return {
    goal: nextGoal,
    ...(update?.isDraft === true && (!base.goal || baseGoalWasDraft) ? { goalIsDraft: true } : {}),
    context: [base.context, update?.context]
      .map((s) => String(s || "").trim())
      .filter(Boolean)
      .filter((v, i, arr) => arr.indexOf(v) === i)
      .join(" | "),
    stages: mergedStages,
    adaptabilityNotes: notes,
    errorPolicy: String(update?.errorPolicy || base.errorPolicy || "").trim(),
  };
}

function fallbackCompile(existingPlaybook, instruction) {
  const clean = String(instruction || "").trim();
  const sentences = clean
    .split(/(?:\r?\n+|(?<=[.!?;])\s+)/)
    .map((s) => s.replace(/^[-*\d.)]+\s*/, "").trim())
    .filter((s) => s.length >= 4);

  const stages = sentences.slice(0, 12).map((s, idx) => ({
    id: uid("stg"),
    title: s.split(/\s+/).slice(0, 6).join(" ").replace(/[.,;:]+$/, "") || `Stage ${idx + 1}`,
    intent: s,
    guidance: s,
    verifyCondition: "Visually verify the step outcome before moving on.",
    parameters: [...new Set((s.match(/\{\{([a-z0-9_]+)\}\}/gi) || []).map((m) => m.slice(2, -2)))],
    isDraft: true,
  }));

  const playbook = mergePlaybooks(existingPlaybook, {
    goal: existingPlaybook?.goal || clean.slice(0, 280),
    stages,
    isDraft: true,
  });

  const clarifyingQuestions =
    clean.length < 18 && !existingPlaybook?.stages?.length
      ? ["What exact outcome or visual state confirms this job is finished?"]
      : [];

  return {
    suggestedName: autoNameFromText(clean),
    summary: playbook.goal.slice(0, 240),
    playbook,
    newRules: [],
    clarifyingQuestions,
    assistantReply: clarifyingQuestions.length
      ? `I drafted the initial job playbook. ${clarifyingQuestions[0]}`
      : `Updated the Living Skill Playbook with ${stages.length} semantic stage(s). Prior knowledge and learned rules are preserved.`,
    usedFallback: true,
  };
}

const COMPILER_SYSTEM_PROMPT = `You are OmniTask's generalized Skill Compiler.
Convert natural, everyday human teaching instructions into a clean, domain-agnostic Living Skill Playbook — just like training a smart human who ALREADY knows how to operate Windows, File Explorer, installed browsers, MS Office (Word, Excel, PowerPoint), email, and keyboard shortcuts.
- NEVER create tiny micro-click stages like "click Start button", "type app name", "click app icon" — compress them into clean semantic stages (e.g., "Open target app/URL", "Switch account if needed", "Process items in folder").
- NEVER invent hardcoded domain templates or brittle screen coordinates.
- Preserve all existing stages and rules when updating an existing playbook; merge new stages or refine matching ones.
- Keep "playbook.goal" describing the ENTIRE end-to-end workflow across ALL stages — NEVER narrow or overwrite it to just the newest added stage.
- Ask at most 1-2 brief clarifying questions ONLY when genuine ambiguity prevents safe autonomous execution.

Return ONLY valid JSON matching this exact shape:
{
  "suggestedName": "Concise Job Title (3-6 words)",
  "summary": "One-sentence summary of the job",
  "playbook": {
    "goal": "Overall desired end state",
    "context": "Apps, environments, or general context mentioned",
    "stages": [
      {
        "id": "optional existing id or empty string",
        "title": "Short stage title",
        "intent": "WHY this stage matters semantically",
        "guidance": "Flexible natural guidance for executing it across layouts",
        "verifyCondition": "Visual or UI state that proves completion",
        "parameters": ["optional dynamic parameter names"]
      }
    ],
    "adaptabilityNotes": ["edge cases or layout variations to handle gracefully"],
    "errorPolicy": "What to do when genuinely blocked"
  },
  "newRules": [
    { "situation": "WHEN ...", "behavior": "DO ..." }
  ],
  "clarifyingQuestions": [],
  "assistantReply": "Concise confirmation of what was learned or updated"
}`;

function createSkillCompiler({ llm, memory, skillForge, resolveFallbackConfig } = {}) {
  async function compileTurn({ jobId, instruction, llmConfig } = {}) {
    const job = memory.getJob(jobId);
    if (!job) throw Error(`Job not found: ${jobId}`);
    const text = String(instruction || "").trim();
    if (!text) throw Error("Teaching instruction cannot be empty.");

    // Never corrupt a job's playbook when a user types "run this job" in the chat box.
    if (isRunCommand(text)) {
      memory.addMessage(jobId, { role: "user", kind: "chat", content: text });
      memory.addMessage(jobId, {
        role: "assistant",
        kind: "chat",
        content: "Starting this job now…",
        metadata: { action: "run_requested" },
      });
      return {
        job,
        addedRules: [],
        action: "run_requested",
        suggestedName: job.name,
        summary: job.summary,
        playbook: job.playbook,
        newRules: [],
        clarifyingQuestions: [],
        assistantReply: "Starting this job now…",
        usedFallback: false,
      };
    }

    memory.addMessage(jobId, { role: "user", kind: "teaching", content: text });

    let compiled = null;
    let llmError = "";
    if (llm && llmConfig?.protocol && llmConfig?.model) {
      const existingRules = memory.listRules(jobId);
      const history = memory
        .listMessages(jobId)
        .slice(-8)
        .map((m) => `${m.role}: ${m.content}`)
        .join("\n");

      const knownText = formatKnowledgeForPrompt(
        searchKnowledge(memory, `${job.name} ${job.playbook?.goal || ""} ${text}`, { limit: 3 }),
        { maxChars: 650 },
      );
      const savedSkillsText = skillForge?.formatSkillsForPrompt ? skillForge.formatSkillsForPrompt(8) : "";

      const prompt = [
        `Current Job Name: ${job.name}`,
        `User Folders on this PC: ${formatUserFoldersLine()}`,
        savedSkillsText ? `Existing Self-Built Skills (reusable scripts already built by OmniTask):\n${savedSkillsText}` : "",
        knownText ? `Baseline OS & Learned Knowledge (assume OmniTask already knows these):\n${knownText}` : "",
        `Current Living Skill Playbook JSON:\n${JSON.stringify(job.playbook, null, 2)}`,
        `Active Permanent Rules:\n${existingRules.map((r) => `- WHEN ${r.situation} -> DO ${r.behavior}`).join("\n") || "(none)"}`,
        `Recent Conversation:\n${history}`,
        `New Human Instruction:\n${text}`,
      ]
        .filter(Boolean)
        .join("\n\n");

      const attemptCompile = async (cfg) => {
        const isLocal = ["ollama", "lmstudio", "local_gguf"].includes(cfg.protocol);
        const res = await llm.complete({
          ...cfg,
          jsonMode: true,
          temperature: 0.2,
          maxRetries: isLocal ? 0 : 1,
          timeoutMs: isLocal ? 60_000 : cfg.protocol === "live_websocket" ? 25_000 : 20_000,
          maxTokens: 2048,
          messages: [
            { role: "system", content: COMPILER_SYSTEM_PROMPT },
            { role: "user", content: prompt },
          ],
        });
        return extractJsonObject(res.text);
      };

      let usedBackup = "";
      try {
        let parsed = null;
        try {
          parsed = await attemptCompile(llmConfig);
        } catch (primaryErr) {
          // On live_websocket timeout or quota exhaustion, try the user's configured backup / local model.
          const shouldTryBackup =
            typeof resolveFallbackConfig === "function" &&
            (isQuotaError(primaryErr) || llmConfig.protocol === "live_websocket" || /timed?\s*out/i.test(primaryErr.message));
          if (!shouldTryBackup) throw primaryErr;
          const backupCfg = await resolveFallbackConfig(primaryErr, llmConfig);
          if (!backupCfg?.protocol || !backupCfg?.model) throw primaryErr;
          parsed = await attemptCompile(backupCfg);
          usedBackup = `${backupCfg.protocol} / ${backupCfg.model}`;
        }
        if (parsed && parsed.playbook) {
          const mergedPlaybook = mergePlaybooks(job.playbook, { ...parsed.playbook, isDraft: false });
          compiled = {
            suggestedName: String(parsed.suggestedName || autoNameFromText(text)).trim().slice(0, 80),
            summary: String(parsed.summary || mergedPlaybook.goal).trim().slice(0, 240),
            playbook: mergedPlaybook,
            newRules: Array.isArray(parsed.newRules)
              ? parsed.newRules.filter((r) => r?.situation && r?.behavior)
              : [],
            clarifyingQuestions: Array.isArray(parsed.clarifyingQuestions)
              ? parsed.clarifyingQuestions.map((q) => String(q).trim()).filter(Boolean).slice(0, 2)
              : [],
            assistantReply: String(
              parsed.assistantReply || "Updated the Living Skill Playbook.",
            ).trim() + (usedBackup ? ` (Compiled using backup model: ${usedBackup}.)` : ""),
            usedFallback: false,
            warning: "",
          };
        } else {
          llmError = "Model returned an unexpected format instead of a JSON playbook.";
        }
      } catch (err) {
        llmError = err?.message || "Model request failed.";
      }
    }

    if (!compiled) {
      compiled = fallbackCompile(job.playbook, text);
      if (llmError) {
        compiled.warning = llmError;
        compiled.assistantReply = `Model endpoint failed (${llmError}). Saved a basic draft playbook so your instruction wasn't lost — retry or pick another model in Settings.`;
      }
    }

    const updatedRules = [];
    for (const r of compiled.newRules) {
      updatedRules.push(
        memory.addRule(jobId, {
          situation: r.situation,
          behavior: r.behavior,
          source: "chat",
        }),
      );
    }

    const shouldRename = job.autoNamed && (job.name === "Untitled Job" || !job.playbook.stages?.length);
    const updatedJob = memory.updateJob(jobId, {
      name: shouldRename ? compiled.suggestedName : job.name,
      autoNamed: shouldRename ? true : job.autoNamed,
      summary: compiled.summary || job.summary,
      playbook: compiled.playbook,
    });

    memory.addMessage(jobId, {
      role: "assistant",
      kind: "teaching",
      content: compiled.assistantReply,
      metadata: {
        clarifyingQuestions: compiled.clarifyingQuestions,
        addedRules: updatedRules.length,
        stageCount: updatedJob.playbook.stages.length,
        usedFallback: compiled.usedFallback,
        ...(compiled.warning ? { warning: compiled.warning } : {}),
      },
    });

    return { job: updatedJob, addedRules: updatedRules, ...compiled };
  }

  return { compileTurn, mergePlaybooks, autoNameFromText };
}

module.exports = {
  createSkillCompiler,
  mergePlaybooks,
  autoNameFromText,
  extractJsonObject,
  isRunCommand,
};
