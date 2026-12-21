(() => {
  const api = window.omniCapture;
  if (!api) return;

  const video = document.getElementById("video");
  const frameCanvas = document.getElementById("frame");
  const frameCtx = frameCanvas.getContext("2d", { willReadFrequently: false });
  const diffCanvas = document.getElementById("diff");
  const diffW = 64;
  const diffH = 36;
  diffCanvas.width = diffW;
  diffCanvas.height = diffH;
  const diffCtx = diffCanvas.getContext("2d", { willReadFrequently: true });
  const gridCanvas = document.createElement("canvas");
  const gridCtx = gridCanvas.getContext("2d", { willReadFrequently: false });

  function renderAnnotatedGrid(sourceCanvas, outW, outH, quality) {
    if (gridCanvas.width !== outW || gridCanvas.height !== outH) {
      gridCanvas.width = outW;
      gridCanvas.height = outH;
    }
    gridCtx.drawImage(sourceCanvas, 0, 0, outW, outH);
    gridCtx.save();
    // Faint 0-1000 normalized ruler grid so vision models read exact click coordinates.
    gridCtx.strokeStyle = "rgba(255, 80, 80, 0.22)";
    gridCtx.lineWidth = 1;
    gridCtx.font = "bold 11px ui-monospace, Consolas, monospace";
    gridCtx.textBaseline = "top";
    for (let v = 100; v <= 900; v += 100) {
      const x = Math.round((v * outW) / 1000) + 0.5;
      const y = Math.round((v * outH) / 1000) + 0.5;
      gridCtx.beginPath();
      gridCtx.moveTo(x, 0);
      gridCtx.lineTo(x, outH);
      gridCtx.stroke();
      gridCtx.beginPath();
      gridCtx.moveTo(0, y);
      gridCtx.lineTo(outW, y);
      gridCtx.stroke();
      // Top ruler badge
      const label = String(v);
      const tw = gridCtx.measureText(label).width;
      gridCtx.fillStyle = "rgba(0, 0, 0, 0.65)";
      gridCtx.fillRect(x - tw / 2 - 2, 2, tw + 4, 14);
      gridCtx.fillStyle = "rgba(255, 255, 255, 0.92)";
      gridCtx.fillText(label, x - tw / 2, 3);
      // Left ruler badge
      gridCtx.fillStyle = "rgba(0, 0, 0, 0.65)";
      gridCtx.fillRect(2, y - 7, tw + 4, 14);
      gridCtx.fillStyle = "rgba(255, 255, 255, 0.92)";
      gridCtx.fillText(label, 4, y - 6);
    }
    gridCtx.restore();
    return gridCanvas.toDataURL("image/jpeg", quality);
  }

  let stream = null;
  let width = 1280;
  let height = 720;
  let lastSig = null;
  let baselineSig = null;
  let pushTimer = null;

  function computeSignature(source = video) {
    if (!video.videoWidth || !video.videoHeight) return null;
    diffCtx.drawImage(source, 0, 0, diffW, diffH);
    const data = diffCtx.getImageData(0, 0, diffW, diffH).data;
    const sig = new Uint8Array(diffW * diffH * 3);
    let j = 0;
    for (let i = 0; i < data.length; i += 4) {
      sig[j++] = data[i];
      sig[j++] = data[i + 1];
      sig[j++] = data[i + 2];
    }
    return sig;
  }

  function compareSignatures(a, b, threshold = 36) {
    if (!a || !b || a.length !== b.length) return 1;
    let changed = 0;
    const total = a.length / 3;
    for (let i = 0; i < a.length; i += 3) {
      const delta =
        Math.abs(a[i] - b[i]) +
        Math.abs(a[i + 1] - b[i + 1]) +
        Math.abs(a[i + 2] - b[i + 2]);
      if (delta > threshold) changed++;
    }
    return changed / Math.max(1, total);
  }

  async function start({ maxWidth = 1280, fps = 15 } = {}) {
    if (stream && video.videoWidth > 0) {
      return {
        ok: true,
        active: true,
        width,
        height,
        videoWidth: video.videoWidth,
        videoHeight: video.videoHeight,
      };
    }
    stop();
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: fps, max: fps } },
      audio: false,
    });
    const [track] = stream.getVideoTracks();
    if (track) {
      track.addEventListener("ended", () => {
        stop();
        api.sendEvent({ type: "ended" });
      });
    }
    video.srcObject = stream;
    await video.play();

    const deadline = Date.now() + 4500;
    while ((video.videoWidth === 0 || video.videoHeight === 0) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 15));
    }
    if (!video.videoWidth || !video.videoHeight) {
      stop();
      throw Error("Live capture video track produced no frames.");
    }

    const scale = Math.min(1, maxWidth / Math.max(1, video.videoWidth));
    width = Math.max(1, Math.round(video.videoWidth * scale));
    height = Math.max(1, Math.round(video.videoHeight * scale));
    frameCanvas.width = width;
    frameCanvas.height = height;

    // Warm the GPU/canvas readback path once so subsequent grabs stay ~10-20ms.
    frameCtx.drawImage(video, 0, 0, width, height);
    lastSig = computeSignature();
    baselineSig = lastSig;

    return {
      ok: true,
      active: true,
      width,
      height,
      videoWidth: video.videoWidth,
      videoHeight: video.videoHeight,
    };
  }

  function grab({ quality = 0.72, maxWidth, cropBox, annotateGrid = false } = {}) {
    if (!stream || !video.videoWidth || !video.videoHeight) {
      throw Error("Live screen stream is not active.");
    }
    const t0 = performance.now();

    let outW = width;
    let outH = height;
    if (Number.isFinite(maxWidth) && maxWidth > 0 && maxWidth < video.videoWidth) {
      const s = maxWidth / Math.max(1, video.videoWidth);
      outW = Math.max(1, Math.round(video.videoWidth * s));
      outH = Math.max(1, Math.round(video.videoHeight * s));
    }

    let image = "";
    let annotatedImage = "";
    let sig = null;
    if (cropBox && Number.isFinite(cropBox.x) && Number.isFinite(cropBox.y) && cropBox.w > 0 && cropBox.h > 0) {
      const sx = Math.max(0, Math.floor((cropBox.x * video.videoWidth) / 1000));
      const sy = Math.max(0, Math.floor((cropBox.y * video.videoHeight) / 1000));
      const sw = Math.max(1, Math.min(video.videoWidth - sx, Math.floor((cropBox.w * video.videoWidth) / 1000)));
      const sh = Math.max(1, Math.min(video.videoHeight - sy, Math.floor((cropBox.h * video.videoHeight) / 1000)));
      const cScale = Math.min(1, (maxWidth || 1280) / Math.max(1, sw));
      const cw = Math.max(1, Math.round(sw * cScale));
      const ch = Math.max(1, Math.round(sh * cScale));
      if (frameCanvas.width !== cw || frameCanvas.height !== ch) {
        frameCanvas.width = cw;
        frameCanvas.height = ch;
      }
      frameCtx.drawImage(video, sx, sy, sw, sh, 0, 0, cw, ch);
      image = frameCanvas.toDataURL("image/jpeg", quality);
      sig = lastSig;
      frameCanvas.width = width;
      frameCanvas.height = height;
    } else {
      if (frameCanvas.width !== outW || frameCanvas.height !== outH) {
        frameCanvas.width = outW;
        frameCanvas.height = outH;
      }
      // Draw the 4K video surface once, then downsample the 64x36 diff signature from frameCanvas.
      frameCtx.drawImage(video, 0, 0, outW, outH);
      image = frameCanvas.toDataURL("image/jpeg", quality);
      if (annotateGrid) {
        annotatedImage = renderAnnotatedGrid(frameCanvas, outW, outH, quality);
      }
      sig = computeSignature(frameCanvas);
    }

    const changeRatio = cropBox ? 1 : compareSignatures(lastSig, sig);
    const changed = cropBox ? true : lastSig === null || changeRatio >= 0.004;
    if (!cropBox) lastSig = sig;

    return {
      ok: true,
      image,
      ...(annotatedImage ? { annotatedImage } : {}),
      width: cropBox ? undefined : outW,
      height: cropBox ? undefined : outH,
      videoWidth: video.videoWidth,
      videoHeight: video.videoHeight,
      changed,
      changeRatio,
      grabMs: Math.round((performance.now() - t0) * 10) / 10,
      timestamp: Date.now(),
    };
  }

  function markBaseline() {
    if (!stream || !video.videoWidth) return { ok: false };
    baselineSig = computeSignature();
    return { ok: true };
  }

  function probeChange({ minChangeRatio = 0.006 } = {}) {
    if (!stream || !video.videoWidth) return { ok: false, changed: false, changeRatio: 0, grabMs: 0 };
    const t0 = performance.now();
    const sig = computeSignature();
    const changeRatio = compareSignatures(baselineSig, sig);
    return {
      ok: true,
      changed: changeRatio >= minChangeRatio,
      changeRatio,
      grabMs: Math.round((performance.now() - t0) * 10) / 10,
    };
  }

  function startPush({ intervalMs = 900, quality = 0.68, minChangeRatio = 0.006 } = {}) {
    stopPush();
    let pushedSig = null;
    pushTimer = setInterval(() => {
      if (!stream || !video.videoWidth) return;
      try {
        const sig = computeSignature();
        const ratio = compareSignatures(pushedSig, sig);
        if (pushedSig !== null && ratio < minChangeRatio) return;
        pushedSig = sig;
        const t0 = performance.now();
        if (frameCanvas.width !== width || frameCanvas.height !== height) {
          frameCanvas.width = width;
          frameCanvas.height = height;
        }
        frameCtx.drawImage(video, 0, 0, width, height);
        const image = frameCanvas.toDataURL("image/jpeg", quality);
        lastSig = sig;
        api.sendEvent({
          type: "frame",
          image,
          width,
          height,
          videoWidth: video.videoWidth,
          videoHeight: video.videoHeight,
          changeRatio: ratio,
          grabMs: Math.round((performance.now() - t0) * 10) / 10,
          timestamp: Date.now(),
        });
      } catch {
        // Ignore transient draw failures while display reconfigures.
      }
    }, Math.max(200, intervalMs));
    return { ok: true };
  }

  function stopPush() {
    if (pushTimer) {
      clearInterval(pushTimer);
      pushTimer = null;
    }
    return { ok: true };
  }

  function stop() {
    stopPush();
    if (stream) {
      for (const t of stream.getTracks()) {
        try {
          t.stop();
        } catch {
          // Track already ended.
        }
      }
      stream = null;
    }
    video.srcObject = null;
    lastSig = null;
    baselineSig = null;
    return { ok: true };
  }

  api.onCommand(async (msg) => {
    const id = msg?.id;
    const cmd = msg?.cmd;
    const args = msg?.args || {};
    try {
      let data = null;
      if (cmd === "start") data = await start(args);
      else if (cmd === "grab") data = grab(args);
      else if (cmd === "markBaseline") data = markBaseline();
      else if (cmd === "probeChange") data = probeChange(args);
      else if (cmd === "startPush") data = startPush(args);
      else if (cmd === "stopPush") data = stopPush();
      else if (cmd === "stop") data = stop();
      else throw Error(`Unknown capture command: ${cmd}`);
      api.sendResult({ id, ok: true, data });
    } catch (err) {
      api.sendResult({ id, ok: false, error: err?.message || "Capture command failed." });
    }
  });
})();
