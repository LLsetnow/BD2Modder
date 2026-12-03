# BD Modder third-party components

This local development project follows the user's existing ModStudio editing workflow. The recovered C# sources are retained separately in `../ModStudio-analysis/source/ModEditor` for reference; the Electron runtime, file operations and frontend in this directory are JavaScript source.

- Electron 45.3.3 — MIT, https://github.com/electron/electron. The packaged runtime contains Chromium, Node.js and its own LICENSES.chromium.html.
- Spine TypeScript runtime 4.1.56 and 4.2.120 — Spine Runtimes License Agreement, https://github.com/EsotericSoftware/spine-runtimes/tree/4.1 and https://github.com/EsotericSoftware/spine-runtimes/tree/4.2. The dependency licenses are included with this application. Integration and redistribution are subject to those licenses.
- pngjs 7.0.0 — MIT, https://github.com/pngjs/pngjs.
- fflate 0.8.3 — MIT, https://github.com/101arrowz/fflate.
- esbuild — MIT, https://github.com/evanw/esbuild (build tool).
- electron-builder — MIT, https://github.com/electron-userland/electron-builder (build tool).

The compressed MOD texture reader implements the documented LZ4 block and K4os Pickle V0 container formats. Format reference: https://github.com/MiloszKrajewski/K4os.Compression.LZ4/blob/master/src/K4os.Compression.LZ4/LZ4Pickler.pickle.cs.

User MOD artwork, skeletons, original game DLLs and credentials are not included in the distributable. MOD assets remain the property of their respective creators.

### BD2ModPreview playback logic (MIT)

MIT License

Copyright (c) 2025 bruhnn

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
