<#
.SYNOPSIS
  Builds the DelphEye agent for Linux servers (x64 and ARM64, static, no dependencies) into src-tauri\bin,
  where the Windows installer bundles it and the PC hands it out on the home network.
  Needs once: rustup target add x86_64-unknown-linux-musl aarch64-unknown-linux-musl
#>
# Not "Stop": cargo writes its progress to stderr, which Windows PowerShell would take for an error.
$root = Split-Path -Parent $PSScriptRoot
$env:CARGO_TARGET_DIR = "$env:USERPROFILE\.cargo-target\delpheye-agent"
foreach ($t in @(@("x86_64-unknown-linux-musl", "x64"), @("aarch64-unknown-linux-musl", "arm64"))) {
  Set-Item ("env:CARGO_TARGET_" + ($t[0].ToUpper() -replace "-", "_") + "_LINKER") "rust-lld"
  & cargo build --release --manifest-path "$root\agent\Cargo.toml" --target $t[0]
  if ($LASTEXITCODE -ne 0) { throw "Agent build failed: $($t[0])" }
  Copy-Item "$env:CARGO_TARGET_DIR\$($t[0])\release\delpheye-agent" "$root\src-tauri\bin\delpheye-agent-linux-$($t[1])" -Force
}
Write-Host "Agent built into src-tauri\bin."
