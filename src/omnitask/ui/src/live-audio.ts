// Captures live microphone audio and streams downsampled 16 kHz Int16 PCM chunks
// to the active bidirectional live WebSocket session for mid-action voice coaching.

function downsampleFloat32ToInt16Pcm(input: Float32Array, inputRate: number, targetRate = 16000): Uint8Array {
  const ratio = Math.max(1, inputRate / targetRate);
  const outLength = Math.max(1, Math.floor(input.length / ratio));
  const buffer = new ArrayBuffer(outLength * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < outLength; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end; j++) {
      sum += input[j];
      count++;
    }
    const sample = Math.max(-1, Math.min(1, count > 0 ? sum / count : input[start] || 0));
    view.setInt16(i * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
  return new Uint8Array(buffer);
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export async function startLivePcmMic({
  onChunk,
  onError,
  targetRate = 16000,
}: {
  onChunk: (base64Pcm: string, sampleRate: number) => void;
  onError?: (message: string) => void;
  targetRate?: number;
}): Promise<() => void> {
  if (!navigator.mediaDevices?.getUserMedia) {
    onError?.("Microphone capture is unavailable in this environment.");
    return () => {};
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
    },
  });
  const ctx = new AudioContext();
  const source = ctx.createMediaStreamSource(stream);
  const processor = ctx.createScriptProcessor(4096, 1, 1);

  processor.onaudioprocess = (event) => {
    const floatData = event.inputBuffer.getChannelData(0);
    const pcmBytes = downsampleFloat32ToInt16Pcm(floatData, ctx.sampleRate, targetRate);
    if (pcmBytes.length > 0) {
      onChunk(uint8ToBase64(pcmBytes), targetRate);
    }
  };

  source.connect(processor);
  processor.connect(ctx.destination);

  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    try {
      processor.disconnect();
      source.disconnect();
      for (const track of stream.getTracks()) track.stop();
      ctx.close().catch(() => {});
    } catch {
      // Already stopped.
    }
  };
}
