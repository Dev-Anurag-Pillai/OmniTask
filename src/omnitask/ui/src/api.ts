interface OmniTaskBridge {
  invoke: <T = unknown>(channel: string, payload?: unknown) => Promise<{ ok: boolean; data?: T; error?: string }>;
  on: (eventName: string, handler: (...args: unknown[]) => void) => () => void;
}

declare global {
  interface Window {
    omnitask?: OmniTaskBridge;
  }
}

export async function call<T = unknown>(channel: string, payload?: unknown): Promise<T> {
  if (!window.omnitask) {
    throw Error("OmniTask desktop bridge is unavailable.");
  }
  const res = await window.omnitask.invoke<T>(channel, payload);
  if (!res.ok) {
    throw Error(res.error || "Operation failed.");
  }
  return res.data as T;
}

export function subscribe(eventName: string, handler: (...args: unknown[]) => void): () => void {
  if (!window.omnitask) return () => {};
  return window.omnitask.on(eventName, handler);
}
