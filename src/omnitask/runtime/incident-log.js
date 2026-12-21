const fs = require("node:fs");
const path = require("node:path");

function saveScreenshot(screenshotsDir, runId, stepIndex, dataUrl) {
  if (!screenshotsDir || !dataUrl || typeof dataUrl !== "string") return null;
  const match = /^data:image\/(jpeg|png);base64,(.+)$/.exec(dataUrl);
  if (!match) return null;
  try {
    const ext = match[1] === "jpeg" ? "jpg" : "png";
    const dir = path.join(screenshotsDir, runId);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `step-${String(stepIndex).padStart(3, "0")}.${ext}`);
    fs.writeFileSync(file, Buffer.from(match[2], "base64"));
    return file;
  } catch {
    return null;
  }
}

function logIncident({ memory, screenshotsDir, runId, jobId, stepIndex, title, context, screenshotDataUrl }) {
  const screenshotPath = saveScreenshot(screenshotsDir, runId, stepIndex, screenshotDataUrl);
  const incident = memory.createIncident({
    runId,
    jobId,
    stepIndex,
    title,
    context,
    screenshotPath,
  });
  memory.addMessage(jobId, {
    role: "assistant",
    kind: "execution_event",
    content: `Incident logged at step ${stepIndex + 1}: ${title}`,
    metadata: { runId, incidentId: incident.id, stepIndex, screenshotPath },
  });
  return incident;
}

module.exports = { saveScreenshot, logIncident };
