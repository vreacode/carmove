param([switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
$webRoot = $PSScriptRoot
$chrome = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
$node = (Get-Command node -ErrorAction Stop).Source
$playwright = Join-Path $webRoot 'node_modules\@playwright\test\cli.js'
if (-not (Test-Path -LiteralPath $chrome)) { throw '未找到 Chrome，请先确认 Chrome 安装位置。' }
if (-not (Test-Path -LiteralPath $playwright)) { throw '未找到项目现有 Playwright 依赖，请联系助手检查。' }
$evidenceRoot = [IO.Path]::GetFullPath((Join-Path $webRoot '..\..\..\课程实验证据\第四部分_测试报告'))
$operator = if ($env:COURSE_DEMO_OPERATOR) { $env:COURSE_DEMO_OPERATOR } else { 'user' }
$prefix = if ($CheckOnly) { '浏览器演示_准备检查' } elseif ($operator -eq 'user') { '浏览器自动化_用户执行' } else { '浏览器自动化_助手执行' }
$runDir = Join-Path $evidenceRoot ($prefix + '_' + (Get-Date -Format 'yyyyMMdd_HHmmss_fff') + '_' + $PID)
New-Item -ItemType Directory -Path $runDir -Force | Out-Null
[pscustomobject]@{ Operator = $operator; StartedAt = (Get-Date -Format o); Scope = 'localhost mock API only' } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $runDir 'operator.json') -Encoding UTF8
$env:COURSE_DEMO_DIR = $runDir
$env:PLAYWRIGHT_CHROMIUM_EXECUTABLE = $chrome
$env:BROWSERSLIST_IGNORE_OLD_DATA = 'true'
$arguments = @($playwright, 'test', '--config', 'playwright.course.config.ts')
if ($CheckOnly) { $arguments += '--list' } else { $arguments += '--headed' }
$files = @('playwright.course.config.ts', 'course-tests\alert-review-demo.spec.ts', 'course-tests\check-recording.mjs', 'course-tests\fixtures\candidate.svg', 'src\components\AlertsDashboard.tsx', 'src\components\AlertsEvidence.tsx', 'src\components\AlertsCenter.tsx', 'run-course-browser-demo.ps1')
$hashes = foreach ($relative in $files) {
    $fileHash = Get-FileHash -LiteralPath (Join-Path $webRoot $relative) -Algorithm SHA256
    [pscustomobject]@{ File = $relative; SHA256 = $fileHash.Hash }
}
$hashes | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $runDir 'source-hashes.json') -Encoding UTF8
Write-Host 'Playwright 浏览器自动化：查看抓拍 -> 忽略测试候选 -> 检查数量'
Write-Host '仅使用本地模拟接口；不连接小车、不更改真实告警。'
Write-Host ('结果目录：' + $runDir)
Write-Host '先检查 Chrome 和录屏依赖（空白页面，不是正式用例）…'
$ErrorActionPreference = 'Continue'
& $node (Join-Path $webRoot 'course-tests\check-recording.mjs') (Join-Path $runDir 'environment-check') 2>&1 | ForEach-Object { $_.ToString() } | Tee-Object -FilePath (Join-Path $runDir 'environment-check.log')
$recordingExit = $LASTEXITCODE
if ($recordingExit -ne 0) {
    Set-Content -LiteralPath (Join-Path $runDir 'exit_code.txt') -Value $recordingExit -Encoding ASCII
    Write-Host '录屏环境未就绪，尚未执行正式用例。请保留本目录并发给助手。'
    exit $recordingExit
}
Push-Location -LiteralPath $webRoot
try {
    $ErrorActionPreference = 'Continue'
    & $node @arguments 2>&1 | ForEach-Object { $_.ToString() } | Tee-Object -FilePath (Join-Path $runDir 'run.log')
    $demoExit = $LASTEXITCODE
} finally { Pop-Location }
Set-Content -LiteralPath (Join-Path $runDir 'exit_code.txt') -Value $demoExit -Encoding ASCII
Write-Host ('Test exit code: ' + $demoExit)
Write-Host ('Evidence saved: ' + $runDir)
if (-not $CheckOnly) {
    $artifactDir = Join-Path $runDir 'artifacts'
    $video = if (Test-Path -LiteralPath $artifactDir) { Get-ChildItem -LiteralPath $artifactDir -Filter '*.webm' -Recurse | Select-Object -First 1 }
    if ($video) { Copy-Item -LiteralPath $video.FullName -Destination (Join-Path $runDir '浏览器自动操作录像.webm') }
    Write-Host '请截取终端的最终结果；失败也保留原目录，发给助手核对。'
}
exit $demoExit
