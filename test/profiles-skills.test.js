const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { openDatabase } = require("../src/omnitask/brain/db");
const { createMemoryStore } = require("../src/omnitask/brain/memory");
const { createProfileManager } = require("../src/omnitask/main/llm-profiles");
const { createSkillForge, buildSanitizedEnv, sanitizeSkillName } = require("../src/omnitask/runtime/skill-forge");
const { createAutonomousRuntime } = require("../src/omnitask/runtime/loop");
const { buildLiveLoopTools } = require("../src/omnitask/runtime/live-loop");
const { requiresConfirmation } = require("../src/omnitask/runtime/autonomy");
const { createSafetyController } = require("../src/omnitask/motor/safety");

function makeMockSecrets() {
  const store = new Map();
  return {
    setSecret(slot, val) {
      store.set(slot, String(val));
    },
    getSecret(slot) {
      return store.get(slot) || "";
    },
    hasSecret(slot) {
      return store.has(slot);
    },
    deleteSecret(slot) {
      store.delete(slot);
    },
  };
}

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeMotor({ confirmResult = true, llmComplete = async () => ({ text: "{}" }) } = {}) {
  const confirmations = [];
  const safety = createSafetyController({
    confirmHandler: async (req) => {
      confirmations.push(req);
      return confirmResult;
    },
  });
  return {
    confirmations,
    safety,
    captureScreen: async () => ({
      image: "",
      activeWindow: { title: "Desktop", bounds: { x: 0, y: 0, width: 1280, height: 720 } },
      bounds: { x: 0, y: 0, width: 1280, height: 720 },
      controls: [],
      openWindows: [],
      captureMode: "mock",
      captureMs: 1,
    }),
    diffFrames: () => false,
    pointer: { click: async () => {}, doubleClick: async () => {}, rightClick: async () => {}, drag: async () => {}, scroll: async () => {}, highlight: () => {}, clearMarks: () => {} },
    keyboard: { type: async () => {}, press: async () => {} },
    apps: { launchApp: async (t) => ({ launched: true, name: t }), focusWindow: async () => true, getActiveWindow: async () => ({ title: "Desktop" }) },
    llm: { complete: llmComplete },
  };
}

test("llm-profiles migrates legacy llmConfig, keeps per-profile secrets isolated, and prioritizes explicit fallback", async () => {
  const db = openDatabase(":memory:");
  const memory = createMemoryStore(db);
  const secrets = makeMockSecrets();

  // Seed legacy single-endpoint setup.
  memory.setSetting("llmConfig", {
    protocol: "chat_completions",
    baseUrl: "https://api.example.test/v1",
    model: "vision-fast",
  });
  secrets.setSecret("llm:chat_completions", "legacy-secret-111");

  let ollamaProbed = false;
  const pm = createProfileManager({
    memory,
    secrets,
    llm: {
      listModels: async () => {
        ollamaProbed = true;
        return ["llava:7b"];
      },
    },
  });

  // Legacy endpoint migrated seamlessly.
  const std = pm.resolveRoleConfig("standard");
  assert.equal(std.model, "vision-fast");
  assert.equal(std.apiKey, "legacy-secret-111");
  assert.equal(pm.resolveRoleConfig("fallback"), null);

  // Add second chat_completions profile (different key, zero collision!).
  const reasoner = pm.saveProfile({
    name: "Remote Reasoning",
    protocol: "chat_completions",
    baseUrl: "https://reasoner.example.test/v1",
    model: "qwen-reasoner",
    apiKey: "reasoner-secret-222",
  });
  const live = pm.saveProfile({
    name: "Live Stream",
    protocol: "live_websocket",
    baseUrl: "wss://live.example.test/ws",
    model: "live-model-1",
    apiKey: "live-secret-333",
  });
  const backup = pm.saveProfile({
    name: "Backup Model",
    protocol: "ollama",
    baseUrl: "http://127.0.0.1:11434",
    model: "qwen2.5vl:7b",
  });

  pm.setRoles({
    live: live.id,
    reasoning: reasoner.id,
    fallback: backup.id,
  });

  assert.equal(pm.resolveRoleConfig("standard").apiKey, "legacy-secret-111");
  assert.equal(pm.resolveRoleConfig("reasoning").apiKey, "reasoner-secret-222");
  assert.equal(pm.resolveRoleConfig("live").apiKey, "live-secret-333");

  // Explicit fallback profile beats automatic Ollama probe.
  const fb = await pm.resolveFallbackConfig(Error("429"), pm.resolveRoleConfig("live"));
  assert.equal(fb.model, "qwen2.5vl:7b");
  assert.equal(ollamaProbed, false);

  // If explicit fallback matches failing primary, auto-probe Ollama takes over.
  const fb2 = await pm.resolveFallbackConfig(Error("429"), {
    protocol: "chat_completions",
    baseUrl: "https://x.test",
    model: "x",
  });
  assert.equal(fb2.model, "qwen2.5vl:7b");
  pm.setRoles({ fallback: "" });
  const fbAuto = await pm.resolveFallbackConfig(Error("429"), pm.resolveRoleConfig("live"));
  assert.equal(ollamaProbed, true);
  assert.equal(fbAuto.model, "llava:7b");

  // Deleting a role-assigned profile clears that role cleanly; last profile cannot be deleted.
  assert.equal(pm.deleteProfile(reasoner.id), true);
  assert.equal(pm.getRoles().reasoning, "");
  pm.deleteProfile(live.id);
  pm.deleteProfile(backup.id);
  assert.throws(() => pm.deleteProfile(pm.listProfiles()[0].id), /at least one/i);
  db.close();
});

test("skill-forge creates, runs, persists, reuses real scripts safely and enforces guardrails", async () => {
  const dir = makeTempDir("omnitask-skills-");
  const db = openDatabase(":memory:");
  const memory = createMemoryStore(db);
  try {
    const forge = createSkillForge({ skillsDir: dir, memory });
    const runtimes = await forge.detectRuntimes({ force: true });
    assert.ok(runtimes.node, "Node runtime should be available");

    // 1. Secret env vars stripped from child process env.
    const cleanEnv = buildSanitizedEnv({
      PATH: process.env.PATH,
      MY_API_KEY: "super-secret",
      DB_PASSWORD: "pw",
      SAFE_FLAG: "ok",
    });
    assert.equal(cleanEnv.MY_API_KEY, undefined);
    assert.equal(cleanEnv.DB_PASSWORD, undefined);
    assert.equal(cleanEnv.SAFE_FLAG, "ok");
    assert.equal(sanitizeSkillName("../../evil!"), "evil");

    // 2. Reject invalid package specs (no flags/URLs/shell chars).
    await assert.rejects(() => forge.installPackage({ packageName: "--index-url http://bad" }), /Invalid package name/);
    await assert.rejects(() => forge.installPackage({ packageName: "pypdf; whoami" }), /Invalid package name/);

    // 3. Create, run & auto-save a real Node skill.
    const created = await forge.createAndRunSkill({
      name: "sum_numbers",
      runtime: "node",
      description: "Adds numeric CLI arguments and prints JSON.",
      argsHint: "<n1> <n2> ...",
      tags: "math json",
      code: "const total = process.argv.slice(2).reduce((a, b) => a + Number(b), 0); console.log(JSON.stringify({ total }));",
      args: ["12", "30", "8"],
    });
    assert.equal(created.ok, true);
    assert.equal(created.saved, true);
    assert.equal(JSON.parse(created.stdout).total, 50);
    assert.equal(fs.existsSync(created.skillPath), true);

    // 4. Reuse saved skill and confirm use_count increments.
    const rerun = await forge.runSavedSkill({ name: "sum_numbers", args: ["100", "23"] });
    assert.equal(rerun.ok, true);
    assert.equal(JSON.parse(rerun.stdout).total, 123);
    assert.equal(memory.getCustomSkill("sum_numbers").useCount, 2);
    assert.match(forge.formatSkillsForPrompt(), /sum_numbers \[node\]/);

    // 5. Real Python script check when Python is installed on this host.
    if (runtimes.python) {
      const pyRes = await forge.createAndRunSkill({
        name: "reverse_text",
        runtime: "python",
        description: "Reverses input text.",
        code: "import sys; print(sys.argv[1][::-1])",
        args: ["OmniTask"],
      });
      assert.equal(pyRes.ok, true);
      assert.equal(pyRes.stdout.trim(), "ksaTinmO");
    }

    // 6. AbortSignal kills a hanging script immediately (Esc parity).
    const ac = new AbortController();
    setTimeout(() => ac.abort("Esc pressed"), 120);
    const aborted = await forge.createAndRunSkill({
      name: "hang_test",
      runtime: "node",
      save: false,
      code: "setTimeout(() => console.log('late'), 15000);",
      signal: ac.signal,
    });
    assert.equal(aborted.ok, false);
    assert.equal(aborted.aborted, true);

    // 7. Delete removes file + DB row cleanly.
    assert.equal(forge.deleteSkill("sum_numbers"), true);
    assert.equal(memory.getCustomSkill("sum_numbers"), null);
    assert.equal(fs.existsSync(created.skillPath), false);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runtime enforces Supervised confirmation, Autonomous opt-in, and consult_reasoner routing", async () => {
  const dir = makeTempDir("omnitask-rt-skills-");
  const db = openDatabase(":memory:");
  const memory = createMemoryStore(db);
  try {
    const forge = createSkillForge({ skillsDir: dir, memory });
    const reasonerCalls = [];
    const motor = makeFakeMotor({
      confirmResult: true,
      llmComplete: async (req) => {
        reasonerCalls.push(req);
        return { text: "Use argparse with pypdf PdfReader and PdfWriter." };
      },
    });
    const resolveRoleConfig = (role) => {
      if (role === "reasoning") {
        return { protocol: "chat_completions", baseUrl: "https://reason.test/v1", model: "reason-pro" };
      }
      return { protocol: "ollama", baseUrl: "http://127.0.0.1:11434", model: "fast-vis" };
    };

    assert.equal(requiresConfirmation("supervised", { type: "skill_create_and_run" }), true);
    assert.equal(requiresConfirmation("supervised", { type: "skill_list" }), false);
    assert.equal(requiresConfirmation("supervised", { type: "consult_reasoner" }), false);

    // Live loop tool builder exposes both skill tools and consult_reasoner when configured.
    const liveTools = buildLiveLoopTools({ allowOsUtilities: false }, { hasSkillForge: true, hasReasoner: true });
    const toolNames = liveTools.map((t) => t.name);
    for (const expected of ["skill_list", "skill_create_and_run", "skill_run", "skill_install_pkg", "consult_reasoner"]) {
      assert.ok(toolNames.includes(expected), `Missing live tool: ${expected}`);
    }

    const runtime = createAutonomousRuntime({
      motor,
      memory,
      skillForge: forge,
      resolveRoleConfig,
      getRuntimePrefs: () => ({ allowSelfBuiltSkills: true, allowWebResearch: false, enableFastPath: false }),
    });

    // 1. Supervised mode asks confirmation with code preview, consults reasoner, runs script, saves skill!
    const jobSup = memory.createJob({
      name: "Dynamic Skill Job",
      autonomyMode: "supervised",
      allowOsUtilities: false,
      playbook: { goal: "Consult reasoner and compute square", context: "", stages: [], adaptabilityNotes: [], errorPolicy: "" },
    });
    let turn = 0;
    const resSup = await runtime.runJob({
      jobId: jobSup.id,
      llmConfig: {
        protocol: "ollama",
        baseUrl: "http://127.0.0.1:11434",
        model: "fast-vis",
        overrideComplete: async ({ memoryEntries }) => {
          turn++;
          if (turn === 1) {
            return { thought: "Ask reasoner", actions: [{ type: "consult_reasoner", prompt: "Plan script" }] };
          }
          if (turn === 2) {
            assert.match(String(memoryEntries._last_reasoning_note || ""), /PdfReader/);
            return {
              thought: "Create square skill",
              actions: [{
                type: "skill_create_and_run",
                name: "square_val",
                runtime: "node",
                description: "Squares a number",
                code: "console.log(Number(process.argv[2]) ** 2);",
                args: ["9"],
              }],
            };
          }
          assert.match(String(memoryEntries._last_utility_result?.stdout || ""), /81/);
          return { thought: "All done", actions: [{ type: "done", summary: "Squared 9 -> 81." }] };
        },
      },
    });
    assert.equal(resSup.run.status, "completed");
    assert.equal(reasonerCalls.length, 1);
    assert.equal(reasonerCalls[0].model, "reason-pro");
    assert.equal(motor.confirmations.length, 1);
    assert.match(motor.confirmations[0].details, /Code preview:/);
    assert.ok(memory.getCustomSkill("square_val"));

    // 2. Unattended Autonomous mode refuses scripts when allowOsUtilities === false.
    const jobAuto = memory.createJob({
      name: "Unattended Blocked",
      autonomyMode: "autonomous",
      allowOsUtilities: false,
      playbook: { goal: "Run script", context: "", stages: [], adaptabilityNotes: [], errorPolicy: "" },
    });
    let autoTurn = 0;
    let sawBlockedMsg = "";
    await runtime.runJob({
      jobId: jobAuto.id,
      llmConfig: {
        protocol: "ollama",
        baseUrl: "http://127.0.0.1:11434",
        model: "fast-vis",
        overrideComplete: async ({ history }) => {
          autoTurn++;
          if (autoTurn === 1) {
            return { thought: "Try run", actions: [{ type: "skill_run", name: "square_val", args: ["4"] }] };
          }
          sawBlockedMsg = history[0]?.verifyDetail || "";
          return { thought: "Done", actions: [{ type: "done", summary: "Reported restriction." }] };
        },
      },
    });
    assert.match(sawBlockedMsg, /Allow OS file, clipboard & script tools/i);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
