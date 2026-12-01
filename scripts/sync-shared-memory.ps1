# 同步共享记忆与上下文索引（Trae / WorkBuddy / opencode / Qoder 通用）
# 功能：
#   1) 双向合并根 MEMORY.md 与 Trae 原生 project_memory.md（按节并集、去重），两边保持一致
#   2) 合并前输出漂移报告（各节双方独有条目）
#   3) 检查 .workbuddy/memory/ 每份日志是否在索引 MEMORY.md 里有对应条目
#   4) 汇总 #share 标记 / 「待提炼」小节的提炼候选清单（只建议、不落盘；人工确认后才写入根 MEMORY.md）
# 用法: powershell -File scripts/sync-shared-memory.ps1 [-SkipMerge]
#   -SkipMerge 只做报告与检查，不写任何文件（dry-run）
# 兼容别名: scripts/merge-memory.ps1（旧入口，行为一致）
# 注意: UTF-8 BOM 必须保留（PowerShell 5.1 读中文依赖 BOM）

param(
    [string]$SharedPath = (Join-Path (Split-Path $PSScriptRoot -Parent) 'MEMORY.md'),
    [string]$TraePath = (Join-Path $HOME '.trae-cn\memory\projects\-d-frontProjects-agent-smart-blog-agent--p2-5992faa5d9743c592e4b\project_memory.md'),
    [string]$MemoryDir = (Join-Path (Split-Path $PSScriptRoot -Parent) '.workbuddy/memory'),
    [switch]$SkipMerge
)

$ErrorActionPreference = 'Stop'
$sections = @('Hard Constraints', 'Engineering Conventions', 'Lessons Learned')

function Get-SectionBodies {
    param([string[]]$Lines)
    $bodies = @{}
    $current = $null
    foreach ($line in $Lines) {
        if ($line -match '^##\s+(.+?)\s*$' -and $sections -contains $Matches[1]) {
            $current = $Matches[1]
            $bodies[$current] = New-Object System.Collections.Generic.List[string]
        } elseif ($line -match '^##\s+') {
            $current = $null
        } elseif ($null -ne $current) {
            $bodies[$current].Add($line)
        }
    }
    return $bodies
}

function Merge-Bodies {
    param($A, $B)
    $merged = @{}
    foreach ($s in $sections) {
        $list = New-Object System.Collections.Generic.List[string]
        $seen = New-Object 'System.Collections.Generic.HashSet[string]'
        foreach ($pair in @($A, $B)) {
            if ($null -ne $pair -and $pair.ContainsKey($s)) {
                foreach ($line in $pair[$s]) {
                    $t = $line.Trim()
                    if ($t -ne '' -and $seen.Add($t)) { $list.Add($line) }
                }
            }
        }
        $merged[$s] = $list
    }
    return $merged
}

function Write-Merged {
    param([string]$Path, [string[]]$Lines, $Merged)
    $out = New-Object System.Collections.Generic.List[string]
    $current = $null
    $flushed = @{}
    foreach ($line in $Lines) {
        if ($line -match '^##\s+(.+?)\s*$' -and $sections -contains $Matches[1]) {
            $current = $Matches[1]
            $out.Add($line)
            if (-not $flushed[$current]) {
                foreach ($l in $Merged[$current]) { $out.Add($l) }
                $flushed[$current] = $true
            }
            continue
        }
        if ($line -match '^##\s+') { $current = $null }
        if ($null -ne $current) { continue }
        $out.Add($line)
    }
    foreach ($s in $sections) {
        if (-not $flushed[$s] -and $Merged[$s].Count -gt 0) {
            $out.Add("## $s")
            foreach ($l in $Merged[$s]) { $out.Add($l) }
        }
    }
    [System.IO.File]::WriteAllLines($Path, $out, (New-Object System.Text.UTF8Encoding($true)))
}

function Show-Drift {
    param($A, $B)
    $maxLines = 15
    foreach ($s in $sections) {
        $aSet = New-Object 'System.Collections.Generic.HashSet[string]'
        if ($null -ne $A -and $A.ContainsKey($s)) {
            foreach ($l in $A[$s]) { $t = $l.Trim(); if ($t -ne '') { [void]$aSet.Add($t) } }
        }
        $bSet = New-Object 'System.Collections.Generic.HashSet[string]'
        if ($null -ne $B -and $B.ContainsKey($s)) {
            foreach ($l in $B[$s]) { $t = $l.Trim(); if ($t -ne '') { [void]$bSet.Add($t) } }
        }
        $onlyShared = @($aSet | Where-Object { -not $bSet.Contains($_) })
        $onlyTrae = @($bSet | Where-Object { -not $aSet.Contains($_) })
        Write-Host ("[漂移] {0}: 仅根 MEMORY.md 独有 {1} 条 / 仅 Trae 独有 {2} 条" -f $s, $onlyShared.Count, $onlyTrae.Count)
        $i = 0
        foreach ($l in $onlyShared) {
            if ($i -ge $maxLines) { Write-Host "    ...（更多略）"; break }
            Write-Host ("    [根独有] {0}" -f $l); $i++
        }
        $i = 0
        foreach ($l in $onlyTrae) {
            if ($i -ge $maxLines) { Write-Host "    ...（更多略）"; break }
            Write-Host ("    [Trae独有] {0}" -f $l); $i++
        }
    }
}

function Get-IndexGaps {
    param([string]$Dir)
    $gaps = New-Object System.Collections.Generic.List[string]
    $indexPath = Join-Path $Dir 'MEMORY.md'
    if (-not (Test-Path $indexPath)) {
        $gaps.Add('索引文件 .workbuddy/memory/MEMORY.md 不存在')
        return $gaps
    }
    $indexText = [System.IO.File]::ReadAllText($indexPath)
    $files = Get-ChildItem -Path $Dir -Filter '20??-??-??.md' -File -ErrorAction SilentlyContinue | Sort-Object Name
    foreach ($f in $files) {
        if ($indexText.IndexOf(('## ' + $f.BaseName)) -lt 0) {
            $gaps.Add($f.BaseName)
        }
    }
    return $gaps
}

function Get-ShareCandidates {
    param([string]$Dir, [string]$SharedText)
    $candidates = New-Object System.Collections.Generic.List[string]
    $files = Get-ChildItem -Path $Dir -Filter '20??-??-??.md' -File -ErrorAction SilentlyContinue | Sort-Object Name
    foreach ($f in $files) {
        $lines = [System.IO.File]::ReadAllLines($f.FullName)
        $current = ''
        foreach ($line in $lines) {
            if ($line -match '^##\s+(.+?)\s*$') { $current = $Matches[1]; continue }
            $t = $line.Trim()
            if ($t -eq '') { continue }
            $isMarked = ($t -match '#share\s*$')
            $inPending = ($current -match '待提炼|提炼候选')
            if (-not $isMarked -and -not $inPending) { continue }
            $body = ($t -replace '\s*#share\s*$', '').Trim()
            if ($body -eq '') { continue }
            if ($SharedText.IndexOf($body) -ge 0) { continue }
            $candidates.Add(('[{0}] {1}' -f $f.BaseName, $body))
        }
    }
    return $candidates
}

if (-not (Test-Path $SharedPath)) { throw "未找到共享记忆: $SharedPath" }
$sharedLines = [System.IO.File]::ReadAllLines($SharedPath)
$sharedBodies = Get-SectionBodies $sharedLines
$sharedText = [System.IO.File]::ReadAllText($SharedPath)

Write-Host '=== 漂移报告（合并前）==='
if (Test-Path $TraePath) {
    $traeLines = [System.IO.File]::ReadAllLines($TraePath)
    $traeBodies = Get-SectionBodies $traeLines
    Show-Drift -A $sharedBodies -B $traeBodies
} else {
    $traeLines = $null
    $traeBodies = $null
    Write-Host "Trae 原生记忆不存在，跳过合并: $TraePath"
}

if ($SkipMerge) {
    Write-Host '[跳过合并] -SkipMerge 指定，未写任何文件'
} elseif ($null -ne $traeLines) {
    $merged = Merge-Bodies $sharedBodies $traeBodies
    Write-Merged -Path $SharedPath -Lines $sharedLines -Merged $merged
    Write-Merged -Path $TraePath -Lines $traeLines -Merged $merged
    foreach ($s in $sections) {
        Write-Host ("{0}: {1} 条" -f $s, $merged[$s].Count)
    }
    Write-Host "合并完成: $SharedPath"
    Write-Host "合并完成: $TraePath"
}

Write-Host ''
Write-Host '=== 日志索引覆盖检查 ==='
$gaps = Get-IndexGaps -Dir $MemoryDir
if ($gaps.Count -eq 0) {
    Write-Host '全部日志均有索引条目'
} else {
    Write-Host ("{0} 份日志缺索引条目（需在 .workbuddy/memory/MEMORY.md 对应日期下补一行）:" -f $gaps.Count)
    foreach ($g in $gaps) { Write-Host ("    {0}" -f $g) }
}

Write-Host ''
Write-Host '=== #share 提炼候选（只建议、不落盘）==='
$cands = Get-ShareCandidates -Dir $MemoryDir -SharedText $sharedText
if ($cands.Count -eq 0) {
    Write-Host '无候选（日志中未发现 #share 标记或「待提炼」小节条目，或均已在根 MEMORY.md）'
} else {
    Write-Host ("{0} 条候选待人工确认后写入根 MEMORY.md:" -f $cands.Count)
    foreach ($c in $cands) { Write-Host ("    {0}" -f $c) }
}
