// Domain-agnostic stage progress tracker for multi-stage Living Skill Playbooks.
// Prevents models from skipping stages or declaring "done" after Stage 1.

function createStageTracker(playbook) {
  const stages = Array.isArray(playbook?.stages)
    ? playbook.stages.filter((s) => s && typeof s === "object")
    : [];
  const stageIds = stages.map((s, idx) => (s.id ? String(s.id) : `stage-${idx + 1}`));
  const completedIds = new Set();

  function currentIndex() {
    for (let i = 0; i < stageIds.length; i++) {
      if (!completedIds.has(stageIds[i])) return i;
    }
    return stageIds.length;
  }

  function currentStage() {
    const idx = currentIndex();
    return idx < stages.length ? { ...stages[idx], id: stageIds[idx], index: idx } : null;
  }

  function remaining() {
    const out = [];
    for (let i = 0; i < stages.length; i++) {
      if (!completedIds.has(stageIds[i])) {
        out.push({ ...stages[i], id: stageIds[i], index: i });
      }
    }
    return out;
  }

  function completed() {
    const out = [];
    for (let i = 0; i < stages.length; i++) {
      if (completedIds.has(stageIds[i])) {
        out.push({ ...stages[i], id: stageIds[i], index: i });
      }
    }
    return out;
  }

  function markCompleted(ids) {
    const newly = [];
    if (Array.isArray(ids) && ids.length > 0) {
      for (const rawId of ids) {
        const id = String(rawId || "").trim();
        if (!id) continue;
        // Accept exact ID, 1-based stage number ("2"), or case-insensitive title match.
        let matchIdx = stageIds.indexOf(id);
        if (matchIdx === -1 && /^\d+$/.test(id)) {
          const n = Number(id) - 1;
          if (n >= 0 && n < stageIds.length) matchIdx = n;
        }
        if (matchIdx === -1) {
          matchIdx = stages.findIndex(
            (s) => String(s.title || "").trim().toLowerCase() === id.toLowerCase(),
          );
        }
        if (matchIdx >= 0 && !completedIds.has(stageIds[matchIdx])) {
          completedIds.add(stageIds[matchIdx]);
          newly.push(stageIds[matchIdx]);
        }
      }
      return newly;
    }

    const cur = currentStage();
    if (cur && !completedIds.has(cur.id)) {
      completedIds.add(cur.id);
      newly.push(cur.id);
    }
    return newly;
  }

  function hasStages() {
    return stages.length > 0;
  }

  function allCompleted() {
    return stages.length === 0 || completedIds.size >= stageIds.length;
  }

  function formatChecklist() {
    if (!stages.length) return "(no discrete stages defined — complete the overall goal)";
    const curIdx = currentIndex();
    return stages
      .map((s, i) => {
        const id = stageIds[i];
        const marker = completedIds.has(id) ? "[x]" : i === curIdx ? "[→]" : "[ ]";
        const bits = [`${marker} Stage ${i + 1}/${stages.length} (${id}): ${s.title || `Stage ${i + 1}`}`];
        if (i === curIdx) {
          if (s.intent) bits.push(`    Intent: ${s.intent}`);
          if (s.guidance && s.guidance !== s.intent) bits.push(`    Guidance: ${s.guidance}`);
          if (s.verifyCondition) bits.push(`    Verify: ${s.verifyCondition}`);
        }
        return bits.join("\n");
      })
      .join("\n");
  }

  function progressLabel() {
    if (!stages.length) return "";
    const cur = currentStage();
    if (!cur) return `All ${stages.length}/${stages.length} stages done`;
    return `Stage ${cur.index + 1}/${stages.length}: ${cur.title || `Stage ${cur.index + 1}`}`;
  }

  function snapshot() {
    const cur = currentStage();
    return {
      total: stages.length,
      completedCount: completedIds.size,
      currentStageIndex: cur ? cur.index : stages.length,
      currentStageId: cur ? cur.id : null,
      currentStageTitle: cur ? cur.title || "" : "",
      completedIds: [...completedIds],
      remainingCount: remaining().length,
    };
  }

  return {
    stages,
    stageIds,
    currentIndex,
    currentStage,
    remaining,
    completed,
    markCompleted,
    hasStages,
    allCompleted,
    formatChecklist,
    progressLabel,
    snapshot,
  };
}

module.exports = { createStageTracker };
