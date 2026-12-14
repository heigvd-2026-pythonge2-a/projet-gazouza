<#
.SYNOPSIS
    Build the standalone Windows desktop distribution of Psice.

.DESCRIPTION
    Builds the React/TypeScript frontend with pnpm, syncs the Python backend with uv,
    packages the application with PyInstaller (including frontend/dist, bundled ngspice,
    the component library, and license notices), verifies the executable offline, and
    creates dist/Psice.zip.
#>
[CmdletBinding()]
param(
    [switch]$SkipFrontendBuild,
    [switch]$SkipZip,
    [switch]$Verify,
    # Version shown in the app: a release tag ("v0.4.0") or a version ("0.4.0"). Left out, the
    # build carries the version of frontend/package.json with "-dev" (not a release).
    [string]$Version = $env:PSICE_VERSION
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$RepoRoot = $PSScriptRoot
$FrontendDir = Join-Path $RepoRoot "frontend"
$FrontendDist = Join-Path $FrontendDir "dist"
$BackendDir = Join-Path $RepoRoot "backend"
$EntryScript = Join-Path $BackendDir "app\engines\launcher.py"
$NgspiceDir = Join-Path $BackendDir "vendor\ngspice"
$LibraryDir = Join-Path $BackendDir "app\netlist\library"
$LicenseFile = Join-Path $RepoRoot "LICENSE"
$ThirdPartyLicensesFile = Join-Path $RepoRoot "THIRD_PARTY_LICENSES.md"
$NgspiceCopyingFile = Join-Path $NgspiceDir "COPYING"
$IconFile = Join-Path $RepoRoot "assets\brand\psice.ico"
# Lets .NET load the pythonnet/WebView2 assemblies of a zip downloaded with a browser.
$DotNetConfigFile = Join-Path $RepoRoot "assets\windows\Psice.exe.config"

$BuildRoot = Join-Path $RepoRoot "build"
$WorkRoot = Join-Path $BuildRoot "work"
$DistRoot = Join-Path $RepoRoot "dist"
$AppDistDir = Join-Path $DistRoot "Psice"
$ExePath = Join-Path $AppDistDir "Psice.exe"
$ZipPath = Join-Path $DistRoot "Psice.zip"

function Invoke-Checked {
    param(
        [Parameter(Mandatory = $true)][string]$StepName,
        [Parameter(Mandatory = $true)][scriptblock]$Action
    )

    Write-Host "==> $StepName" -ForegroundColor Cyan
    $global:LASTEXITCODE = 0
    & $Action
    if ($LASTEXITCODE -ne 0) {
        throw "$StepName failed with exit code $LASTEXITCODE."
    }
}

function Assert-ToolAvailable {
    param([Parameter(Mandatory = $true)][string]$Name)

    if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
        throw "Required tool '$Name' was not found in PATH."
    }
}

function Invoke-PsiceSelfCheck {
    param([Parameter(Mandatory = $true)][string]$ExecutablePath)

    if (-not (Test-Path -LiteralPath $ExecutablePath -PathType Leaf)) {
        throw "Built executable not found: $ExecutablePath"
    }

    $tempId = [guid]::NewGuid().ToString("N")
    $stdoutFile = Join-Path ([System.IO.Path]::GetTempPath()) "psice-selfcheck-out-$tempId.txt"
    $stderrFile = Join-Path ([System.IO.Path]::GetTempPath()) "psice-selfcheck-err-$tempId.txt"
    $exeDir = Split-Path -Parent $ExecutablePath

    try {
        $proc = Start-Process `
            -FilePath $ExecutablePath `
            -ArgumentList "--self-check" `
            -WorkingDirectory $exeDir `
            -Wait `
            -PassThru `
            -WindowStyle Hidden `
            -RedirectStandardOutput $stdoutFile `
            -RedirectStandardError $stderrFile

        $stdoutText = if (Test-Path -LiteralPath $stdoutFile) {
            (Get-Content -LiteralPath $stdoutFile -Raw -Encoding UTF8)
        } else { "" }
        $stderrText = if (Test-Path -LiteralPath $stderrFile) {
            (Get-Content -LiteralPath $stderrFile -Raw -Encoding UTF8)
        } else { "" }

        if (-not [string]::IsNullOrWhiteSpace($stdoutText)) {
            Write-Host $stdoutText.TrimEnd()
        }
        if (-not [string]::IsNullOrWhiteSpace($stderrText)) {
            Write-Host $stderrText.TrimEnd() -ForegroundColor Yellow
        }

        if ($proc.ExitCode -ne 0) {
            throw "Psice.exe --self-check failed with exit code $($proc.ExitCode)."
        }
        if ($stdoutText -notmatch "Self-check OK:") {
            throw "Psice.exe --self-check did not emit expected confirmation output."
        }
    }
    finally {
        Remove-Item -LiteralPath $stdoutFile, $stderrFile -Force -ErrorAction SilentlyContinue
    }
}

Assert-ToolAvailable -Name "uv"
if (-not $SkipFrontendBuild) {
    Assert-ToolAvailable -Name "pnpm"
}

foreach ($requiredPath in @($EntryScript, $LibraryDir, $LicenseFile, $ThirdPartyLicensesFile, $NgspiceCopyingFile, $DotNetConfigFile)) {
    if (-not (Test-Path -LiteralPath $requiredPath)) {
        throw "Required source asset not found: $requiredPath"
    }
}

$ngspiceBin = Join-Path $NgspiceDir "bin\ngspice_con.exe"
if (-not (Test-Path -LiteralPath $ngspiceBin -PathType Leaf)) {
    throw "Bundled ngspice executable not found: $ngspiceBin"
}

if (-not $SkipFrontendBuild) {
    if ($Version) {
        # Read by vite.config.ts; a value that is not a version is ignored there (a -dev build).
        $env:PSICE_VERSION = $Version.Trim()
        Write-Host "==> Version: $($env:PSICE_VERSION)" -ForegroundColor Cyan
    }
    else {
        Remove-Item Env:\PSICE_VERSION -ErrorAction SilentlyContinue
        Write-Host "==> Version: from package.json, marked -dev (no tag given)" -ForegroundColor Cyan
    }
    Push-Location $FrontendDir
    try {
        Invoke-Checked -StepName "Installing frontend dependencies (pnpm install --frozen-lockfile)" -Action {
            pnpm install --frozen-lockfile
        }
        Invoke-Checked -StepName "Building frontend (pnpm build)" -Action {
            pnpm build
        }
    }
    finally {
        Pop-Location
    }
}

$frontendIndex = Join-Path $FrontendDist "index.html"
if (-not (Test-Path -LiteralPath $frontendIndex -PathType Leaf)) {
    throw "Built frontend entry point not found: $frontendIndex"
}

Push-Location $BackendDir
try {
    Invoke-Checked -StepName "Syncing backend environment (uv sync --locked --all-extras --dev)" -Action {
        uv sync --locked --all-extras --dev
    }

    if (Test-Path -LiteralPath $AppDistDir) {
        Remove-Item -LiteralPath $AppDistDir -Recurse -Force
    }
    if (Test-Path -LiteralPath $ZipPath) {
        Remove-Item -LiteralPath $ZipPath -Force
    }
    New-Item -ItemType Directory -Path $BuildRoot, $WorkRoot, $DistRoot -Force | Out-Null

    # Stage ngspice without the unused XSPICE codemodels (only spice2poly.cm is loaded by spinit).
    $StagedNgspiceDir = Join-Path $WorkRoot "vendor_ngspice"
    if (Test-Path -LiteralPath $StagedNgspiceDir) {
        Remove-Item -LiteralPath $StagedNgspiceDir -Recurse -Force
    }
    Copy-Item -LiteralPath $NgspiceDir -Destination $StagedNgspiceDir -Recurse -Force
    foreach ($unusedCodemodel in @("analog.cm", "digital.cm", "table.cm", "tlines.cm", "xtradev.cm", "xtraevt.cm")) {
        $unusedCodemodelPath = Join-Path $StagedNgspiceDir "lib\ngspice\$unusedCodemodel"
        if (Test-Path -LiteralPath $unusedCodemodelPath -PathType Leaf) {
            Remove-Item -LiteralPath $unusedCodemodelPath -Force
        }
    }

    # Resolve the version string and generate Windows PE version info.
    $packageJsonPath = Join-Path $FrontendDir "package.json"
    $packageJson = Get-Content -LiteralPath $packageJsonPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $packageVersion = (([string]$packageJson.version).Trim() -replace '^v', '') -replace '-dev$', ''
    $trimmedVersion = if ($Version) { $Version.Trim() } else { "" }
    if ($trimmedVersion -match '^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$') {
        $resolvedVersion = $Matches[1]
    }
    else {
        $resolvedVersion = "$packageVersion-dev"
    }
    if ($resolvedVersion -match '^(\d+)\.(\d+)\.(\d+)') {
        $verMajor = [int]$Matches[1]
        $verMinor = [int]$Matches[2]
        $verPatch = [int]$Matches[3]
    }
    else {
        $verMajor = 0
        $verMinor = 0
        $verPatch = 0
    }
    $verTuple = "$verMajor, $verMinor, $verPatch, 0"
    $safeVersion = $resolvedVersion -replace "'", "\'"
    $fileDescription = "Psice $([char]0x2014) Simulateur de circuits"
    $legalCopyright = "Copyright (c) 2026 No$([char]0x00E9) Guenin, No$([char]0x00E9)mi Vo$([char]0x00E9)lin, Damien Bignens, Antoine Bezen$([char]0x00E7)on (HEIG-VD)"

    $VersionInfoFile = Join-Path $WorkRoot "version_info.txt"
    $versionInfoContent = @"
# -*- coding: utf-8 -*-
VSVersionInfo(
  ffi=FixedFileInfo(
    filevers=($verTuple),
    prodvers=($verTuple),
    mask=0x3f,
    flags=0x0,
    OS=0x40004,
    fileType=0x1,
    subtype=0x0,
    date=(0, 0)
  ),
  kids=[
    StringFileInfo([
      StringTable(
        '040904B0',
        [
          StringStruct('CompanyName', 'HEIG-VD'),
          StringStruct('FileDescription', '$fileDescription'),
          StringStruct('FileVersion', '$safeVersion'),
          StringStruct('InternalName', 'Psice'),
          StringStruct('LegalCopyright', '$legalCopyright'),
          StringStruct('OriginalFilename', 'Psice.exe'),
          StringStruct('ProductName', 'Psice'),
          StringStruct('ProductVersion', '$safeVersion')
        ]
      )
    ]),
    VarFileInfo([VarStruct('Translation', [1033, 1200])])
  ]
)
"@
    $utf8NoBom = New-Object System.Text.UTF8Encoding $false
    [System.IO.File]::WriteAllText($VersionInfoFile, $versionInfoContent, $utf8NoBom)

    # Generate Windows application manifest with Per-Monitor V2 DPI awareness.
    $ManifestFile = Join-Path $WorkRoot "Psice.manifest"
    $manifestContent = @'
<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3">
    <security>
      <requestedPrivileges>
        <requestedExecutionLevel level="asInvoker" uiAccess="false"/>
      </requestedPrivileges>
    </security>
  </trustInfo>
  <compatibility xmlns="urn:schemas-microsoft-com:compatibility.v1">
    <application>
      <supportedOS Id="{e2011457-1546-43c5-a5fe-008deee3d3f0}"/>
      <supportedOS Id="{35138b9a-5d96-4fbd-8e2d-a2440225f93a}"/>
      <supportedOS Id="{4a2f28e3-53b9-4441-ba9c-d69d4a4a6e38}"/>
      <supportedOS Id="{1f676c76-80e1-4239-95bb-83d0f6d0da78}"/>
      <supportedOS Id="{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}"/>
    </application>
  </compatibility>
  <application xmlns="urn:schemas-microsoft-com:asm.v3">
    <windowsSettings>
      <longPathAware xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">true</longPathAware>
      <dpiAwareness xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">PerMonitorV2</dpiAwareness>
      <dpiAware xmlns="http://schemas.microsoft.com/SMI/2005/WindowsSettings">true/pm</dpiAware>
    </windowsSettings>
  </application>
  <dependency>
    <dependentAssembly>
      <assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*"/>
    </dependentAssembly>
  </dependency>
</assembly>
'@
    [System.IO.File]::WriteAllText($ManifestFile, $manifestContent, $utf8NoBom)

    $pyinstallerArgs = @(
        "run", "pyinstaller",
        "--noconfirm",
        "--clean",
        "--onedir",
        "--windowed",
        "--name", "Psice",
        "--distpath", $DistRoot,
        "--workpath", $WorkRoot,
        "--specpath", $BuildRoot,
        "--paths", $BackendDir,
        "--version-file", $VersionInfoFile,
        "--manifest", $ManifestFile,
        "--add-data", "$FrontendDist;frontend/dist",
        "--add-data", "$StagedNgspiceDir;vendor/ngspice",
        "--add-data", "$LibraryDir;app/netlist/library",
        "--add-data", "$LicenseFile;.",
        "--add-data", "$ThirdPartyLicensesFile;.",
        "--collect-submodules", "app",
        "--collect-submodules", "uvicorn",
        "--collect-submodules", "starlette",
        "--collect-submodules", "fastapi",
        "--collect-submodules", "pydantic",
        "--collect-submodules", "webview",
        "--collect-data", "webview",
        "--collect-binaries", "webview",
        "--collect-submodules", "clr_loader",
        "--collect-binaries", "clr_loader",
        "--collect-submodules", "pythonnet",
        "--collect-binaries", "pythonnet",
        "--hidden-import", "clr"
    )

    foreach ($excludedModule in @(
        "OpenSSL",
        "watchfiles",
        "yaml",
        "websockets",
        "setuptools",
        "pkg_resources",
        "bottle",
        "pytest",
        "unittest",
        "tkinter"
    )) {
        $pyinstallerArgs += @("--exclude-module", $excludedModule)
    }

    # Bundle the multi-size Windows application icon.
    if (Test-Path -LiteralPath $IconFile -PathType Leaf) {
        $pyinstallerArgs += @(
            "--icon", $IconFile,
            "--add-data", "$IconFile;assets/brand"
        )
    }
    else {
        Write-Host "==> Warning: application icon missing ($IconFile); building without custom icon." -ForegroundColor Yellow
    }

    $pyinstallerArgs += $EntryScript

    Invoke-Checked -StepName "Packaging desktop application with PyInstaller" -Action {
        & uv @pyinstallerArgs
    }
}
finally {
    Pop-Location
}

Write-Host "==> Deduplicating bundled DLLs and pruning unused webview artifacts" -ForegroundColor Cyan
$internalDir = Join-Path $AppDistDir "_internal"
if (Test-Path -LiteralPath $internalDir -PathType Container) {
    $ngspiceInternalBin = Join-Path $internalDir "vendor\ngspice\bin"
    foreach ($dll in @("sndfile.dll", "samplerate.dll", "libomp140.x86_64.dll")) {
        $canonicalDll = Join-Path $ngspiceInternalBin $dll
        if (Test-Path -LiteralPath $canonicalDll -PathType Leaf) {
            Get-ChildItem -LiteralPath $internalDir -Recurse -File -Filter $dll |
                Where-Object { $_.FullName -ne $canonicalDll } |
                Remove-Item -Force
        }
    }

    Get-ChildItem -LiteralPath $internalDir -Recurse -File |
        Where-Object {
            $_.Name -eq "pywebview-android.jar" -or
            ($_.Name -eq "WebView2Loader.dll" -and $_.FullName -match '\\win-(x86|arm64)\\')
        } |
        Remove-Item -Force
}

Write-Host "==> Copying license notices into $AppDistDir" -ForegroundColor Cyan
Copy-Item -LiteralPath $LicenseFile -Destination (Join-Path $AppDistDir "LICENSE") -Force
Copy-Item -LiteralPath $ThirdPartyLicensesFile -Destination (Join-Path $AppDistDir "THIRD_PARTY_LICENSES.md") -Force
Copy-Item -LiteralPath $NgspiceCopyingFile -Destination (Join-Path $AppDistDir "COPYING") -Force

# The name must match the executable: .NET reads <exe name>.config next to it.
Write-Host "==> Copying the .NET configuration (Psice.exe.config)" -ForegroundColor Cyan
Copy-Item -LiteralPath $DotNetConfigFile -Destination "$ExePath.config" -Force

Write-Host "==> Verifying built executable ($ExePath)" -ForegroundColor Cyan
Invoke-PsiceSelfCheck -ExecutablePath $ExePath

if (-not $SkipZip) {
    Write-Host "==> Creating distribution archive ($ZipPath)" -ForegroundColor Cyan
    Compress-Archive -Path $AppDistDir -DestinationPath $ZipPath -CompressionLevel Optimal -Force

    if ($Verify) {
        $verifyDir = Join-Path ([System.IO.Path]::GetTempPath()) ("psice-zip-verify-" + [guid]::NewGuid().ToString("N"))
        try {
            Write-Host "==> Verifying extracted archive offline in $verifyDir" -ForegroundColor Cyan
            New-Item -ItemType Directory -Path $verifyDir -Force | Out-Null
            Expand-Archive -LiteralPath $ZipPath -DestinationPath $verifyDir -Force
            # Expand-Archive does not mark files the way a browser download extracted with
            # File Explorer does (Mark of the Web), so mark them as coming from the Internet:
            # .NET refuses to load such assemblies without Psice.exe.config.
            Get-ChildItem -LiteralPath $verifyDir -Recurse -File | ForEach-Object {
                Set-Content -LiteralPath $_.FullName -Stream Zone.Identifier -Value "[ZoneTransfer]`r`nZoneId=3"
            }
            $extractedExe = Join-Path $verifyDir "Psice\Psice.exe"
            Invoke-PsiceSelfCheck -ExecutablePath $extractedExe
        }
        finally {
            Remove-Item -LiteralPath $verifyDir -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

$distFiles = Get-ChildItem -LiteralPath $AppDistDir -Recurse -File
$distBytes = ($distFiles | Measure-Object -Property Length -Sum).Sum
$exeBytes = (Get-Item -LiteralPath $ExePath).Length
Write-Host ""
Write-Host "Build completed successfully:" -ForegroundColor Green
Write-Host ("  Executable : {0} ({1:N2} MiB)" -f $ExePath, ($exeBytes / 1MB))
Write-Host ("  App folder : {0} ({1:N2} MiB, {2} files)" -f $AppDistDir, ($distBytes / 1MB), $distFiles.Count)
if (-not $SkipZip -and (Test-Path -LiteralPath $ZipPath)) {
    $zipBytes = (Get-Item -LiteralPath $ZipPath).Length
    Write-Host ("  Archive    : {0} ({1:N2} MiB)" -f $ZipPath, ($zipBytes / 1MB))
}
