# Stop ClaudeBot (and Claude's chat listener) started from this folder.
$here = $PSScriptRoot
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -match 'bot\.js|wait\.js' } |
  ForEach-Object { Write-Output "stopping $($_.ProcessId) $($_.CommandLine)"; Stop-Process -Id $_.ProcessId -Confirm:$false }
