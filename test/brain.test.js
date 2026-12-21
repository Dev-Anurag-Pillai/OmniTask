const test = require("node:test");
const assert = require("node:assert/strict");
const { openDatabase } = require("../src/omnitask/brain/db");
const { createMemoryStore } = require("../src/omnitask/brain/memory");
const { createSkillCompiler } = require("../src/omnitask/brain/skill-compiler");
const { createCoachingEngine } = require("../src/omnitask/brain/coaching");
const { exportJobBundle, importJobBundle, exportJobMarkdown } = require("../src/omnitask/brain/portability");

test("Two unrelated jobs compile into identical domain-agnostic Living Skill schema", async () => {
  const db = openDatabase(":memory:");
  const memory = createMemoryStore(db);
  const compiler = createSkillCompiler({ memory });

  const jobA = memory.createJob({ name: "Untitled Job" });
  const jobB = memory.createJob({ name: "Untitled Job" });

  const resA = await compiler.compileTurn({
    jobId: jobA.id,
    instruction: "Open browser research portal. Compare three quarterly summaries. Save findings into notes.",
  });
  const resB = await compiler.compileTurn({
    jobId: jobB.id,
    instruction: "Launch graphics editor. Export layer assets as PNG. Organize output into dated archive.",
  });

  assert.deepEqual(Object.keys(resA.job.playbook).sort(), Object.keys(resB.job.playbook).sort());
  assert.ok(resA.job.playbook.stages.length >= 2);
  assert.ok(resB.job.playbook.stages.length >= 2);
  assert.notEqual(resA.job.name, "Untitled Job");
  assert.notEqual(resB.job.name, "Untitled Job");

  // Updating an existing job merges new stages without losing prior knowledge
  const priorCount = resA.job.playbook.stages.length;
  const merged = await compiler.compileTurn({
    jobId: jobA.id,
    instruction: "Highlight any outlier metrics before saving.",
  });
  assert.equal(merged.job.playbook.stages.length, priorCount + 1);

  // Adding a narrower later stage preserves the original broader workflow goal
  const { mergePlaybooks } = require("../src/omnitask/brain/skill-compiler");
  const combined = mergePlaybooks(
    { goal: "Process every folder item end to end", stages: [{ id: "s1", title: "Open folder" }] },
    { goal: "Click plus button", stages: [{ id: "s2", title: "New tab" }] },
  );
  assert.equal(combined.stages.length, 2);
  assert.ok(combined.goal.includes("Process every folder item end to end"));
  assert.ok(combined.goal.includes("Click plus button"));

  // Learned rules deduplicate identical entries and strip malformed "WHEN ... -> DO ..." wrappers
  const r1 = memory.addRule(jobA.id, { situation: "WHEN popup appears -> DO close it", behavior: "DO press Escape" });
  const r2 = memory.addRule(jobA.id, { situation: "popup appears", behavior: "press Escape" });
  assert.equal(r1.id, r2.id);
  assert.equal(r1.situation, "popup appears");
  assert.equal(r1.behavior, "press Escape");
  db.close();
});

test("4-tier working memory persists set/get/append/delete across steps", () => {
  const db = openDatabase(":memory:");
  const memory = createMemoryStore(db);
  const job = memory.createJob({ name: "Scratchpad Test" });
  const run = memory.createRun(job.id);

  memory.memorySet(run.id, job.id, "active_tab", "overview");
  memory.memoryAppend(run.id, job.id, "items", { id: 1 });
  memory.memoryAppend(run.id, job.id, "items", { id: 2 });
  assert.equal(memory.memoryGet(run.id, "active_tab"), "overview");
  assert.deepEqual(memory.memoryGet(run.id, "items"), [{ id: 1 }, { id: 2 }]);

  memory.memoryDelete(run.id, "active_tab");
  assert.equal(memory.memoryGet(run.id, "active_tab"), undefined);
  assert.deepEqual(memory.memorySnapshot(run.id), { items: [{ id: 1 }, { id: 2 }] });
  db.close();
});

test("Coaching incidents permanently writes WHEN -> DO rules and export/import preserves them", () => {
  const db = openDatabase(":memory:");
  const memory = createMemoryStore(db);
  const coaching = createCoachingEngine({ memory });

  const job = memory.createJob({ name: "Form Automation" });
  const run = memory.createRun(job.id);
  const incident = memory.createIncident({
    runId: run.id,
    jobId: job.id,
    stepIndex: 2,
    title: "Session timeout popup blocked submit button",
  });

  const { incident: resolved, rule } = coaching.coachIncident({
    incidentId: incident.id,
    situation: "A session timeout modal appears",
    behavior: "Click Reconnect and wait 2 seconds before continuing",
  });

  assert.equal(resolved.status, "coached");
  assert.equal(resolved.resolvedRuleId, rule.id);
  assert.match(coaching.formatRulesForPrompt(job.id), /WHEN A session timeout modal appears -> DO Click Reconnect/);

  const bundle = exportJobBundle(memory, job.id);
  assert.equal(bundle.format, "omnitask.job.v1");
  const imported = importJobBundle(memory, bundle);
  assert.equal(imported.allowOsUtilities, false);
  assert.equal(memory.listRules(imported.id).length, 1);

  const md = exportJobMarkdown(memory, job.id);
  assert.match(md, /Form Automation/);
  assert.match(md, /Permanent Rules/);
  db.close();
});

test("Skill Compiler surfaces LLM endpoint failures clearly instead of failing silently", async () => {
  const db = openDatabase(":memory:");
  const memory = createMemoryStore(db);
  const failingLlm = {
    complete: async () => {
      throw Error("Generative Vision protocol returned HTTP 503: Model overloaded.");
    },
  };
  const compiler = createSkillCompiler({ llm: failingLlm, memory });
  const job = memory.createJob({ name: "Untitled Job" });
  const res = await compiler.compileTurn({
    jobId: job.id,
    instruction: "Open settings and verify display scale",
    llmConfig: { protocol: "generative_vision", model: "busy-model" },
  });
  assert.equal(res.usedFallback, true);
  assert.match(res.warning, /HTTP 503/);
  assert.match(res.assistantReply, /HTTP 503/);
  db.close();
});
