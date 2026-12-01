# 兼容别名：等价于 scripts/sync-shared-memory.ps1（保留旧入口，旧引用不失效）
# 用法: powershell -File scripts/merge-memory.ps1
# 参数与行为详见 scripts/sync-shared-memory.ps1

& (Join-Path $PSScriptRoot 'sync-shared-memory.ps1') @args
