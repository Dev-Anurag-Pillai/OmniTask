const { uid } = require("../brain/db");

const ROLE_IDS = Object.freeze(["standard", "live", "reasoning", "fallback"]);

const ROLE_META = Object.freeze([
  {
    id: "standard",
    label: "Standard screen actions",
    description: "Turn-by-turn Observe → Think → Act → Verify loop (default for other roles).",
  },
  {
    id: "live",
    label: "Live screen streaming",
    description: "Continuous real-time WebSocket vision & voice loop (Live Stream mode).",
  },
  {
    id: "reasoning",
    label: "Reasoning, planning & skill authoring",
    description: "Skill Compiler, Watch & Learn synthesis, research distillation, and writing scripts.",
  },
  {
    id: "fallback",
    label: "Backup / quota failover",
    description: "Tried automatically when the active model hits quota limits, HTTP 429, or timeouts.",
  },
]);

function profileSecretSlot(profileId) {
  return `llm:profile:${profileId}`;
}

function normalizeProfile(raw = {}) {
  const protocol = String(raw.protocol || "ollama").trim();
  const id = String(raw.id || uid("prof")).trim().slice(0, 80);
  return {
    id,
    name: String(raw.name || `${protocol}${raw.model ? ` · ${raw.model}` : ""}`).trim().slice(0, 80),
    protocol,
    baseUrl: String(raw.baseUrl || "").trim(),
    model: String(raw.model || "").trim(),
  };
}

function normalizeRoles(raw = {}, profiles = []) {
  const validIds = new Set(profiles.map((p) => p.id));
  const out = {
    standard: validIds.has(raw?.standard) ? raw.standard : profiles[0]?.id || "",
    live: raw?.live && validIds.has(raw.live) ? raw.live : "",
    reasoning: raw?.reasoning && validIds.has(raw.reasoning) ? raw.reasoning : "",
    fallback: raw?.fallback && validIds.has(raw.fallback) ? raw.fallback : "",
  };
  return out;
}

function createProfileManager({ memory, secrets, llm } = {}) {
  function ensureMigrated() {
    let profiles = memory.getSetting("llmProfiles", null);
    let roles = memory.getSetting("llmRoles", null);
    if (!Array.isArray(profiles) || profiles.length === 0) {
      const legacy = memory.getSetting("llmConfig", {
        protocol: "ollama",
        baseUrl: "http://127.0.0.1:11434",
        model: "",
      });
      const defaultProf = normalizeProfile({
        id: "prof_default",
        name: legacy?.model ? `Default · ${legacy.model}` : "Default endpoint",
        protocol: legacy?.protocol || "ollama",
        baseUrl: legacy?.baseUrl || "http://127.0.0.1:11434",
        model: legacy?.model || "",
      });
      profiles = [defaultProf];
      roles = {
        standard: defaultProf.id,
        live: defaultProf.protocol === "live_websocket" ? defaultProf.id : "",
        reasoning: "",
        fallback: "",
      };
      // Copy legacy protocol-scoped encrypted secret if present without exposing plaintext.
      if (secrets?.hasSecret?.(`llm:${defaultProf.protocol}`) && !secrets?.hasSecret?.(profileSecretSlot(defaultProf.id))) {
        const legacyKey = secrets.getSecret(`llm:${defaultProf.protocol}`);
        if (legacyKey) {
          try {
            secrets.setSecret(profileSecretSlot(defaultProf.id), legacyKey);
          } catch {
            // Keep reading legacy slot gracefully.
          }
        }
      }
      memory.setSetting("llmProfiles", profiles);
      memory.setSetting("llmRoles", roles);
    } else {
      profiles = profiles.map(normalizeProfile);
      roles = normalizeRoles(roles, profiles);
    }
    return { profiles, roles };
  }

  function getSecretForProfile(profile) {
    if (!profile) return "";
    const profKey = secrets?.getSecret?.(profileSecretSlot(profile.id));
    if (profKey) return profKey;
    return secrets?.getSecret?.(`llm:${profile.protocol}`) || "";
  }

  function hasSecretForProfile(profile) {
    if (!profile) return false;
    return Boolean(
      secrets?.hasSecret?.(profileSecretSlot(profile.id)) ||
        secrets?.hasSecret?.(`llm:${profile.protocol}`),
    );
  }

  function listProfiles({ redactKey = true } = {}) {
    const { profiles } = ensureMigrated();
    return profiles.map((p) => {
      const hasApiKey = hasSecretForProfile(p);
      return redactKey ? { ...p, hasApiKey } : { ...p, hasApiKey, apiKey: getSecretForProfile(p) };
    });
  }

  function getRoles() {
    return ensureMigrated().roles;
  }

  function getProfile(profileId, { redactKey = false } = {}) {
    const { profiles } = ensureMigrated();
    const prof = profiles.find((p) => p.id === profileId) || null;
    if (!prof) return null;
    const hasApiKey = hasSecretForProfile(prof);
    return redactKey ? { ...prof, hasApiKey } : { ...prof, hasApiKey, apiKey: getSecretForProfile(prof) };
  }

  function saveProfile(input = {}) {
    const { profiles, roles } = ensureMigrated();
    const existingIdx = input.id ? profiles.findIndex((p) => p.id === input.id) : -1;
    const next = normalizeProfile({
      ...(existingIdx >= 0 ? profiles[existingIdx] : {}),
      ...input,
      id: existingIdx >= 0 ? profiles[existingIdx].id : input.id || uid("prof"),
    });
    if (!next.name) next.name = `${next.protocol}${next.model ? ` · ${next.model}` : ""}`;

    if (existingIdx >= 0) profiles[existingIdx] = next;
    else profiles.push(next);

    if (input.clearApiKey) {
      secrets?.deleteSecret?.(profileSecretSlot(next.id));
    } else if (typeof input.apiKey === "string" && input.apiKey.trim()) {
      secrets?.setSecret?.(profileSecretSlot(next.id), input.apiKey.trim());
    }

    const nextRoles = normalizeRoles(roles, profiles);
    memory.setSetting("llmProfiles", profiles);
    memory.setSetting("llmRoles", nextRoles);
    syncLegacyConfig(profiles, nextRoles);
    return getProfile(next.id, { redactKey: true });
  }

  function deleteProfile(profileId) {
    const { profiles, roles } = ensureMigrated();
    if (profiles.length <= 1) {
      throw Error("Keep at least one model profile configured.");
    }
    const filtered = profiles.filter((p) => p.id !== profileId);
    if (filtered.length === profiles.length) return false;
    secrets?.deleteSecret?.(profileSecretSlot(profileId));
    const nextRoles = { ...roles };
    for (const r of ROLE_IDS) {
      if (nextRoles[r] === profileId) {
        nextRoles[r] = r === "standard" ? filtered[0].id : "";
      }
    }
    const cleanRoles = normalizeRoles(nextRoles, filtered);
    memory.setSetting("llmProfiles", filtered);
    memory.setSetting("llmRoles", cleanRoles);
    syncLegacyConfig(filtered, cleanRoles);
    return true;
  }

  function setRoles(patch = {}) {
    const { profiles, roles } = ensureMigrated();
    const merged = normalizeRoles({ ...roles, ...patch }, profiles);
    memory.setSetting("llmRoles", merged);
    syncLegacyConfig(profiles, merged);
    return merged;
  }

  function syncLegacyConfig(profiles, roles) {
    const primary = profiles.find((p) => p.id === roles.standard) || profiles[0];
    if (primary) {
      memory.setSetting("llmConfig", {
        protocol: primary.protocol,
        baseUrl: primary.baseUrl,
        model: primary.model,
      });
    }
  }

  // Legacy single-endpoint save updates the active `standard` profile in place.
  function saveLegacyConfig({ protocol, baseUrl, model, apiKey, clearApiKey }) {
    const { roles } = ensureMigrated();
    const targetId = roles.standard || "prof_default";
    const saved = saveProfile({
      id: targetId,
      name: model ? `Default · ${model}` : "Default endpoint",
      protocol,
      baseUrl,
      model,
      apiKey,
      clearApiKey,
    });
    if (clearApiKey && protocol) {
      secrets?.deleteSecret?.(`llm:${protocol}`);
    } else if (typeof apiKey === "string" && apiKey.trim() && protocol) {
      secrets?.setSecret?.(`llm:${protocol}`, apiKey.trim());
    }
    return {
      protocol: saved.protocol,
      baseUrl: saved.baseUrl,
      model: saved.model,
      hasApiKey: saved.hasApiKey,
    };
  }

  function resolveRoleConfig(role = "standard", { redactKey = false } = {}) {
    const { profiles, roles } = ensureMigrated();
    const assignedId = roles[role];
    let prof = assignedId ? profiles.find((p) => p.id === assignedId) : null;
    if (!prof) {
      // Fallback role returns null when explicitly unset so callers can auto-probe local Ollama.
      if (role === "fallback") return null;
      prof = profiles.find((p) => p.id === roles.standard) || profiles[0] || null;
    }
    if (!prof) return null;
    const hasApiKey = hasSecretForProfile(prof);
    const base = {
      profileId: prof.id,
      profileName: prof.name,
      protocol: prof.protocol,
      baseUrl: prof.baseUrl,
      model: prof.model,
      hasApiKey,
    };
    return redactKey ? base : { ...base, apiKey: getSecretForProfile(prof) };
  }

  function getSecretForTest({ profileId, protocol, apiKey }) {
    if (typeof apiKey === "string" && apiKey.trim()) return apiKey.trim();
    if (profileId) {
      const p = getProfile(profileId, { redactKey: false });
      if (p?.apiKey) return p.apiKey;
    }
    return secrets?.getSecret?.(`llm:${protocol}`) || "";
  }

  async function resolveFallbackConfig(_err, primaryCfg) {
    // 1. Explicit user-assigned Backup/Failover profile takes top priority.
    const explicit = resolveRoleConfig("fallback", { redactKey: false });
    if (
      explicit?.protocol &&
      explicit?.model &&
      !(
        explicit.protocol === primaryCfg?.protocol &&
        explicit.baseUrl === primaryCfg?.baseUrl &&
        explicit.model === primaryCfg?.model
      )
    ) {
      return explicit;
    }

    // 2. Otherwise honor `allowAutoFallback` by probing local loopback Ollama automatically.
    if (!memory.getSetting("allowAutoFallback", true)) return null;
    if (primaryCfg?.protocol === "ollama") return null;
    if (!llm?.listModels) return null;
    try {
      const models = await llm.listModels({
        protocol: "ollama",
        baseUrl: "http://127.0.0.1:11434",
      });
      if (!models.length) return null;
      const preferred =
        models.find((m) => /qwen3-vl|qwen2\.5vl|llava|gemma4|qwen3\.5/i.test(m)) || models[0];
      return {
        profileId: "auto_ollama",
        profileName: `Local Ollama · ${preferred}`,
        protocol: "ollama",
        baseUrl: "http://127.0.0.1:11434",
        model: preferred,
      };
    } catch {
      return null;
    }
  }

  function getRoutingSummary() {
    const { profiles, roles } = ensureMigrated();
    return {
      profiles: profiles.map((p) => ({ ...p, hasApiKey: hasSecretForProfile(p) })),
      roles,
      roleMeta: ROLE_META,
    };
  }

  return {
    listProfiles,
    getProfile,
    getRoles,
    saveProfile,
    deleteProfile,
    setRoles,
    saveLegacyConfig,
    resolveRoleConfig,
    resolveFallbackConfig,
    getSecretForTest,
    getRoutingSummary,
    ROLE_IDS,
    ROLE_META,
  };
}

module.exports = {
  createProfileManager,
  ROLE_IDS,
  ROLE_META,
  profileSecretSlot,
};
