const { spawn } = require("node:child_process");

// Isolated Windows low-level input recorder helper.
// Uses WH_MOUSE_LL / WH_KEYBOARD_LL inside a dedicated .NET message-pump process
// so the Electron UI thread never blocks and zero native C++ addons are required.
// Emits newline-delimited JSON events to stdout and shuts down cleanly on stdin "stop".

const WIN32_HOOK_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$writer = [IO.StreamWriter]::new([Console]::OpenStandardOutput(), [Text.UTF8Encoding]::new($false))
$writer.AutoFlush = $true
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

public static class InputTap {
  public delegate IntPtr HookProc(int nCode, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int idHook, HookProc lpfn, IntPtr hMod, uint dwThreadId);
  [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr hhk);
  [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);
  [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string lpModuleName);
  [DllImport("user32.dll")] static extern void PostThreadMessage(uint idThread, uint msg, IntPtr wParam, IntPtr lParam);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();

  [StructLayout(LayoutKind.Sequential)] struct POINT { public int x, y; }
  [StructLayout(LayoutKind.Sequential)] struct MSLLHOOKSTRUCT { public POINT pt; public uint mouseData, flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KBDLLHOOKSTRUCT { public uint vkCode, scanCode, flags, time; public IntPtr extra; }

  static IntPtr mouseHook = IntPtr.Zero;
  static IntPtr keyHook = IntPtr.Zero;
  static HookProc mouseProc, keyProc;
  static uint pumpThreadId;
  static Action<string> emit;

  public static void Run(Action<string> onEvent) {
    emit = onEvent;
    pumpThreadId = GetCurrentThreadId();
    mouseProc = MouseCallback;
    keyProc = KeyCallback;
    using (var proc = Process.GetCurrentProcess())
    using (var mod = proc.MainModule) {
      var hMod = GetModuleHandle(mod.ModuleName);
      mouseHook = SetWindowsHookEx(14, mouseProc, hMod, 0);
      keyHook = SetWindowsHookEx(13, keyProc, hMod, 0);
    }
    var watcher = new Thread(() => {
      try {
        while (true) {
          var line = Console.ReadLine();
          if (line == null || line.Trim() == "stop") {
            PostThreadMessage(pumpThreadId, 0x0012, IntPtr.Zero, IntPtr.Zero);
            break;
          }
        }
      } catch {
        PostThreadMessage(pumpThreadId, 0x0012, IntPtr.Zero, IntPtr.Zero);
      }
    });
    watcher.IsBackground = true;
    watcher.Start();
    emit("{\"type\":\"ready\"}");
    Application.Run();
    if (mouseHook != IntPtr.Zero) UnhookWindowsHookEx(mouseHook);
    if (keyHook != IntPtr.Zero) UnhookWindowsHookEx(keyHook);
  }

  static IntPtr MouseCallback(int nCode, IntPtr wParam, IntPtr lParam) {
    if (nCode >= 0) {
      int msg = wParam.ToInt32();
      if (msg == 0x0201 || msg == 0x0204 || msg == 0x020A) {
        var info = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
        string kind = msg == 0x0201 ? "left_click" : (msg == 0x0204 ? "right_click" : "wheel");
        int delta = msg == 0x020A ? (short)((info.mouseData >> 16) & 0xffff) : 0;
        emit("{\"type\":\"" + kind + "\",\"x\":" + info.pt.x + ",\"y\":" + info.pt.y + ",\"delta\":" + delta + "}");
      }
    }
    return CallNextHookEx(mouseHook, nCode, wParam, lParam);
  }

  static IntPtr KeyCallback(int nCode, IntPtr wParam, IntPtr lParam) {
    if (nCode >= 0 && (wParam.ToInt32() == 0x0100 || wParam.ToInt32() == 0x0104)) {
      var info = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
      if (info.vkCode == 27) {
        emit("{\"type\":\"escape\"}");
      } else {
        emit("{\"type\":\"key\",\"vk\":" + info.vkCode + "}");
      }
    }
    return CallNextHookEx(keyHook, nCode, wParam, lParam);
  }
}
'@ -ReferencedAssemblies System.Windows.Forms
[InputTap]::Run({ param($line) $writer.WriteLine($line) })
`;

function startWin32InputHook(onEvent) {
  if (process.platform !== "win32") {
    return { stop: () => {} };
  }
  const child = spawn(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", WIN32_HOOK_SCRIPT],
    {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  let stopped = false;
  child.on("error", (err) => {
    if (!stopped) console.error("[OmniTask Recorder] Hook spawn error:", err.message);
  });
  child.stderr.on("data", (chunk) => {
    const text = chunk.toString("utf8").trim();
    if (text && !stopped) console.error("[OmniTask Recorder]", text.slice(0, 300));
  });
  let buf = "";
  child.stdout.on("data", (chunk) => {
    if (stopped) return;
    buf += chunk.toString("utf8");
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() || "";
    for (const line of lines) {
      if (!line.trim() || stopped) continue;
      try {
        onEvent(JSON.parse(line));
      } catch {
        // Ignore malformed helper output.
      }
    }
  });
  return {
    stop() {
      if (stopped) return;
      stopped = true;
      try {
        child.stdin?.write("stop\n");
        child.stdin?.end();
      } catch {
        // Ignore if already exited.
      }
      setTimeout(() => {
        try {
          if (child.exitCode === null && !child.killed) child.kill("SIGKILL");
        } catch {
          // Ignore already exited.
        }
      }, 150).unref?.();
    },
  };
}

module.exports = { startWin32InputHook };
