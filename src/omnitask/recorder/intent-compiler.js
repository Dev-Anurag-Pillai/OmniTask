const { extractJsonObject, mergePlaybooks } = require("../brain/skill-compiler");
const { uid } = require("../brain/db");

const INTENT_SYSTEM_PROMPT = `You are OmniTask's Multimodal Intent Compiler.
A human just demonstrated a task on their computer while optionally narrating their thought process.
Analyze the synchronized timeline (semantic UI controls, window switches, typing bursts, hotkeys, narration, and screen crops) to extract **Semantic Intent** ("WHY the human did this").

STRICT RULES:
- NEVER output brittle raw pixel coordinate macros (do NOT write "click at x=423, y=812").
- Express every step as a reusable semantic stage with clear intent, flexible guidance, dynamic parameters (if values look variable), and an expected visual post-condition.
- Incorporate narration insights directly into intent and adaptabilityNotes.

Return ONLY valid JSON:
{
  "summary": "One-sentence semantic summary of the demonstrated workflow",
  "stages": [
    {
      "id": "",
      "title": "Short semantic stage title",
      "intent": "WHY the human performed this stage",
      "guidance": "Flexible natural guidance naming semantic UI targets, never raw coordinates",
      "verifyCondition": "Visual or window state confirming completion",
      "parameters": ["optional dynamic variable names"]
    }
  ],
  "adaptabilityNotes": ["optional tips for handling layout variations or popups"]
}`;

function fallbackCompileTimeline(timeline) {
  const stages = [];
  let lastWindow = "";

  for (const ev of timeline) {
    const winTitle = ev.windowTitle || "";
    if (winTitle && winTitle !== lastWindow) {
      lastWindow = winTitle;
      stages.push({
        id: uid("stg"),
        title: `Focus ${winTitle.slice(0, 36)}`,
        intent: `Switch working context to "${winTitle}"`,
        guidance: `Bring the "${winTitle}" window to the foreground.`,
        verifyCondition: `Active window title reflects "${winTitle}".`,
        parameters: [],
      });
    }

    if (ev.kind === "click") {
      const target = ev.control?.name
        ? `${ev.control.role || "control"} "${ev.control.name}"`
        : ev.narration || "the target control visible in the demonstrated context";
      stages.push({
        id: uid("stg"),
        title: ev.control?.name ? `Interact with ${ev.control.name.slice(0, 28)}` : "Select target control",
        intent: ev.narration || `Activate ${target} to progress the workflow.`,
        guidance: `Locate and click ${target} semantically regardless of screen position.`,
        verifyCondition: ev.expectedChange || "Screen state updates after activating the control.",
        parameters: [],
      });
    } else if (ev.kind === "text_burst" && !ev.redacted) {
      stages.push({
        id: uid("stg"),
        title: "Enter required value",
        intent: ev.narration || "Provide the contextual text input required by the active field.",
        guidance: "Enter the dynamic input value into the focused field.",
        verifyCondition: "Entered text is visible inside the target field.",
        parameters: [ev.parameterHint || "input_value"],
      });
    } else if (ev.kind === "hotkey") {
      stages.push({
        id: uid("stg"),
        title: `Use shortcut ${ev.chord}`,
        intent: ev.narration || `Trigger keyboard shortcut ${ev.chord} to execute the command.`,
        guidance: `Press ${ev.chord} once the intended window has focus.`,
        verifyCondition: "Expected command response appears on screen.",
        parameters: [],
      });
    } else if (ev.kind === "narration") {
      stages.push({
        id: uid("stg"),
        title: "Guidance note",
        intent: ev.text,
        guidance: ev.text,
        verifyCondition: "Confirm the narrated condition is satisfied.",
        parameters: [],
      });
    }
  }

  return {
    summary: `Compiled ${stages.length} semantic stage(s) from demonstration.`,
    stages,
    adaptabilityNotes: ["Re-locate UI elements semantically rather than replaying recorded coordinates."],
  };
}

function createIntentCompiler({ llm, memory } = {}) {
  async function compileAndMerge({ jobId, timeline = [], llmConfig } = {}) {
    const job = memory.getJob(jobId);
    if (!job) throw Error(`Job not found: ${jobId}`);

    // Sanitize timeline so raw coordinates never dominate semantic synthesis.
    const sanitizedTimeline = timeline.map((ev) => ({
      t: ev.t,
      kind: ev.kind,
      windowTitle: ev.windowTitle || "",
      control: ev.control ? { role: ev.control.role, name: ev.control.name } : undefined,
      chord: ev.chord,
      narration: ev.narration,
      text: ev.kind === "narration" ? ev.text : ev.redacted ? "[REDACTED]" : ev.text,
      parameterHint: ev.parameterHint,
    }));

    let compiled = null;
    let llmError = "";
    if (llm && llmConfig?.protocol && llmConfig?.model) {
      const content = [
        {
          type: "text",
          text: `Existing Job: ${job.name}\nExisting Playbook:\n${JSON.stringify(job.playbook, null, 2)}\n\nRecorded Timeline:\n${JSON.stringify(sanitizedTimeline, null, 2)}`,
        },
      ];
      // Include up to 6 keyframe images for multimodal intent understanding.
      const keyframes = timeline.filter((e) => e.afterImage || e.beforeImage).slice(0, 6);
      for (const kf of keyframes) {
        const img = kf.afterImage || kf.beforeImage;
        if (img && /^data:image\//.test(img)) {
          content.push({ type: "image_url", image_url: { url: img } });
        }
      }
      try {
        const isLocal = ["ollama", "lmstudio", "local_gguf"].includes(llmConfig.protocol);
        const res = await llm.complete({
          ...llmConfig,
          jsonMode: true,
          temperature: 0.2,
          maxRetries: isLocal ? 0 : 1,
          timeoutMs: isLocal ? 60_000 : 20_000,
          maxTokens: 2048,
          messages: [
            { role: "system", content: INTENT_SYSTEM_PROMPT },
            { role: "user", content },
          ],
        });
        const parsed = extractJsonObject(res.text);
        if (parsed && Array.isArray(parsed.stages) && parsed.stages.length > 0) {
          compiled = {
            summary: String(parsed.summary || "").trim(),
            stages: parsed.stages,
            adaptabilityNotes: Array.isArray(parsed.adaptabilityNotes) ? parsed.adaptabilityNotes : [],
          };
        } else {
          llmError = "Model returned an unexpected response while compiling the recording.";
        }
      } catch (err) {
        llmError = err?.message || "Model request failed.";
      }
    }

    if (!compiled) compiled = fallbackCompileTimeline(sanitizedTimeline);

    const merged = mergePlaybooks(job.playbook, {
      goal: job.playbook?.goal || compiled.summary,
      stages: compiled.stages,
      adaptabilityNotes: compiled.adaptabilityNotes,
    });

    const updatedJob = memory.updateJob(jobId, {
      summary: job.summary || compiled.summary,
      playbook: merged,
    });

    const summaryMsg = llmError
      ? `Learned ${compiled.stages.length} stage(s) using local fallback (model error: ${llmError}).`
      : `Learned ${compiled.stages.length} semantic stage(s) from your demonstration and merged them into "${updatedJob.name}".`;

    memory.addMessage(jobId, {
      role: "assistant",
      kind: "recording_summary",
      content: summaryMsg,
      metadata: { stageCount: compiled.stages.length, ...(llmError ? { warning: llmError } : {}) },
    });

    return { job: updatedJob, compiled };
  }

  return { compileAndMerge, fallbackCompileTimeline };
}

module.exports = { createIntentCompiler, INTENT_SYSTEM_PROMPT };
