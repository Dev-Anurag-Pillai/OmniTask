const fs = require("node:fs");
const http = require("node:http");
const { timingSafeEqual } = require("node:crypto");

function safeCompareToken(provided, expected) {
  if (!provided || !expected) return false;
  const a = Buffer.from(String(provided));
  const b = Buffer.from(String(expected));
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function createFolderWatcher({ directory, debounceMs = 1500, onTrigger }) {
  if (!directory || !fs.existsSync(directory)) return null;
  // Normalize Windows 8.3 short names/casing to prevent libuv fs-event.c assertions.
  let realDir = directory;
  try {
    realDir = fs.realpathSync.native ? fs.realpathSync.native(directory) : fs.realpathSync(directory);
  } catch {
    return null;
  }
  let timer = null;
  let lastFile = "";
  const watcher = fs.watch(realDir, { recursive: false }, (eventType, filename) => {
    lastFile = filename ? String(filename) : "";
    clearTimeout(timer);
    timer = setTimeout(() => {
      onTrigger({ eventType, filename: lastFile, directory: realDir });
    }, debounceMs);
    timer.unref?.();
  });
  watcher.on("error", () => {
    clearTimeout(timer);
  });
  return {
    close() {
      clearTimeout(timer);
      watcher.close();
    },
  };
}

function createWindowWatcher({ apps, titlePattern, pollMs = 5000, onTrigger }) {
  let compiled;
  try {
    compiled = new RegExp(titlePattern, "i");
  } catch {
    return null;
  }
  const seenHandles = new Set();
  const timer = setInterval(async () => {
    try {
      const windows = await apps.listWindows();
      const current = new Set();
      for (const win of windows) {
        const key = `${win.handle || win.id}:${win.title}`;
        current.add(key);
        if (!seenHandles.has(key) && (compiled.test(win.title) || compiled.test(win.processName || ""))) {
          onTrigger({ window: win });
        }
      }
      seenHandles.clear();
      for (const k of current) seenHandles.add(k);
    } catch {
      // Ignore transient OS enumeration errors.
    }
  }, Math.max(1000, pollMs));
  timer.unref?.();
  return {
    close() {
      clearInterval(timer);
    },
  };
}

// Opt-in loopback-only webhook trigger server protected by bearer token.
function createWebhookServer({ port = 0, token, onTrigger }) {
  const server = http.createServer((req, res) => {
    if (req.method !== "POST") {
      res.writeHead(405).end("Method Not Allowed");
      return;
    }
    const auth = req.headers.authorization || "";
    const provided = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    if (!token || !safeCompareToken(provided, token)) {
      res.writeHead(401).end("Unauthorized");
      return;
    }
    const match = /^\/trigger\/([A-Za-z0-9_-]+)$/.exec(req.url || "");
    if (!match) {
      res.writeHead(404).end("Not Found");
      return;
    }
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 65_536) req.destroy();
    });
    req.on("end", () => {
      let payload = {};
      try {
        if (body.trim()) payload = JSON.parse(body);
      } catch {
        res.writeHead(400).end("Invalid JSON");
        return;
      }
      onTrigger(match[1], payload);
      res.writeHead(202, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ accepted: true, scheduleId: match[1] }));
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        port: addr.port,
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

module.exports = {
  createFolderWatcher,
  createWindowWatcher,
  createWebhookServer,
  safeCompareToken,
};
