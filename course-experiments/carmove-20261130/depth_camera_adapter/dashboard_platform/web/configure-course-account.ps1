# Run once on the Windows account that will execute the browser test.
$ErrorActionPreference = 'Stop'
$directory = Join-Path $PSScriptRoot '.local'
New-Item -ItemType Directory -Path $directory -Force | Out-Null
$credential = Get-Credential -Message 'Configure the course test account locally'
if ($null -eq $credential) { throw 'Account configuration cancelled.' }
$credential | Export-Clixml -LiteralPath (Join-Path $directory 'course-live.credential.xml')
Write-Host 'Saved locally using Windows DPAPI. Never commit .local or copy it to another user.'
