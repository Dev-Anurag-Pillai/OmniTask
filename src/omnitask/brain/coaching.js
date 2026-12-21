// Converts live human interrupts and post-run incident coaching into
// permanent WHEN <situation> -> DO <behavior> rules in learned_rules.

function createCoachingEngine({ memory } = {}) {
  function recordLiveInterruptRule({ jobId, situation, behavior, runId, note }) {
    const cleanBehavior = String(behavior || "").trim();
    if (!cleanBehavior) throw Error("Provide the corrective behavior to remember.");
    const cleanSituation = String(situation || "Encountering a similar screen state or obstacle").trim();

    const rule = memory.addRule(jobId, {
      situation: cleanSituation,
      behavior: cleanBehavior,
      source: "interrupt",
      active: true,
    });

    memory.addMessage(jobId, {
      role: "user",
      kind: "coaching",
      content: note || `Interrupt coaching: WHEN ${rule.situation} -> DO ${rule.behavior}`,
      metadata: { ruleId: rule.id, runId: runId || null },
    });
    memory.addMessage(jobId, {
      role: "assistant",
      kind: "coaching",
      content: `Saved permanent rule: WHEN ${rule.situation} -> DO ${rule.behavior}. I will apply this on every future run.`,
      metadata: { ruleId: rule.id },
    });

    return rule;
  }

  function coachIncident({ incidentId, situation, behavior }) {
    const incident = memory.getIncident(incidentId);
    if (!incident) throw Error(`Incident not found: ${incidentId}`);
    const cleanBehavior = String(behavior || "").trim();
    if (!cleanBehavior) throw Error("Provide a resolution rule for this incident.");
    const cleanSituation = String(
      situation || incident.title || "Encountering this obstacle during execution",
    ).trim();

    const rule = memory.addRule(incident.jobId, {
      situation: cleanSituation,
      behavior: cleanBehavior,
      source: "incident",
      active: true,
    });

    const updatedIncident = memory.resolveIncident(incident.id, {
      status: "coached",
      resolvedRuleId: rule.id,
    });

    memory.addMessage(incident.jobId, {
      role: "assistant",
      kind: "coaching",
      content: `Coached incident "${incident.title}". Permanent rule added: WHEN ${rule.situation} -> DO ${rule.behavior}.`,
      metadata: { incidentId: incident.id, ruleId: rule.id, runId: incident.runId },
    });

    return { incident: updatedIncident, rule };
  }

  function formatRulesForPrompt(jobId) {
    const rules = memory.listRules(jobId);
    if (!rules.length) return "No permanent rules learned yet.";
    return rules
      .map((r, i) => `${i + 1}. WHEN ${r.situation} -> DO ${r.behavior}`)
      .join("\n");
  }

  return { recordLiveInterruptRule, coachIncident, formatRulesForPrompt };
}

module.exports = { createCoachingEngine };
