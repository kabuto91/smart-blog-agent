# 双向合并共享记忆 MEMORY.md 与 Trae 原生 project_memory.md
# 按小节（Hard Constraints / Engineering Conventions / Lessons Learned）取并集、去重，
# 合并结果同时写回两个文件，保持内容一致。
# 用法: powershell -File scripts/merge-memory.ps1

param(
    [string]$SharedPath = (Join-Path (Split-Path $PSScriptRoot -Parent) 'MEMORY.md'),
    [string]$TraePath = (Join-Path $HOME '.trae-cn\memory\projects\-d-frontProjects-agent-smart-blog-agent--p2-5992faa5d9743c592e4b\project_memory.md')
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
        if ($null -ne $current) { continue } # 小节旧内容跳过，由合并结果替换
        $out.Add($line)
    }
    # 文件中缺失的小节补到末尾
    foreach ($s in $sections) {
        if (-not $flushed[$s] -and $Merged[$s].Count -gt 0) {
            $out.Add("## $s")
            foreach ($l in $Merged[$s]) { $out.Add($l) }
        }
    }
    [System.IO.File]::WriteAllLines($Path, $out, (New-Object System.Text.UTF8Encoding($true)))
}

$sharedLines = [System.IO.File]::ReadAllLines($SharedPath)
$traeLines = [System.IO.File]::ReadAllLines($TraePath)

$sharedBodies = Get-SectionBodies $sharedLines
$traeBodies = Get-SectionBodies $traeLines
$merged = Merge-Bodies $sharedBodies $traeBodies

Write-Merged -Path $SharedPath -Lines $sharedLines -Merged $merged
Write-Merged -Path $TraePath -Lines $traeLines -Merged $merged

foreach ($s in $sections) {
    Write-Host ("{0}: {1} 条" -f $s, $merged[$s].Count)
}
Write-Host "合并完成: $SharedPath"
Write-Host "合并完成: $TraePath"
