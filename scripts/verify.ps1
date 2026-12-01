param(
  [switch]$WithSelfTest
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot

function Invoke-VerifyStep {
  param(
    [string]$Label,
    [scriptblock]$Action
  )

  Write-Host ""
  Write-Host "==> $Label" -ForegroundColor Cyan
  $prevPref = $script:ErrorActionPreference
  $hasNativePref = Test-Path variable:PSNativeCommandUseErrorActionPreference
  $prevNativePref = if ($hasNativePref) { $PSNativeCommandUseErrorActionPreference } else { $false }
  $global:LASTEXITCODE = $null
  $script:ErrorActionPreference = "Continue"
  if ($hasNativePref) { $script:PSNativeCommandUseErrorActionPreference = $false }
  try {
    & $Action
    $exitCode = $LASTEXITCODE
  } catch {
    throw "Verification failed at: $Label ($($_.Exception.Message))"
  } finally {
    $script:ErrorActionPreference = $prevPref
    if ($hasNativePref) { $script:PSNativeCommandUseErrorActionPreference = $prevNativePref }
  }
  if ($null -eq $exitCode) {
    throw "Verification failed at: $Label (command did not return an exit code)"
  }
  if ($exitCode -ne 0) {
    throw "Verification failed at: $Label (exit code $exitCode)"
  }
}

Push-Location $RepoRoot
try {
  $totalSteps = if ($WithSelfTest) { 6 } else { 5 }

  Invoke-VerifyStep "[1/$totalSteps] Frontend TypeScript check & Vite build" {
    npm run build
  }

  Invoke-VerifyStep "[2/$totalSteps] Frontend Vitest unit & UI tests" {
    npm test
  }

  Invoke-VerifyStep "[3/$totalSteps] Rust clippy correctness & suspicious checks" {
    cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D clippy::correctness -D clippy::suspicious
  }

  Invoke-VerifyStep "[4/$totalSteps] Rust unit tests (default features)" {
    cargo test --manifest-path src-tauri/Cargo.toml
  }

  Invoke-VerifyStep "[5/$totalSteps] Rust unit tests (--no-default-features / Android profile)" {
    cargo test --manifest-path src-tauri/Cargo.toml --no-default-features
  }

  if ($WithSelfTest) {
    $exePath = Join-Path $RepoRoot "windows\BookReader.exe"
    if (-not (Test-Path $exePath)) {
      throw "Missing $exePath for -WithSelfTest"
    }
    Invoke-VerifyStep "[6/$totalSteps] Windows binary --self-test" {
      & $exePath --self-test 2>&1 | Out-String | Write-Host
    }
  }

  Write-Host ""
  Write-Host "ALL CHECKS PASSED" -ForegroundColor Green
} finally {
  Pop-Location
}
