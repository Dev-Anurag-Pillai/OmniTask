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

test("Built-in knowledge seeds idempotently, preserves user edits, ranks matches, and tracks useCount", () => {
  const db = openDatabase(":memory:");
  const memory = createMemoryStore(db);
  const { seedBuiltinKnowledge, searchKnowledge, formatKnowledgeForPrompt } = require("../src/omnitask/brain/knowledge");

  const count1 = seedBuiltinKnowledge(memory);
  assert.ok(count1 >= 8);
  const initialCount = memory.listKnowledge().length;
  seedBuiltinKnowledge(memory);
  assert.equal(memory.listKnowledge().length, initialCount, "Seeding must be idempotent");

  // User customization on the same topic must survive re-seeding
  memory.upsertKnowledge({
    topic: "Spreadsheets (Excel / Calc / Sheets)",
    category: "office",
    keywords: "excel spreadsheet custom",
    content: "Always use F12 and save as PDF in our archive.",
    source: "user",
  });
  seedBuiltinKnowledge(memory);
  const excelHits = searchKnowledge(memory, "open excel spreadsheet workbook", { limit: 2, recordUse: true });
  assert.ok(excelHits.length >= 1);
  assert.equal(excelHits[0].entry.source, "user");
  assert.match(excelHits[0].entry.content, /F12/);
  assert.equal(excelHits[0].entry.useCount, 1);

  const formatted = formatKnowledgeForPrompt(excelHits, { maxChars: 400 });
  assert.match(formatted, /Spreadsheets/);

  const browserHits = searchKnowledge(memory, "switch tab in browser chrome", { limit: 2 });
  assert.ok(browserHits.some((h) => h.entry.id === "knw_browsers"));
  db.close();
});

test("Cache-first researcher serves local memory with 0 fetches, strips HTML/secrets, persists web answers, and handles offline gracefully", async () => {
  const db = openDatabase(":memory:");
  const memory = createMemoryStore(db);
  const { seedBuiltinKnowledge } = require("../src/omnitask/brain/knowledge");
  const { createResearcher, sanitizeQuery } = require("../src/omnitask/brain/researcher");
  seedBuiltinKnowledge(memory);

  assert.equal(sanitizeQuery("how to export sk-secret1234567890 table").includes("sk-secret"), false);

  let fetchCalls = 0;
  const mockRequest = async (url) => {
    fetchCalls++;
    if (url.includes("api.duckduckgo.com")) {
      return new Response(JSON.stringify({ AbstractText: "", RelatedTopics: [] }), { status: 200 });
    }
    return new Response(
      `<html><body>
        <a class="result-link" href="https://example.com/guide">Freeze Panes &amp; Header Row</a>
        <td class="result-snippet">Use <script>alert(1)</script>Alt+W+F+F to freeze top row in Calc sheets.</td>
      </body></html>`,
      { status: 200 },
    );
  };

  const researcher = createResearcher({ memory, request: mockRequest });

  // 1. Existing local knowledge hits memory directly with 0 network calls
  const hit = await researcher.researchAndRemember({ query: "windows os window management shortcuts" });
  assert.equal(hit.ok, true);
  assert.equal(hit.cached, true);
  assert.equal(hit.source, "memory");
  assert.equal(fetchCalls, 0);

  // 2. Unknown topic fetches online once, strips script tags/HTML, and stores permanently in SQLite
  const learned = await researcher.researchAndRemember({ query: "freeze panes calc header row" });
  assert.equal(learned.ok, true);
  assert.equal(learned.cached, false);
  assert.equal(learned.source, "web");
  assert.equal(learned.summary.includes("<script>"), false);
  assert.match(learned.summary, /Alt\+W\+F\+F/);
  const callsAfterLearn = fetchCalls;
  assert.ok(callsAfterLearn >= 2);

  // 3. Repeated query for the exact same task serves straight from memory with 0 extra network calls
  const repeat = await researcher.researchAndRemember({ query: "freeze panes calc header row" });
  assert.equal(repeat.ok, true);
  assert.equal(repeat.cached, true);
  assert.equal(repeat.source, "memory");
  assert.equal(fetchCalls, callsAfterLearn, "Second lookup must NOT hit the internet again");

  // 4. Disabled online research or offline failure degrades cleanly without throwing
  const disabled = await researcher.researchAndRemember({
    query: "obscure xyzzy quantum widget 99",
    allowWeb: false,
  });
  assert.equal(disabled.ok, false);

  const offlineResearcher = createResearcher({
    memory,
    request: async () => {
      throw Error("ENOTFOUND");
    },
  });
  const offline = await offlineResearcher.researchAndRemember({ query: "obscure offline widget 42" });
  assert.equal(offline.ok, false);
  assert.match(offline.error, /offline|no online/i);

  // 5. Wikipedia JSON API fallback works when DDG JSON is empty, and HTTP 202 challenge responses are skipped
  const wikiResearcher = createResearcher({
    memory,
    request: async (url) => {
      if (url.includes("api.duckduckgo.com")) {
        return new Response(JSON.stringify({ AbstractText: "", RelatedTopics: [] }), { status: 200 });
      }
      if (url.includes("list=search")) {
        return new Response(
          JSON.stringify({
            query: { search: [{ title: "Test Article", snippet: "<b>Hello</b> world" }] },
          }),
          { status: 200 },
        );
      }
      if (url.includes("prop=extracts")) {
        return new Response(
          JSON.stringify({
            query: { pages: { "1": { title: "Test Article", extract: "Official API extract text." } } },
          }),
          { status: 200 },
        );
      }
      return new Response("captcha challenge", { status: 202 });
    },
  });
  const wikiSnips = await wikiResearcher.fetchWebSnippets("test wikipedia query");
  assert.equal(wikiSnips.length, 1);
  assert.equal(wikiSnips[0].title, "Test Article");
  assert.equal(wikiSnips[0].snippet, "Official API extract text.");
  db.close();
});

test("Skill Compiler cleans up draft fallback stages on real compile, detects run commands, and uses backup model on quota/timeout", async () => {
  const db = openDatabase(":memory:");
  const memory = createMemoryStore(db);
  const { createSkillCompiler, isRunCommand } = require("../src/omnitask/brain/skill-compiler");

  // 1. Run-intent detection never matches conditional teaching rules
  assert.equal(isRunCommand("run this job"), true);
  assert.equal(isRunCommand("start"), true);
  assert.equal(isRunCommand("Please run it now!"), true);
  assert.equal(isRunCommand("When an alert appears, run this job"), false);

  // 2. Typing "run this job" returns run_requested without mutating playbook
  const job = memory.createJob({ name: "Untitled Job" });
  const runCompiler = createSkillCompiler({ memory });
  const runRes = await runCompiler.compileTurn({ jobId: job.id, instruction: "run this job" });
  assert.equal(runRes.action, "run_requested");
  assert.equal(memory.getJob(job.id).playbook.stages.length, 0);

  // 3. First failed compile saves draft stages (no backup available); next real compile (via backup model on quota error!) cleanly replaces those drafts
  let callCount = 0;
  let allowBackup = false;
  const compiler = createSkillCompiler({
    memory,
    llm: {
      complete: async (req) => {
        callCount++;
        if (callCount === 1) throw Error("Live WebSocket response timed out after 20s.");
        if (req.protocol === "live_websocket") {
          const err = Error("code 1011: You exceeded your current quota");
          err.isQuotaError = true;
          throw err;
        }
        return {
          text: JSON.stringify({
            suggestedName: "Process Desktop Folder",
            summary: "Cleanly process folder files.",
            playbook: {
              goal: "Process all files in Desktop temp folder cleanly.",
              context: "Windows File Explorer",
              stages: [
                { title: "Open Desktop temp folder", intent: "Open folder", guidance: "Use USER FOLDERS path", verifyCondition: "Folder open" },
                { title: "Process and save output", intent: "Process files", guidance: "Save results", verifyCondition: "Output saved" },
              ],
            },
            newRules: [],
            clarifyingQuestions: [],
            assistantReply: "Compiled cleanly.",
          }),
        };
      },
    },
    resolveFallbackConfig: async () =>
      allowBackup ? { protocol: "ollama", baseUrl: "http://127.0.0.1:11434", model: "local-backup" } : null,
  });

  const draftTurn = await compiler.compileTurn({
    jobId: job.id,
    instruction: "Open Desktop temp folder. Do something. Save output.",
    llmConfig: { protocol: "live_websocket", model: "live-model" },
  });
  assert.equal(draftTurn.usedFallback, true);
  assert.equal(draftTurn.job.playbook.stages.length, 3);
  assert.ok(draftTurn.job.playbook.stages.every((s) => s.isDraft === true));

  allowBackup = true;
  const realTurn = await compiler.compileTurn({
    jobId: job.id,
    instruction: "Use Desktop folder.",
    llmConfig: { protocol: "live_websocket", model: "live-model" },
  });
  assert.equal(realTurn.usedFallback, false);
  assert.equal(realTurn.job.playbook.stages.length, 2, "Prior draft fallback stages MUST be replaced cleanly");
  assert.ok(realTurn.job.playbook.stages.every((s) => !s.isDraft));
  assert.match(realTurn.assistantReply, /backup model: ollama \/ local-backup/i);
  db.close();
});
