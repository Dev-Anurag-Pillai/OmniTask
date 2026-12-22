const AUTONOMY_MODES = Object.freeze(["guide", "dry_run", "supervised", "autonomous"]);

const SENSITIVE_HINT_RE =
  /\b(delete|remove|trash|erase|pay|purchase|checkout|buy|transfer|wire|send|submit|publish|post|terminate|shutdown|format)\b/i;

function classifyRisk(action = {}, reasoning = "") {
  const type = String(action.type || action.action || "");
  if (["utility_exec", "fs_move", "fs_write_text", "fs_append_text", "skill_create_and_run", "skill_run", "skill_install_pkg"].includes(type)) return "high";
  if (["memory_set", "memory_append", "memory_delete", "memory_get", "clipboard_read", "fs_list", "fs_read_text", "skill_list", "consult_reasoner", "web_search"].includes(type)) {
    return "none";
  }
  if (type === "wait" || type === "done" || type === "incident") return "none";
  if (action.sensitive === true) return "high";

  const combined = `${action.targetLabel || ""} ${action.text || ""} ${reasoning || ""}`;
  if (SENSITIVE_HINT_RE.test(combined)) return "high";
  if (type === "click" || type === "double_click" || type === "right_click" || type === "type" || type === "press") {
    return "medium";
  }
  return "low";
}

function requiresConfirmation(autonomyMode, action = {}, reasoning = "") {
  if (autonomyMode === "guide" || autonomyMode === "dry_run") return false;
  if (autonomyMode === "autonomous") return false;
  // Supervised mode pauses for explicit click confirmation on high-risk / irreversible actions.
  return classifyRisk(action, reasoning) === "high";
}

module.exports = {
  AUTONOMY_MODES,
  classifyRisk,
  requiresConfirmation,
};
