param(
    [string]$BaseUrl = 'http://10.16.16.2:8081',
    [switch]$CheckOnly,
    [switch]$RecordBrowser
)
$ErrorActionPreference = 'Stop'
$webRoot = $PSScriptRoot
$evidenceRoot = [IO.Path]::GetFullPath((Join-Path $webRoot '..\..\..\课程实验证据\第四部分_测试报告'))
$prefix = if ($CheckOnly) { '真实浏览器_脚本准备检查' } else { '真实浏览器_用户执行' }
$runDir = Join-Path $evidenceRoot ($prefix + '_' + (Get-Date -Format 'yyyyMMdd_HHmmss_fff') + '_' + $PID)
New-Item -ItemType Directory -Path $runDir -Force | Out-Null
$node = (Get-Command node -ErrorAction Stop).Source
$chrome = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
$cli = Join-Path $webRoot 'node_modules\@playwright\test\cli.js'
if (-not (Test-Path -LiteralPath $chrome)) { throw '未找到 Chrome，请先联系助手核对安装位置。' }
if (-not (Test-Path -LiteralPath $cli)) { throw '未找到项目内 Playwright 依赖，请联系助手核对。' }
$environmentNames = @('COURSE_LIVE_DIR', 'COURSE_LIVE_URL', 'COURSE_LIVE_USER', 'COURSE_LIVE_PASSWORD', 'COURSE_LIVE_VIDEO', 'PLAYWRIGHT_CHROMIUM_EXECUTABLE')
$oldEnvironment = @{}
foreach ($name in $environmentNames) { $oldEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
$oldConsoleEncoding = [Console]::OutputEncoding
$oldPipelineEncoding = $OutputEncoding
$testExit = 1
$credential = $null
$passwordPointer = [IntPtr]::Zero
try {
    # Node emits UTF-8. Windows PowerShell 5 otherwise decodes it using the console's legacy code page.
    [Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
    $OutputEncoding = [Console]::OutputEncoding
    $uri = $null
    if (-not [Uri]::TryCreate($BaseUrl, [UriKind]::Absolute, [ref]$uri) -or
        $uri.Scheme -notin @('http', 'https') -or $uri.UserInfo -or $uri.Query -or $uri.Fragment -or $uri.AbsolutePath -ne '/') {
        throw '地址只填写 http(s)://主机:端口，不要附加页面路径、#、账号或密码。'
    }
    $env:COURSE_LIVE_DIR = $runDir
    $env:COURSE_LIVE_URL = $uri.GetLeftPart([UriPartial]::Authority)
    $env:COURSE_LIVE_VIDEO = if ($RecordBrowser) { '1' } else { '0' }
    $env:PLAYWRIGHT_CHROMIUM_EXECUTABLE = $chrome
    $sources = @('playwright.course-live.config.ts', 'course-tests\car-live-login.spec.ts', 'run-course-live.ps1',
        'src\App.tsx', 'src\components\LiveWorkspace.tsx', 'src\components\AlertsDashboard.tsx',
        'src\components\AlertsCenter.tsx', 'src\components\AlertsEvidence.tsx', 'src\components\PointCloudInset.tsx')
    $hashes = foreach ($relative in $sources) {
        [pscustomobject]@{ File = $relative; SHA256 = (Get-FileHash -LiteralPath (Join-Path $webRoot $relative) -Algorithm SHA256).Hash }
    }
    $hashes | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $runDir 'source-hashes.json') -Encoding UTF8
    Write-Host '正式小车网页测试：真实账号表单登录、视频、点云、看板、抓拍、收件箱、退出。'
    Write-Host ('访问地址：' + $env:COURSE_LIVE_URL)
    Write-Host ('结果目录：' + $runDir)
    if ($CheckOnly) {
        Write-Host '当前仅检查脚本和列出用例：不打开浏览器、不连接小车、不需要密码。'
        $arguments = @($cli, 'test', '--config', 'playwright.course-live.config.ts', '--list')
    } else {
        Write-Host '请先确认：车保持静止、未巡航，视频和点云服务已启动；近7天有真实抓拍。'
        Write-Host '只访问已有记录。打开收件箱会按页面正常行为标记消息已读。'
        $credentialPath = Join-Path $webRoot '.local\course-live.credential.xml'
        if (-not (Test-Path -LiteralPath $credentialPath)) { throw '未找到本机测试账号配置，请联系助手恢复；不会弹出账号输入提示。' }
        $credential = Import-Clixml -LiteralPath $credentialPath
        if ($credential -isnot [Management.Automation.PSCredential]) { throw '本机账号配置格式无效。' }
        $env:COURSE_LIVE_USER = $credential.UserName
        Write-Host '账号密码由脚本自动填写网页表单：先测错误密码拒绝，再测正确登录。'
        if ($RecordBrowser) {
            Write-Host '检查独立浏览器录像依赖（仅空白页，不连接小车）…'
            $ErrorActionPreference = 'Continue'
            & $node (Join-Path $webRoot 'course-tests\check-recording.mjs') (Join-Path $runDir 'environment-check') 2>&1 |
                ForEach-Object { $_.ToString() } | Tee-Object -FilePath (Join-Path $runDir 'environment-check.log')
            if ($LASTEXITCODE -ne 0) { throw '录屏依赖尚未就绪，正式用例未运行。' }
            $ErrorActionPreference = 'Stop'
        }
        [pscustomobject]@{
            Operator = '用户'; StartedAt = (Get-Date -Format o); BaseUrl = $env:COURSE_LIVE_URL;
            AutomaticBrowserVideo = [bool]$RecordBrowser; UsesMocks = $false; LoginMethod = '真实页面表单';
            AllowedPost = @('/api/auth/login', '/api/stream/webrtc-offer', '/api/alerts/messages/read');
            VersionReference = '本地镜像源码哈希；远端页面版本由本次实际执行核验'
        } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $runDir 'run-metadata.json') -Encoding UTF8
        $passwordPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($credential.Password)
        $env:COURSE_LIVE_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordPointer)
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordPointer)
        $passwordPointer = [IntPtr]::Zero
        $arguments = @($cli, 'test', '--config', 'playwright.course-live.config.ts', '--headed')
    }
    Push-Location -LiteralPath $webRoot
    try {
        $ErrorActionPreference = 'Continue'
        & $node @arguments 2>&1 | ForEach-Object { $_.ToString() } | Tee-Object -FilePath (Join-Path $runDir 'run.log')
        $testExit = $LASTEXITCODE
    } finally { Pop-Location }
    if (-not $CheckOnly -and $RecordBrowser) {
        $artifacts = Join-Path $runDir 'artifacts'
        if (Test-Path -LiteralPath $artifacts) {
            $video = Get-ChildItem -LiteralPath $artifacts -Recurse -Filter 'video.webm' | Select-Object -First 1
            if ($video) { Copy-Item -LiteralPath $video.FullName -Destination (Join-Path $runDir '真实浏览器操作录像.webm') }
        }
    }
} catch {
    $testExit = 1
    Write-Host ('准备或执行中断：' + $_.Exception.Message)
    $_.Exception.Message | Set-Content -LiteralPath (Join-Path $runDir 'startup-error.txt') -Encoding UTF8
} finally {
    if ($passwordPointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordPointer) }
    if ($credential) { $credential.Password.Dispose() }
    foreach ($name in $environmentNames) { [Environment]::SetEnvironmentVariable($name, $oldEnvironment[$name], 'Process') }
    [Console]::OutputEncoding = $oldConsoleEncoding
    $OutputEncoding = $oldPipelineEncoding
}
Set-Content -LiteralPath (Join-Path $runDir 'exit_code.txt') -Value $testExit -Encoding ASCII
Write-Host ''
Write-Host ('Test exit code: ' + $testExit)
Write-Host ('Evidence saved: ' + $runDir)
if (-not $CheckOnly) {
    Write-Host '1条流程包含L01—L08八个检查点；live-checks.json区分通过、失败与未完成。'
    Write-Host '请保留失败原目录。终端最终结果和live-checks.json可用于后续报告核对。'
}
exit $testExit
