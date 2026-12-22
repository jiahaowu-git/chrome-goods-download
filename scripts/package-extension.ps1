# Build the store-upload / local-packaging zip for the extension.
# Output path is FIXED by project convention: dist/chrome-goods-download-1.1.0.zip
# Run from anywhere: powershell -ExecutionPolicy Bypass -File scripts/package-extension.ps1
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$outDir = Join-Path $root 'dist'
$outFile = Join-Path $outDir 'chrome-goods-download-1.1.0.zip'

$runtimeFiles = @(
  'manifest.json',
  'background.js',
  'content.js',
  'sidepanel.html',
  'sidepanel.js',
  'icons',
  'vendor/jszip.min.js',
  'vendor/file-saver.min.js',
  'vendor/iconify.min.js',
  'vendor/iconify-offline.js'
)
$requiredEntries = @(
  'manifest.json',
  'background.js',
  'content.js',
  'sidepanel.html',
  'sidepanel.js',
  'icons/icon16.png',
  'icons/icon32.png',
  'icons/icon48.png',
  'icons/icon128.png',
  'icons/logo.png',
  'vendor/jszip.min.js',
  'vendor/file-saver.min.js',
  'vendor/iconify.min.js',
  'vendor/iconify-offline.js'
)

New-Item -ItemType Directory -Force -Path $outDir | Out-Null
if (Test-Path $outFile) { Remove-Item -Force $outFile }

$tar = Join-Path $env:SystemRoot 'System32\tar.exe'
if (-not (Test-Path $tar)) {
  throw 'bsdtar (C:\Windows\System32\tar.exe) is required to build a zip with forward-slash paths.'
}

Push-Location $root
try {
  & $tar -a -c -f $outFile @runtimeFiles
  if ($LASTEXITCODE -ne 0) { throw "tar exited with code $LASTEXITCODE" }
} finally {
  Pop-Location
}

if (-not (Test-Path $outFile)) { throw "Package was not created: $outFile" }

Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::OpenRead($outFile)
try {
  $names = @($zip.Entries | ForEach-Object { $_.FullName })
  foreach ($name in $names) {
    if ($name -match '\\') { throw "Invalid backslash in zip entry: $name" }
  }
  foreach ($req in $requiredEntries) {
    if ($names -notcontains $req) { throw "Missing required entry in zip: $req" }
  }
  $manifestEntry = $zip.Entries | Where-Object { $_.FullName -eq 'manifest.json' }
  $reader = New-Object System.IO.StreamReader($manifestEntry.Open())
  try {
    $manifest = $reader.ReadToEnd() | ConvertFrom-Json
  } finally {
    $reader.Dispose()
  }
  $size = (Get-Item $outFile).Length
  Write-Output ("Packaged: " + $outFile)
  Write-Output ("Size: " + $size + " bytes, entries: " + $names.Count + ", manifest version: " + $manifest.version)
} finally {
  $zip.Dispose()
}
