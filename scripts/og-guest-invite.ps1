param([string]$Logo, [string]$Out)
Add-Type -AssemblyName System.Drawing
$W = 1200; $H = 630
$bmp = New-Object System.Drawing.Bitmap $W, $H
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = 'AntiAlias'
$g.TextRenderingHint = 'AntiAliasGridFit'
$g.InterpolationMode = 'HighQualityBicubic'

function C($hex, $a = 255) { $c = [System.Drawing.ColorTranslator]::FromHtml($hex); [System.Drawing.Color]::FromArgb($a, $c.R, $c.G, $c.B) }
function RoundRect($x, $y, $w, $h, $r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2
  $p.AddArc($x, $y, $d, $d, 180, 90); $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90); $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $p.CloseFigure(); return $p
}
function Glow($cx, $cy, $r, $hex, $alpha) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $p.AddEllipse($cx - $r, $cy - $r, 2 * $r, 2 * $r)
  $b = New-Object System.Drawing.Drawing2D.PathGradientBrush $p
  $b.CenterColor = C $hex $alpha
  $b.SurroundColors = @([System.Drawing.Color]::FromArgb(0, 0, 0, 0))
  $g.FillPath($b, $p)
}

# Hintergrund
$bg = New-Object System.Drawing.Drawing2D.LinearGradientBrush (New-Object System.Drawing.Point 0, 0), (New-Object System.Drawing.Point $W, $H), (C '#0B1220'), (C '#16203A')
$g.FillRectangle($bg, 0, 0, $W, $H)
Glow 180 120 520 '#0A84FF' 70
Glow 1120 600 520 '#7C5CFF' 60
Glow 980 40 260 '#FF9F0A' 26

# Karte
$card = RoundRect 48 48 ($W - 96) ($H - 96) 36
$g.FillPath((New-Object System.Drawing.SolidBrush (C '#FFFFFF' 10)), $card)
$g.DrawPath((New-Object System.Drawing.Pen (C '#FFFFFF' 28), 2), $card)

# Logo mit Schatten
$logoImg = [System.Drawing.Image]::FromFile($Logo)
$lx = 104; $ly = 175; $ls = 280
for ($i = 6; $i -ge 1; $i--) {
  $sh = RoundRect ($lx - $i * 2) ($ly + 10 - $i * 2 + 6) ($ls + $i * 4) ($ls + $i * 4) (60 + $i * 2)
  $g.FillPath((New-Object System.Drawing.SolidBrush (C '#0A84FF' 10)), $sh)
}
$g.DrawImage($logoImg, $lx, $ly, $ls, $ls)

$tx = 440
# Pille
$pillFont = New-Object System.Drawing.Font 'Segoe UI Semibold', 20, ([System.Drawing.FontStyle]::Regular), ([System.Drawing.GraphicsUnit]::Pixel)
$pillText = "EINLADUNG  $([char]0x00B7)  GASTZUGANG"
$ps = $g.MeasureString($pillText, $pillFont)
$pill = RoundRect $tx 150 ($ps.Width + 36) 44 22
$g.FillPath((New-Object System.Drawing.SolidBrush (C '#FF9F0A' 40)), $pill)
$g.DrawPath((New-Object System.Drawing.Pen (C '#FF9F0A' 110), 1.5), $pill)
$g.DrawString($pillText, $pillFont, (New-Object System.Drawing.SolidBrush (C '#FFB340')), ($tx + 18), 160)

# Ueberschrift
$h1 = New-Object System.Drawing.Font 'Segoe UI', 72, ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
$g.DrawString('Du bist eingeladen', $h1, (New-Object System.Drawing.SolidBrush (C '#FFFFFF')), ($tx - 6), 214)

# Untertitel
$sub = New-Object System.Drawing.Font 'Segoe UI', 30, ([System.Drawing.FontStyle]::Regular), ([System.Drawing.GraphicsUnit]::Pixel)
$g.DrawString("Zu- oder absagen, abstimmen und mithelfen $([char]0x2013)`nalles an einem Ort.", $sub, (New-Object System.Drawing.SolidBrush (C '#C7CFE0')), $tx, 318)

# Chips
$chipFont = New-Object System.Drawing.Font 'Segoe UI Semibold', 22, ([System.Drawing.FontStyle]::Regular), ([System.Drawing.GraphicsUnit]::Pixel)
$cx = $tx
foreach ($label in @('Ohne App', 'Ohne Account', 'In Sekunden dabei')) {
  $s = $g.MeasureString($label, $chipFont)
  $chipW = $s.Width + 64
  $chip = RoundRect $cx 432 $chipW 50 25
  $g.FillPath((New-Object System.Drawing.SolidBrush (C '#FFFFFF' 16)), $chip)
  $g.DrawPath((New-Object System.Drawing.Pen (C '#FFFFFF' 40), 1.5), $chip)
  # Haken
  $pen = New-Object System.Drawing.Pen (C '#34C759'), 3.5
  $pen.StartCap = 'Round'; $pen.EndCap = 'Round'; $pen.LineJoin = 'Round'
  $g.DrawLines($pen, [System.Drawing.PointF[]]@((New-Object System.Drawing.PointF ($cx + 20), 457), (New-Object System.Drawing.PointF ($cx + 28), 465), (New-Object System.Drawing.PointF ($cx + 42), 449)))
  $g.DrawString($label, $chipFont, (New-Object System.Drawing.SolidBrush (C '#E6EAF2')), ($cx + 48), 443)
  $cx += $chipW + 14
}

# Marke unten rechts
$brandFont = New-Object System.Drawing.Font 'Segoe UI', 26, ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
$urlFont = New-Object System.Drawing.Font 'Segoe UI', 22, ([System.Drawing.FontStyle]::Regular), ([System.Drawing.GraphicsUnit]::Pixel)
$far = New-Object System.Drawing.StringFormat
$far.Alignment = 'Far'
$g.DrawString('beequ.de', $urlFont, (New-Object System.Drawing.SolidBrush (C '#8E9AB5')), (New-Object System.Drawing.RectangleF 0, 524, ($W - 92), 40), $far)
$g.DrawString('BeeQu', $brandFont, (New-Object System.Drawing.SolidBrush (C '#FFFFFF')), (New-Object System.Drawing.RectangleF 0, 520, ($W - 92 - 104), 40), $far)

$g.Dispose()
$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
$ep = New-Object System.Drawing.Imaging.EncoderParameters 1
$ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), ([long]90)
$bmp.Save($Out, $codec, $ep)
$bmp.Dispose(); $logoImg.Dispose()
(Get-Item $Out).Length
