param(
  [Parameter(Mandatory = $true, ParameterSetName = 'Install')][string]$Installer,
  [Parameter(Mandatory = $true, ParameterSetName = 'Observe')][ValidateRange(1, 2147483647)][int]$WatchPid,
  [switch]$ReduceMotion,
  [Parameter(ParameterSetName = 'Install')][string]$AppExe = '',
  # 小窗摆出来以后写这个文件，手账熊看到它才退出，小熊消失和包裹出现之间不留空档。
  [string]$Shown = '',
  # 上一次安装用了几秒；进度线按它估，装完再记下这一次的。
  [string]$Timing = '',
  # 小熊原来的位置和大小（屏幕坐标）。
  [string]$X = '',
  [string]$Y = '',
  [string]$Size = '',
  # 等哪个程序退出；只在本机试小窗时换成别的名字。
  [string]$AppName = 'DouBear'
)

# 安装小助手：由 WMI 在手账熊进程之外启动，手账熊退出后它还在。
# 在小熊原来的位置摆一张小纸，上面一个轻轻晃的包裹、底下一道铅笔进度线；
# 等手账熊完全退出后静默安装，装完（给了 AppExe 时）把手账熊重新打开。没有字、不出声。
$log = Join-Path $env:TEMP 'doubear-update.log'
function Write-Log([string]$text) { try { "[$(Get-Date -Format o)] $text" | Out-File -Append -Encoding UTF8 $log } catch {} }
function Set-Shown { if ($Shown) { try { Set-Content -LiteralPath $Shown -Value 'ok' -Encoding ASCII } catch {} } }
function Save-Timing([double]$seconds) { if ($Timing) { try { Set-Content -LiteralPath $Timing -Value ([string][Math]::Round($seconds, 1)) -Encoding ASCII } catch {} } }
function Start-App { if ($AppExe -and (Test-Path -LiteralPath $AppExe)) { Write-Log "relaunch: $AppExe"; Start-Process -FilePath $AppExe } }
# 官方版由独立 Node 助手完成验签、安装和恢复。小纸只观察这一位助手，永远不接触安装器。
$observe = $PSCmdlet.ParameterSetName -eq 'Observe'
if ($observe) {
  try { $watch = [Diagnostics.Process]::GetProcessById($WatchPid); $null = $watch.Handle }
  catch { exit 0 }
} else { Write-Log "helper start: $Installer" }

# 预计安装时长：上次记下来的秒数，没有就按 30 秒。
$expect = 30.0
if ($Timing -and (Test-Path -LiteralPath $Timing)) {
  try { $v = [double]((Get-Content -LiteralPath $Timing -Raw).Trim()); if ($v -ge 5 -and $v -le 600) { $expect = $v } } catch {}
}

# 画不出小窗时的老路子：等退出、静默安装、重新打开。
function Install-Quietly {
  if ($observe) { return }
  Set-Shown
  for ($i = 0; $i -lt 120; $i++) {
    if (-not (Get-Process -Name $AppName -ErrorAction SilentlyContinue)) { break }
    Start-Sleep -Milliseconds 500
  }
  Start-Sleep -Seconds 1
  if (-not (Test-Path -LiteralPath $Installer)) { Write-Log 'missing installer'; exit 2 }
  try {
    $began = Get-Date
    $p = Start-Process -FilePath $Installer -ArgumentList '/S' -Wait -PassThru
    if ($p.ExitCode -ne 0) { Write-Log "installer exit $($p.ExitCode)"; Start-App; exit $p.ExitCode }
    Save-Timing ((Get-Date) - $began).TotalSeconds
    Write-Log 'installer done'
    Start-App
  } catch {
    Write-Log "installer error: $($_.Exception.Message)"
    exit 3
  }
}

try {
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
} catch {
  Write-Log "no window: $($_.Exception.Message)"
  Install-Quietly
  exit 0
}

try {
  # 小纸的大小跟着小熊：小熊多大，纸就差不多宽。
  $side = 135
  if ($Size -match '^\d+$') { $side = [Math]::Max(90, [Math]::Min(220, [int]$Size)) }
  $w = [int]($side * 0.86)
  $h = [int]($side * 0.66)
  $form = New-Object System.Windows.Forms.Form
  $form.FormBorderStyle = 'None'
  $form.ShowInTaskbar = $false
  $form.TopMost = $true
  $form.StartPosition = 'Manual'
  $form.ClientSize = New-Object System.Drawing.Size($w, $h)
  $form.BackColor = [System.Drawing.Color]::FromArgb(251, 248, 241)
  $form.GetType().GetProperty('DoubleBuffered', [Reflection.BindingFlags]'NonPublic,Instance').SetValue($form, $true, $null)
  if ($X -match '^-?\d+$' -and $Y -match '^-?\d+$') {
    # 底边和小熊脚底对齐，左右居中。
    $form.Location = New-Object System.Drawing.Point(([int]$X + [int](($side - $w) / 2)), ([int]$Y + $side - $h))
  } else {
    $area = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
    $form.Location = New-Object System.Drawing.Point(($area.Right - $w - 24), ($area.Bottom - $h - 24))
  }

  $ink = [System.Drawing.Color]::FromArgb(74, 66, 59)
  $twine = [System.Drawing.Color]::FromArgb(160, 112, 63)
  $front = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(220, 189, 142))
  $top = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(234, 210, 168))
  $right = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(201, 160, 108))
  $edge = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(217, 207, 191)), 1
  $track = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(46, 74, 66, 59))
  $lead = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(107, 98, 90))
  function Get-Points([double[]]$xy) {
    $list = New-Object 'System.Collections.Generic.List[System.Drawing.PointF]'
    for ($i = 0; $i -lt $xy.Length; $i += 2) { $list.Add((New-Object System.Drawing.PointF([single]$xy[$i], [single]$xy[$i + 1]))) }
    return , $list.ToArray()
  }
  $frontPts = Get-Points @(4, 11.5, 22.5, 11, 23, 25.5, 4.3, 26)
  $topPts = Get-Points @(4, 11.5, 9, 6.8, 27, 6.4, 22.5, 11)
  $rightPts = Get-Points @(22.5, 11, 27, 6.4, 27.3, 20.8, 23, 25.5)

  $script:phase = if ($observe) { 'observe' } else { 'wait' }
  $script:t0 = Get-Date
  $script:gone = $null
  $script:proc = $null
  $script:began = $null
  $script:doneAt = $null
  $script:ok = $false
  $script:p = 0.0
  $script:angle = 0.0
  $script:tick = 0

  $form.Add_Paint({
    param($sender, $e)
    $g = $e.Graphics
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.DrawRectangle($edge, 0, 0, $w - 1, $h - 1)
    # 包裹：占纸高的六成，底边中点为轴左右轻晃。
    $sc = [single]($h * 0.6 / 26)
    $ox = [single](($w - 30 * $sc) / 2)
    $oy = [single]($h * 0.1)
    $saved = $g.Save()
    $g.TranslateTransform($ox + 15 * $sc, $oy + 26 * $sc)
    $g.RotateTransform([single]$script:angle)
    $g.TranslateTransform(-15 * $sc, -26 * $sc)
    $g.ScaleTransform($sc, $sc)
    $line = New-Object System.Drawing.Pen $ink, 1.3
    $line.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
    $rope = New-Object System.Drawing.Pen $twine, 1.3
    $rope.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
    $rope.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
    $g.FillPolygon($front, $frontPts); $g.FillPolygon($top, $topPts); $g.FillPolygon($right, $rightPts)
    $g.DrawPolygon($line, $frontPts); $g.DrawPolygon($line, $topPts); $g.DrawPolygon($line, $rightPts)
    $g.DrawLine($rope, 13.3, 11.3, 13.6, 25.8); $g.DrawLine($rope, 13.3, 11.3, 18, 6.6)
    $g.DrawLine($rope, 4.2, 18.6, 22.8, 18.3); $g.DrawLine($rope, 22.8, 18.3, 27.1, 13.6)
    $g.DrawBezier($rope, 15.6, 9, 13, 6.4, 11.2, 8.6, 15.6, 9)
    $g.DrawBezier($rope, 15.6, 9, 18.6, 6, 20.4, 8.4, 15.6, 9)
    $line.Dispose(); $rope.Dispose()
    $g.Restore($saved)
    # 铅笔进度线。
    $lx = [single]($w * 0.16); $lw = [single]($w * 0.68); $ly = [single]($h * 0.84)
    $g.FillRectangle($track, $lx, $ly, $lw, 3)
    $g.FillRectangle($lead, $lx, $ly, [single]($lw * [Math]::Max(0.02, [Math]::Min(1.0, $script:p))), 3)
  })
  $form.Add_Shown({ Set-Shown })

  $timer = New-Object System.Windows.Forms.Timer
  $timer.Interval = 33
  $timer.Add_Tick({
    $now = Get-Date
    $script:tick++
    $el = ($now - $script:t0).TotalSeconds
    if (-not $ReduceMotion) { $script:angle = 4 * [Math]::Sin($el * 2 * [Math]::PI / 1.8) }
    switch ($script:phase) {
      'observe' {
        $script:p = 0.08 + 0.87 * (1 - [Math]::Exp(-2.2 * $el / $expect))
        if ($watch.HasExited -or $el -gt 600) { $script:phase = 'quit' }
      }
      'wait' {
        $script:p = [Math]::Min(0.08, $el * 0.03)
        if ($script:tick % 15 -eq 0) {
          if (Get-Process -Name $AppName -ErrorAction SilentlyContinue) {
            # 一分钟还没退出（多半是没保存好）：这次不装，悄悄收起小窗。
            if ($el -gt 60) { Write-Log 'app still running, give up'; $script:phase = 'quit' }
          } elseif (-not $script:gone) {
            $script:gone = $now
          } elseif (($now - $script:gone).TotalSeconds -ge 1) {
            if (-not (Test-Path -LiteralPath $Installer)) { Write-Log 'missing installer'; $script:phase = 'quit'; Start-App }
            else {
              $script:proc = Start-Process -FilePath $Installer -ArgumentList '/S' -PassThru
              $null = $script:proc.Handle
              $script:began = $now
              $script:phase = 'install'
            }
          }
        }
      }
      'install' {
        $ie = ($now - $script:began).TotalSeconds
        $script:p = 0.08 + 0.87 * (1 - [Math]::Exp(-2.2 * $ie / $expect))
        if ($script:proc.HasExited) {
          if ($script:proc.ExitCode -eq 0) { $script:ok = $true; Save-Timing $ie; Write-Log 'installer done' }
          else { Write-Log "installer exit $($script:proc.ExitCode)" }
          $script:doneAt = $now
          $script:phase = 'done'
        }
      }
      'done' {
        $script:p = [Math]::Min(1.0, $script:p + 0.06)
        if (($now - $script:doneAt).TotalSeconds -ge 0.6) {
          # 装好了是新版；没装成也把原来的小熊请回来。
          Start-App
          $script:phase = 'quit'
        }
      }
      'quit' { $timer.Stop(); $form.Close() }
    }
    $form.Invalidate()
  })
  $timer.Start()
  [System.Windows.Forms.Application]::Run($form)
} catch {
  Write-Log "window error: $($_.Exception.Message)"
  if ($script:phase -eq 'wait') { Install-Quietly }
}
