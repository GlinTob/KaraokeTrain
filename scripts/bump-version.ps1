# bump-version.ps1 - Incrementa el ?v=N de un modulo en todos sus importadores.
# Uso:  .\scripts\bump-version.ps1 karaoke.js
#       .\scripts\bump-version.ps1 karaoke.js -NewVersion 14
#
# P13: cubre tanto referencias versionadas (?v=N) como imports pelados
# (./estudio.js) y actualiza AGENTS.md y ARQUITECTURA.md. Avisa si encuentra
# versiones divergentes antes de reemplazarlas por la nueva version.

param(
  [Parameter(Mandatory=$true)][string]$File,
  [int]$NewVersion = 0
)

$Root = Split-Path $PSScriptRoot -Parent
$TargetBase = Split-Path $File -Leaf
$EscapedBase = [regex]::Escape($TargetBase)

if ($NewVersion -lt 0) {
  Write-Host "NewVersion debe ser un entero positivo." -ForegroundColor Red
  exit 1
}

# Archivos de codigo a escanear (el frontend y los modulos).
$allFiles = @()
$allFiles += Get-ChildItem -Path $Root -Filter "*.html" -File
$allFiles += Get-ChildItem -Path $Root -Filter "*.js" -File
$modulesDir = Join-Path $Root "modules"
if (Test-Path $modulesDir) {
  $allFiles += Get-ChildItem -Path $modulesDir -Filter "*.js" -File -Recurse
}

# Referencia local en JS/HTML: base opcionalmente seguida de ?v=N y delimitada
# por comilla/backtick/slash antes y comilla/backtick/? despues.
$refPattern = '(?<=["''`/])' + $EscapedBase + '(?:\?v=(\d+))?(?=["''`?])'
$versionedDocPattern = '(?<![\w-])' + $EscapedBase + '\?v=\d+'

# 1. Detectar version actual y posibles versiones divergentes.
$foundVersions = New-Object System.Collections.Generic.HashSet[int]
$hasBareRefs = $false

foreach ($f in $allFiles) {
  $content = Get-Content $f.FullName -Raw -Encoding UTF8 -ErrorAction SilentlyContinue
  if (-not $content) { continue }
  foreach ($m in [regex]::Matches($content, $refPattern)) {
    if ($m.Groups[1].Success) {
      [void]$foundVersions.Add([int]$m.Groups[1].Value)
    } else {
      $hasBareRefs = $true
    }
  }
}

$versions = @($foundVersions | Sort-Object)
if ($versions.Count -gt 1) {
  Write-Warning ("Versiones divergentes detectadas para {0}: {1}. Se tomara v{2} como base." -f $TargetBase, ($versions -join ", "), $versions[-1])
}

if ($versions.Count -eq 0 -and -not $hasBareRefs) {
  Write-Host "No se encontro referencia local a $TargetBase en el proyecto." -ForegroundColor Red
  exit 1
}

$currentVersion = if ($versions.Count -gt 0) { [int]$versions[-1] } else { 0 }
if ($NewVersion -gt 0) {
  $target = $NewVersion
} else {
  $target = $currentVersion + 1
}

Write-Host ""
Write-Host "  $TargetBase : v$currentVersion -> v$target" -ForegroundColor Cyan
if ($foundVersions.Count -eq 0) {
  Write-Host "  (referencias peladas detectadas: se versionaran a ?v=$target)" -ForegroundColor DarkYellow
}
Write-Host ""

$newStr = "$TargetBase`?v=$target"
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$changed = 0

foreach ($f in $allFiles) {
  $content = Get-Content $f.FullName -Raw -Encoding UTF8 -ErrorAction SilentlyContinue
  if (-not $content) { continue }
  if ([regex]::IsMatch($content, $refPattern)) {
    $updated = [regex]::Replace($content, $refPattern, $newStr)
    [System.IO.File]::WriteAllText($f.FullName, $updated, $utf8NoBom)
    $short = $f.FullName.Replace($Root + "\", "")
    Write-Host "  OK $short" -ForegroundColor Green
    $changed++
  }
}

# Documentacion: actualizar el mapa de versiones (solo referencias con ?v=).
foreach ($docName in @("AGENTS.md", "ARQUITECTURA.md")) {
  $docPath = Join-Path $Root $docName
  if (-not (Test-Path $docPath)) { continue }
  $content = Get-Content $docPath -Raw -Encoding UTF8 -ErrorAction SilentlyContinue
  if ($content -and [regex]::IsMatch($content, $versionedDocPattern)) {
    $updated = [regex]::Replace($content, $versionedDocPattern, $newStr)
    [System.IO.File]::WriteAllText($docPath, $updated, $utf8NoBom)
    Write-Host "  OK $docName" -ForegroundColor Green
    $changed++
  }
}

Write-Host ""
Write-Host "  $changed archivo(s) actualizado(s). Vigente: $TargetBase`?v=$target" -ForegroundColor Yellow
Write-Host "  Ejecuta: node scripts/check-versions.cjs" -ForegroundColor DarkGray
