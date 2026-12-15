# Third-Party Notices and Licenses

Psice incorporates or distributes third-party software components. Their respective copyright notices and license terms are detailed below.

---

## 1. ngspice
**License:** BSD 3-Clause (Modified BSD), with subcomponents and runtime libraries under LGPL v2 / LGPL v2.1+, MPL-2.0, Public Domain, BSD 2-Clause, and Apache-2.0 with LLVM-exception.  
**Usage:** Bundled Windows binaries for offline circuit simulation (`backend/vendor/ngspice/`, packaged by `build.ps1`). Full upstream notices are distributed in `COPYING` alongside the application.

### Embedded ngspice Subcomponents and Runtime DLLs
* **ngspice 47 core (`ngspice_con.exe`):** BSD 3-Clause (Modified BSD)
* **KLU sparse solver (`src/maths/KLU`):** GNU Lesser General Public License (LGPL) v2
* **numparam (`src/frontend/numparam`):** GNU Lesser General Public License (LGPL) v2 or newer (LGPL-2.0-or-later)
* **OSDI (`src/osdi`):** Mozilla Public License 2.0 (MPL-2.0)
* **XSPICE (`spice2poly.cm`):** Public Domain *(note: unused XSPICE codemodels, including `table.cm` under GPL v2+, are excluded from the Windows distribution by `build.ps1`)*
* **libsndfile (`sndfile.dll`):** GNU Lesser General Public License (LGPL) v2.1 or newer (LGPL-2.1-or-later)
* **libsamplerate (`samplerate.dll`):** BSD 2-Clause License
* **LLVM OpenMP runtime (`libomp140.x86_64.dll`):** Apache-2.0 WITH LLVM-exception

The following copyright notice applies to ngspice:

> Copyright (c) 1985, 1993 The Regents of the University of California.
> All rights reserved.
>
> Redistribution and use in source and binary forms, with or without
> modification, are permitted provided that the following conditions are met:
> 1. Redistributions of source code must retain the above copyright notice,
>    this list of conditions and the following disclaimer.
> 2. Redistributions in binary form must reproduce the above copyright notice,
>    this list of conditions and the following disclaimer in the documentation
>    and/or other materials provided with the distribution.
> 3. Neither the name of the University nor the names of its contributors
>    may be used to endorse or promote products derived from this software
>    without specific prior written permission.
>
> THIS SOFTWARE IS PROVIDED BY THE REGENTS AND CONTRIBUTORS "AS IS" AND
> ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
> IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
> ARE DISCLAIMED. IN NO EVENT SHALL THE REGENTS OR CONTRIBUTORS BE LIABLE
> FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
> DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS
> OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
> HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT
> LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY
> OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

---

## 2. Python Backend & Desktop Runtime Dependencies

### Python (Embedded Interpreter)
* **License:** Python Software Foundation License Version 2 (PSF-2.0)
* **Copyright:** Python Software Foundation

### OpenSSL (Bundled with Python)
* **License:** Apache License 2.0
* **Copyright:** The OpenSSL Project Authors

### certifi
* **License:** Mozilla Public License 2.0 (MPL-2.0)
* **Copyright:** Kenneth Reitz and certifi contributors

### FastAPI & Pydantic
* **License:** MIT License
* **Copyright:** Sebastián Ramírez / Samuel Colvin

### Starlette, Uvicorn & Click
* **License:** BSD 3-Clause License
* **Copyright:** Encode OSS Ltd. (Starlette, Uvicorn) / Pallets (Click)

### pywebview
* **License:** BSD 3-Clause License
* **Copyright:** Roman Sirokov

### pythonnet & clr-loader
* **License:** MIT License
* **Copyright:** Python.NET Contributors / Victorien / clr-loader Contributors

### Microsoft.Web.WebView2
* **License:** Microsoft WebView2 SDK License (`Microsoft.Web.WebView2.Core.dll`, `Microsoft.Web.WebView2.WinForms.dll`, `WebView2Loader.dll` bundled via `pywebview`)
* **Copyright:** Microsoft Corporation

### bottle
* **License:** MIT License (bundled via `pywebview`)
* **Copyright:** Marcel Hellkamp

### Other Transitive Python Dependencies
* **MIT:** AnyIO, h11, PyYAML, watchfiles, httptools, annotated-types, annotated-doc, pydantic-core, typing-extensions, typing-inspection, proxy-tools
* **MIT-0:** cffi
* **BSD 3-Clause:** websockets, python-dotenv, idna, pycparser
* **Apache-2.0:** opentelemetry-api

### PyInstaller
* **License:** GNU General Public License (GPL) v2 with a special bootloader exception allowing the output binary to be distributed under any license.
* **Copyright:** PyInstaller Development Team

---

## 3. Frontend Dependencies

### React & ReactDOM
* **License:** MIT License
* **Copyright:** Meta Platforms, Inc. and affiliates.

### Vite
* **License:** MIT License
* **Copyright:** Vite Contributors

### Konva & React-Konva
* **License:** MIT License
* **Copyright:** Eric Rowell / Konva Contributors

### uPlot
* **License:** MIT License
* **Copyright:** Leeoniya

### Zustand
* **License:** MIT License
* **Copyright:** Poimandres (DAEIN STUDIOS)

---

## 4. Brand Assets & Logo

* The Psice logo drawing (the stylized `P`, connection dot, terminal, and icon tile), `assets/brand/make_brand.py`, and the application icons are distributed under the repository's **MIT License**.
* **Exception — Segoe UI Semibold:** The letters "sice" in `assets/brand/psice-logo.svg` (and derived raster images) are vector outlines derived from the **Segoe UI Semibold** typeface (property of Microsoft Corporation). These outlines are used exclusively for the logo, are not covered by the repository's MIT License, and the font itself is not distributed.
