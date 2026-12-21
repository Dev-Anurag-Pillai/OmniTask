# Third-Party Notices

OmniTask incorporates and wraps open-source components licensed under permissive terms. The following notices are preserved in compliance with their respective licenses.

## Upstream Desktop Control Runtime (MIT License)

Low-level desktop capture, UI automation inspection, virtual cursor overlay, input guard, local speech client, and window-scoping primitives under `app/` derive from **Opensky** (`https://github.com/saadkamal/opensky`).

```text
MIT License

Copyright (c) 2026 Saad Kamal and Opensky contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Bundled & Runtime Dependencies

- **Electron** — MIT License (https://github.com/electron/electron)
- **koffi** — MIT License (https://github.com/Koromix/koffi)
- **tesseract-wasm** & **@tesseract.js-data/eng** — MIT / Apache-2.0 License
- **ws** — MIT License (https://github.com/websockets/ws)
- **electron-updater** — MIT License (https://github.com/electron-userland/electron-builder)
- **React** & **React DOM** — MIT License (https://github.com/facebook/react)
- **lucide-react** — ISC License (https://github.com/lucide-icons/lucide)

## Optional Local Inference Binaries (Not Bundled by Default)

When users opt to supply or compile local speech or vision server binaries:
- **whisper.cpp** — MIT License (https://github.com/ggml-org/whisper.cpp)
- **llama.cpp** — MIT License (https://github.com/ggml-org/llama.cpp)
