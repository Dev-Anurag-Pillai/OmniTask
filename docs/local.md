# Running OmniTask 100% Locally (Offline & Private)

OmniTask works out of the box with zero cloud APIs or recurring fees using loopback inference servers on `127.0.0.1`.

---

## Option 1: Ollama (Recommended)

1. Install Ollama locally and pull a **vision-language model** (general `<=4B` or code-only models struggle with GUI grounding):
   ```powershell
   ollama pull qwen2.5vl:7b
   ```
   On machines with **24–32+ GB RAM** or dedicated VRAM, larger vision models such as `qwen3-vl` or `gemma4:12b` provide stronger multi-step reasoning and script generation.
2. Confirm Ollama is running on loopback:
   ```powershell
   Invoke-RestMethod http://127.0.0.1:11434/api/tags
   ```
3. In **OmniTask → Settings → Model profiles & task routing**:
   - Protocol: **Local Loopback (Ollama)**
   - Base URL: `http://127.0.0.1:11434` *(non-loopback hosts and `:cloud` proxy tags are intentionally blocked for privacy)*
   - Click **Test connection**, pick your vision model, and click **Save profile**.

### Automatic Performance Safeguards
OmniTask tunes Ollama calls automatically for consumer laptops:
- Disables verbose hidden chain-of-thought (`think: false`, with automatic retry if your Ollama version doesn't accept `think`) so vision JSON steps finish in seconds instead of timing out.
- Keeps the model warm (`keep_alive: "10m"`).
- Caps default context (`options.num_ctx: 8192`) so large vision models don't exhaust 16 GB RAM with 65k+ KV caches.

---

## Option 2: LM Studio or Local GGUF Server

1. Start the local Chat Completions-compatible server inside **LM Studio** (default `http://127.0.0.1:1234/v1`) or your **local GGUF vision server** (default `http://127.0.0.1:8080/v1`).
2. In **Settings**, choose **Local Loopback (LM Studio)** or **Local Vision Server (GGUF)**, click **Test connection**, select your loaded vision model, and save.

---

## Offline Voice Dictation

No paid speech API or mandatory large download is required:
- On Windows, OmniTask falls back automatically to built-in offline **`System.Speech.Recognition`** (plus renderer Web Speech fallback when available).
- If you run your own local **Whisper** loopback server (default port `8178`), OmniTask detects and uses it automatically.

---

## Combining Local + Cloud (Hybrid Setup)

Many users get the best cost/accuracy/privacy balance by pairing:
- **Live screen streaming** → Cloud WebSocket live endpoint
- **Reasoning & skill authoring** → Local Ollama / self-hosted Qwen server
- **Backup / quota failover** → Local Ollama (`127.0.0.1:11434`)

That way, cloud rate limits never stall a shift, and your local machine handles heavy planning and offline tasks for free.
