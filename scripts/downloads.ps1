# How many times each DelphEye release was downloaded from GitHub: installs and updates (the updater
# downloads the installer too) and phone apps. No account needed: GitHub's public counters.
#   powershell -ExecutionPolicy Bypass -File scripts\downloads.ps1
$r = Invoke-RestMethod -Uri "https://api.github.com/repos/derr-hub/delpheye/releases?per_page=100" -Headers @{ "User-Agent" = "DelphEye-stats" }
$rows = $r | ForEach-Object {
  [pscustomobject]@{
    Release   = $_.tag_name
    Published = ([datetime]$_.published_at).ToString("yyyy-MM-dd")
    Installer = [int](($_.assets | Where-Object { $_.name -like "*setup.exe" } | Measure-Object download_count -Sum).Sum)
    Phone     = [int](($_.assets | Where-Object { $_.name -like "*.apk" } | Measure-Object download_count -Sum).Sum)
    Agent     = [int](($_.assets | Where-Object { $_.name -like "delpheye-agent*" } | Measure-Object download_count -Sum).Sum)
  }
}
$rows | Format-Table -AutoSize
"Total: installer {0}, phone app {1}, agent {2}" -f ($rows | Measure-Object Installer -Sum).Sum, ($rows | Measure-Object Phone -Sum).Sum, ($rows | Measure-Object Agent -Sum).Sum
