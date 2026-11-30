param(
    [switch]$CheckOnly,
    [string]$Python = '',
    [string]$AdapterRoot = (Join-Path $PSScriptRoot '..\depth_camera_adapter')
)
$ErrorActionPreference = 'Stop'
if (-not $Python) {
    $bundledPython = 'C:\Program Files\WindowsApps\OpenAI.CodexPrimaryRuntime.v26-1123-915-0_26.1123.915.0_x64__3k8sg7r9htsxt\dependencies\python\python.exe'
    if (Test-Path -LiteralPath $bundledPython) { $Python = $bundledPython }
    else { $Python = (Get-Command python -ErrorAction Stop).Source }
}
$oldEncoding = [Console]::OutputEncoding
$oldPipelineEncoding = $OutputEncoding
$oldPythonEncoding = $env:PYTHONIOENCODING
$runDirectory = $null
$testExit = 1
try {
    [Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
    $OutputEncoding = [Console]::OutputEncoding
    $env:PYTHONIOENCODING = 'utf-8'
    $arguments = @((Join-Path $PSScriptRoot 'demo.py'), '--adapter-root', $AdapterRoot)
    if ($CheckOnly) { $arguments += '--check-only' }
    else {
        $evidenceRoot = Join-Path $PSScriptRoot '..\课程实验证据\第四部分_测试报告'
        $runDirectory = Join-Path $evidenceRoot ('模拟云端链路_用户执行_' + (Get-Date -Format 'yyyyMMdd_HHmmss_fff') + '_' + $PID)
        New-Item -ItemType Directory -Path $runDirectory -Force | Out-Null
        $runDirectory = (Resolve-Path -LiteralPath $runDirectory).Path
        $arguments += @('--result-dir', $runDirectory, '--operator', '用户')
        foreach ($relative in @('demo.py', 'run.ps1', 'test_demo.py')) {
            Get-FileHash -LiteralPath (Join-Path $PSScriptRoot $relative) -Algorithm SHA256 |
                Select-Object @{Name='File';Expression={$relative}}, Hash |
                ConvertTo-Json -Compress | Add-Content -LiteralPath (Join-Path $runDirectory 'source-hashes.jsonl') -Encoding UTF8
        }
    }
    if ($CheckOnly) { & $Python @arguments; $testExit = $LASTEXITCODE }
    else {
        $ErrorActionPreference = 'Continue'
        & $Python @arguments 2>&1 | ForEach-Object { $_.ToString() } | Tee-Object -FilePath (Join-Path $runDirectory 'run.log')
        $testExit = $LASTEXITCODE
    }
} catch {
    Write-Host ('执行中断：' + $_.Exception.Message)
    if ($runDirectory) { $_.Exception.Message | Set-Content -LiteralPath (Join-Path $runDirectory 'startup-error.txt') -Encoding UTF8 }
} finally {
    if ($runDirectory) {
        $testExit | Set-Content -LiteralPath (Join-Path $runDirectory 'exit_code.txt') -Encoding ASCII
        Write-Host ('Test exit code: ' + $testExit)
        Write-Host ('Evidence saved: ' + $runDirectory)
    }
    [Console]::OutputEncoding = $oldEncoding
    $OutputEncoding = $oldPipelineEncoding
    $env:PYTHONIOENCODING = $oldPythonEncoding
}
exit $testExit
