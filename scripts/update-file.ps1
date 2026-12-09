param(
    [Parameter(Mandatory = $true)]
    [string]$TargetPath,

    [Parameter(Mandatory = $true)]
    [string]$Content
)

$BaseDir = "D:\DigiServePlatform"
$FullPath = if ([System.IO.Path]::IsPathRooted($TargetPath)) {
    [System.IO.Path]::GetFullPath($TargetPath)
} else {
    [System.IO.Path]::GetFullPath((Join-Path $BaseDir $TargetPath))
}

$ParentDir = Split-Path -Path $FullPath -Parent
if (-not (Test-Path -Path $ParentDir)) {
    New-Item -ItemType Directory -Path $ParentDir -Force | Out-Null
}

if (Test-Path -Path $FullPath) {
    $BackupDir = Join-Path $BaseDir ".backups"
    New-Item -ItemType Directory -Path $BackupDir -Force | Out-Null
    $Timestamp = Get-Date -Format "yyyyMMdd_HHmmss"
    $BackupName = "$([System.IO.Path]::GetFileName($FullPath)).$Timestamp.bak"
    Copy-Item -Path $FullPath -Destination (Join-Path $BackupDir $BackupName) -Force
}

$WriterUtf8 = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($FullPath, $Content, $WriterUtf8)
Write-Host "تم تحديث الملف بنجاح: $FullPath" -ForegroundColor Green