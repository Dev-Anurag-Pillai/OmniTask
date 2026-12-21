// Zero-dependency Web Speech API dictation fallback for environments without
// a bundled local speech server binary.

interface SpeechRecognitionResultLike {
  readonly length: number;
  readonly isFinal: boolean;
  [index: number]: { transcript: string };
}

interface SpeechRecognitionEventLike {
  readonly resultIndex: number;
  readonly results: { readonly length: number; [index: number]: SpeechRecognitionResultLike };
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

type SpeechCtor = new () => SpeechRecognitionLike;

function getSpeechCtor(): SpeechCtor | null {
  const win = window as unknown as {
    SpeechRecognition?: SpeechCtor;
    webkitSpeechRecognition?: SpeechCtor;
  };
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

export function isBrowserDictationSupported(): boolean {
  return !!getSpeechCtor();
}

export function startDictation({
  onTranscript,
  onError,
  onEnd,
}: {
  onTranscript: (text: string, isFinal: boolean) => void;
  onError?: (message: string) => void;
  onEnd?: () => void;
}): (() => void) | null {
  const Ctor = getSpeechCtor();
  if (!Ctor) {
    onError?.("Voice dictation requires a local speech server or microphone-enabled runtime.");
    return null;
  }
  const recognition = new Ctor();
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.lang = navigator.language || "en-US";
  recognition.onresult = (event) => {
    let chunk = "";
    let hasFinal = false;
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const res = event.results[i];
      chunk += res[0]?.transcript || "";
      if (res.isFinal) hasFinal = true;
    }
    if (chunk.trim()) onTranscript(chunk.trim(), hasFinal);
  };
  recognition.onerror = (ev) => {
    onError?.(ev.error ? `Dictation error: ${ev.error}` : "Microphone dictation error.");
  };
  recognition.onend = () => onEnd?.();
  recognition.start();
  return () => {
    try {
      recognition.stop();
    } catch {
      // Already stopped.
    }
  };
}
