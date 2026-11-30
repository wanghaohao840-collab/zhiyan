#Requires -Version 5.1
Set-StrictMode -Version Latest

$operationsModule = Join-Path $PSScriptRoot 'Operations.Common.psm1'
Import-Module $operationsModule

$script:DailyPattern = '^assistant-(?<stamp>\d{8}T\d{6}Z)\.tar\.gz$'
$script:WeeklyPattern = '^assistant-week-(?<year>\d{4})-W(?<week>\d{2})\.tar\.gz$'

function Assert-NoReparseAncestors {
    param([Parameter(Mandatory)][string]$Path)

    $current = [IO.Path]::GetFullPath($Path).TrimEnd('\', '/')
    if (-not (Test-Path -LiteralPath $current)) {
        $current = [IO.Path]::GetDirectoryName($current)
    }
    while (-not [string]::IsNullOrWhiteSpace($current)) {
        if (Test-Path -LiteralPath $current) {
            $item = Get-Item -LiteralPath $current -Force
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                throw "Reparse-point paths are not allowed: $current"
            }
        }
        $parent = [IO.Path]::GetDirectoryName($current.TrimEnd('\', '/'))
        if ([string]::IsNullOrWhiteSpace($parent) -or
            $parent.Equals($current, [StringComparison]::OrdinalIgnoreCase)) {
            break
        }
        $current = $parent
    }
}

function Assert-BackupPathAncestorsSafe {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Path)

    Assert-NoReparseAncestors -Path $Path
    return [IO.Path]::GetFullPath($Path)
}

function Get-IsoWeekInfo {
    [CmdletBinding()]
    param([Parameter(Mandatory)][DateTime]$UtcDate)

    $day = [int]$UtcDate.DayOfWeek
    if ($day -eq 0) { $day = 7 }
    $thursday = $UtcDate.Date.AddDays(4 - $day)
    $calendar = [Globalization.CultureInfo]::InvariantCulture.Calendar
    $week = $calendar.GetWeekOfYear(
        $thursday,
        [Globalization.CalendarWeekRule]::FirstFourDayWeek,
        [DayOfWeek]::Monday
    )
    return [PSCustomObject]@{ Year = $thursday.Year; Week = $week }
}

function Test-RegularNonReparseFile {
    param([Parameter(Mandatory)][string]$LiteralPath)

    if (-not (Test-Path -LiteralPath $LiteralPath -PathType Leaf)) {
        return $false
    }
    $item = Get-Item -LiteralPath $LiteralPath -Force
    return -not [bool]($item.Attributes -band [IO.FileAttributes]::ReparsePoint)
}

function Get-BackupSha256 {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$LiteralPath)

    $fileHash = Get-Command Get-FileHash -ErrorAction SilentlyContinue
    if ($null -ne $fileHash) {
        return (Get-FileHash -LiteralPath $LiteralPath -Algorithm SHA256).Hash
    }

    $stream = [IO.File]::OpenRead($LiteralPath)
    try {
        $algorithm = [Security.Cryptography.SHA256]::Create()
        try {
            return ([BitConverter]::ToString($algorithm.ComputeHash($stream))).Replace('-', '')
        } finally {
            $algorithm.Dispose()
        }
    } finally {
        $stream.Dispose()
    }
}

function Assert-BackupTreeSafe {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)][string]$AllowedRoot
    )

    $safePath = Assert-SafePath -Path $Path -AllowedRoot $AllowedRoot -AllowRoot
    Assert-NoReparseAncestors -Path $safePath
    if (-not (Test-Path -LiteralPath $safePath -PathType Container)) {
        throw "Directory was not found: $safePath"
    }
    $rootItem = Get-Item -LiteralPath $safePath -Force
    if ($rootItem.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "Reparse points are not allowed: $safePath"
    }
    foreach ($item in @(Get-ChildItem -LiteralPath $safePath -Force -Recurse)) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "Reparse points are not allowed: $($item.FullName)"
        }
    }
    return $safePath
}

function Get-BackupNamePattern {
    param([Parameter(Mandatory)][string]$Prefix)

    if ($Prefix -eq 'assistant-') {
        return $script:DailyPattern
    }
    if ($Prefix -eq 'assistant-week-') {
        return $script:WeeklyPattern
    }
    throw "Unsupported backup prefix: $Prefix"
}

function Get-CompleteBackupSets {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Directory,
        [Parameter(Mandatory)][string]$Prefix
    )

    if (-not (Test-Path -LiteralPath $Directory -PathType Container)) {
        return @()
    }
    $directoryItem = Get-Item -LiteralPath $Directory -Force
    Assert-NoReparseAncestors -Path $directoryItem.FullName
    if ($directoryItem.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "Backup directory must not be a reparse point: $Directory"
    }
    $pattern = Get-BackupNamePattern -Prefix $Prefix
    $sets = @()
    foreach ($archiveItem in @(Get-ChildItem -LiteralPath $directoryItem.FullName -File -Force)) {
        $match = [regex]::Match($archiveItem.Name, $pattern)
        if (-not $match.Success) {
            continue
        }
        $archive = $archiveItem.FullName
        $checksum = "$archive.sha256"
        $metadata = "$archive.meta"
        if (-not (Test-RegularNonReparseFile -LiteralPath $archive) -or
            -not (Test-RegularNonReparseFile -LiteralPath $checksum) -or
            -not (Test-RegularNonReparseFile -LiteralPath $metadata)) {
            continue
        }
        $key = if ($Prefix -eq 'assistant-') {
            $match.Groups['stamp'].Value
        } else {
            '{0}-W{1}' -f $match.Groups['year'].Value, $match.Groups['week'].Value
        }
        $qdrantArchive = "$archive.qdrant-volume.tar.gz"
        $qdrantChecksum = "$qdrantArchive.sha256"
        $hasQdrantArchive = Test-RegularNonReparseFile -LiteralPath $qdrantArchive
        $hasQdrantChecksum = Test-RegularNonReparseFile -LiteralPath $qdrantChecksum
        if ($hasQdrantArchive -xor $hasQdrantChecksum) {
            continue
        }
        $sets += [PSCustomObject]@{
            Key = $key
            Archive = $archive
            Checksum = $checksum
            Metadata = $metadata
            QdrantArchive = if ($hasQdrantArchive) { $qdrantArchive } else { $null }
            QdrantChecksum = if ($hasQdrantChecksum) { $qdrantChecksum } else { $null }
        }
    }
    return @($sets | Sort-Object -Property Key -Descending)
}

function Get-RetentionPlan {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Directory,
        [Parameter(Mandatory)][string]$Prefix,
        [Parameter(Mandatory)][ValidateRange(0, 10000)][int]$Keep
    )

    $sets = @(Get-CompleteBackupSets -Directory $Directory -Prefix $Prefix)
    return [PSCustomObject]@{
        Keep = @($sets | Select-Object -First $Keep)
        Remove = if ($Keep -eq 0) { @($sets) } else { @($sets | Select-Object -Skip $Keep) }
    }
}

function Remove-BackupSet {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)]$BackupSet,
        [Parameter(Mandatory)][string]$AllowedRoot
    )

    $root = [IO.Path]::GetFullPath($AllowedRoot).TrimEnd('\', '/')
    foreach ($property in @('Archive', 'Checksum', 'Metadata', 'QdrantArchive', 'QdrantChecksum')) {
        $literalPath = [string]$BackupSet.$property
        if ([string]::IsNullOrWhiteSpace($literalPath)) {
            continue
        }
        $safePath = Assert-SafePath -Path $literalPath -AllowedRoot $root
        $parent = [IO.Path]::GetDirectoryName($safePath).TrimEnd('\', '/')
        if (-not $parent.Equals($root, [StringComparison]::OrdinalIgnoreCase)) {
            throw "Backup set file must be directly below its allowed root: $safePath"
        }
        if (-not (Test-RegularNonReparseFile -LiteralPath $safePath)) {
            throw "Backup set file is missing, non-regular, or a reparse point: $safePath"
        }
        Assert-NoReparseAncestors -Path $safePath
        Assert-SafePath -Path $safePath -AllowedRoot $root | Out-Null
        Remove-Item -LiteralPath $safePath -Force
    }
}

function Assert-ColdStorageEnvironment {
    param(
        [Parameter(Mandatory)]$Config
    )

    $expectedSettings = @{
        COMPOSE_PROJECT_NAME = (Read-DeployEnvValue -EnvFile $Config.EnvFile -Name 'COMPOSE_PROJECT_NAME')
        DEPLOY_DATA_ROOT = $Config.DataRoot
        DEPLOY_ENV_FILE = $Config.EnvFile
        QDRANT_VOLUME_NAME = $Config.QdrantVolumeName
    }
    foreach ($name in $expectedSettings.Keys) {
        $current = [Environment]::GetEnvironmentVariable($name, 'Process')
        if ([string]::IsNullOrWhiteSpace($current)) { continue }
        $expected = $expectedSettings[$name]
        if ($name -in @('DEPLOY_DATA_ROOT', 'DEPLOY_ENV_FILE')) {
            if (-not [IO.Path]::IsPathRooted($current)) { $current = Join-Path $Config.RepositoryRoot $current }
            $current = [IO.Path]::GetFullPath($current).TrimEnd('\', '/')
            $expected = $expected.TrimEnd('\', '/')
        }
        $matches = if ($name -in @('DEPLOY_DATA_ROOT', 'DEPLOY_ENV_FILE')) { $current -ieq $expected } else { $current -ceq $expected }
        if (-not $matches) { throw "Conflicting process variable for cold storage target: $name" }
    }
}

function Assert-ColdStorageTarget {
    param(
        [Parameter(Mandatory)]$Config,
        [scriptblock]$ExternalInvoker
    )
    if ($null -ne $ExternalInvoker) { return }
    $composeArgs = @(
        'compose', '--project-directory', $Config.RepositoryRoot, '--file', $Config.ComposeFile,
        '--env-file', $Config.EnvFile, '--profile', 'graph'
    )
    $declaredServices = @(Invoke-External -FilePath 'docker' -ArgumentList ($composeArgs + @('config', '--services')))
    $expectedBinds = @{
        app = @{ Destination = '/app/data'; Source = (Join-Path $Config.DataRoot 'app') }
        neo4j = @{ Destination = '/data'; Source = (Join-Path $Config.DataRoot 'neo4j\data') }
    }
    $qdrantContainers = @()
    foreach ($service in @('app', 'qdrant', 'neo4j')) {
        if ($declaredServices -notcontains $service) { continue }
        $containers = @(Invoke-External -FilePath 'docker' -ArgumentList ($composeArgs + @('ps', '--all', '--quiet', $service)))
        foreach ($id in $containers) {
            if ($id -notmatch '^[a-f0-9]{12,64}$') { throw 'Compose returned an invalid container ID' }
            $mounts = Invoke-External -FilePath 'docker' -ArgumentList @('inspect', '--format', '{{json .Mounts}}', $id) | ConvertFrom-Json
            if ($service -eq 'qdrant') {
                $target = @($mounts | Where-Object { $_.Destination -ceq '/qdrant/storage' })
                if ($target.Count -ne 1 -or $target[0].Type -cne 'volume' -or $target[0].Name -cne $Config.QdrantVolumeName) {
                    throw 'Active Compose project Qdrant mount differs from the configured volume'
                }
                $qdrantContainers += $id
                continue
            }
            $bind = $expectedBinds[$service]
            $target = @($mounts | Where-Object { $_.Destination -ceq $bind.Destination })
            if ($target.Count -ne 1 -or $target[0].Type -cne 'bind') {
                throw "Active Compose project $service is missing its configured data bind"
            }
            $actual = $target[0].Source -replace '^/(?:run/desktop/mnt|mnt)/host/([a-zA-Z])/', '$1:/'
            $expected = $bind.Source.Replace('\', '/').TrimEnd('/')
            if ($actual.Replace('\', '/').TrimEnd('/') -ine $expected) {
                throw "Active Compose project $service bind differs from the configured data directory"
            }
        }
    }
    $activeConsumers = @(Invoke-External -FilePath 'docker' -ArgumentList @(
        'ps', '--no-trunc', '--quiet', '--filter', "volume=$($Config.QdrantVolumeName)"
    ))
    if (@($activeConsumers | Where-Object { $qdrantContainers -notcontains $_ }).Count -gt 0) {
        throw 'The configured Qdrant volume is in use outside the selected Compose Qdrant service'
    }
}

function Test-LocalGraphData {
    param(
        [Parameter(Mandatory)]$Config,
        [switch]$GraphRunning,
        [switch]$AllowMissing
    )
    $enabled = (Read-DeployEnvValue -EnvFile $Config.EnvFile -Name 'ZHIYAN_GRAPH_ENABLED') -in @('1', 'true', 'yes', 'on')
    $graphDirectory = Join-Path $Config.DataRoot 'neo4j\data'
    $present = Test-Path -LiteralPath $graphDirectory -PathType Container
    if ($enabled) {
        $uri = Read-DeployEnvValue -EnvFile $Config.EnvFile -Name 'NEO4J_URI'
        if ($uri -notmatch '^(neo4j|bolt)://neo4j(:7687)?/?$') {
            throw 'The deployment graph must use the locally backed-up Neo4j service'
        }
    }
    if (($GraphRunning -or ($enabled -and -not $AllowMissing)) -and -not $present) {
        throw 'The Neo4j data directory is missing from the deployment data root'
    }
    return ($present -or $enabled -or $GraphRunning)
}

function Assert-GraphBackupPair {
    param(
        [Parameter(Mandatory)][string]$Archive,
        [Parameter(Mandatory)][string]$ArchiveHash,
        [string]$QdrantArchive,
        [string]$QdrantHash
    )
    if ([string]::IsNullOrWhiteSpace($QdrantHash) -or
        -not (Test-RegularNonReparseFile -LiteralPath "$Archive.meta")) {
        throw 'A graph restore requires a verified SQLite, Neo4j and Qdrant backup set'
    }
    $metadata = Get-Content -LiteralPath "$Archive.meta" -Raw | ConvertFrom-Json
    $required = @('neo4j_data', 'archive', 'sha256', 'qdrant_archive', 'qdrant_sha256')
    if ($null -eq $metadata -or @($required | Where-Object { $null -eq $metadata.PSObject.Properties[$_] }).Count -ne 0 -or
        $metadata.neo4j_data -cne 'neo4j/data' -or
        $metadata.archive -cne [IO.Path]::GetFileName($Archive) -or
        $metadata.sha256 -ne $ArchiveHash -or
        $metadata.qdrant_archive -cne [IO.Path]::GetFileName($QdrantArchive) -or
        $metadata.qdrant_sha256 -ne $QdrantHash) {
        throw 'The Neo4j backup metadata does not match the selected archives'
    }
}

Export-ModuleMember -Function @(
    'Assert-BackupPathAncestorsSafe',
    'Assert-BackupTreeSafe',
    'Assert-ColdStorageEnvironment',
    'Assert-ColdStorageTarget',
    'Assert-GraphBackupPair',
    'Get-BackupSha256',
    'Get-CompleteBackupSets',
    'Get-IsoWeekInfo',
    'Get-RetentionPlan',
    'Remove-BackupSet',
    'Test-LocalGraphData'
)
