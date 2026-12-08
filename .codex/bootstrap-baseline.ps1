$ErrorActionPreference = 'Stop'
$sourceRoot = 'D:\数控仿真系统'
$targetRoot = 'D:\CNC1'
$snapshot = Join-Path $targetRoot '.codex\baseline-20261117'
New-Item -ItemType Directory -Path $snapshot -Force | Out-Null
$sourceFiles = @()
$sourceFiles += Get-ChildItem -LiteralPath $sourceRoot -File -Force
foreach ($folder in @('assets', 'tests', 'node_modules')) {
    $sourceFiles += Get-ChildItem -LiteralPath (Join-Path $sourceRoot $folder) -File -Recurse -Force
}
if (Test-Path -LiteralPath (Join-Path $sourceRoot 'data\web-storage')) {
    $sourceFiles += Get-ChildItem -LiteralPath (Join-Path $sourceRoot 'data\web-storage') -File -Recurse -Force
}
$manifest = foreach ($file in $sourceFiles) {
    $relative = [System.IO.Path]::GetRelativePath($sourceRoot, $file.FullName)
    $target = Join-Path $targetRoot $relative
    $sourceHash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash
    if (Test-Path -LiteralPath $target) {
        if ((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash -ne $sourceHash) {
            throw "目标已有不同文件，停止迁移：$relative"
        }
    } else {
        New-Item -ItemType Directory -Path (Split-Path -Parent $target) -Force | Out-Null
        Copy-Item -LiteralPath $file.FullName -Destination $target
    }
    if ($relative -notmatch '^(node_modules|data)[\\/]') {
        $saved = Join-Path (Join-Path $snapshot 'source') $relative
        New-Item -ItemType Directory -Path (Split-Path -Parent $saved) -Force | Out-Null
        if (!(Test-Path -LiteralPath $saved)) { Copy-Item -LiteralPath $file.FullName -Destination $saved }
    }
    [ordered]@{ path=$relative; bytes=$file.Length; sha256=$sourceHash; source=$file.FullName }
}
Copy-Item -LiteralPath (Join-Path $sourceRoot '.codex') -Destination (Join-Path $snapshot 'history') -Recurse
$manifest | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $snapshot 'manifest.json') -Encoding utf8
[ordered]@{ date='2026-11-17'; executor='Codex'; source=$sourceRoot; destination=$targetRoot; files=$manifest.Count; sourceGit=(Test-Path -LiteralPath (Join-Path $sourceRoot '.git')); destinationGit=(Test-Path -LiteralPath (Join-Path $targetRoot '.git')); copiedStorage=($manifest.path -match '^data[\\/]web-storage'); excluded=@('data 的旧报告和 Web 缓存','历史 screenshots','__pycache__') } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $snapshot 'migration.json') -Encoding utf8
Write-Output "迁入并校验 $($manifest.Count) 个文件；源码快照：$snapshot"
