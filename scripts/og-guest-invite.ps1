# Erzeugt das Vorschaubild fuer geteilte Gast-Links (1200x630, JPEG).
# Aufbau zentriert: WhatsApp Web/Desktop zeigen nur ein quadratisches
# Vorschaubild aus der Bildmitte (630x630) – Logo und Ueberschrift liegen
# deshalb komplett in diesem Bereich, die Seiten sind nur Hintergrund.
#
#   powershell -File scripts/og-guest-invite.ps1 -Logo frontend/public/icons/icon-512.png -Out frontend/public/og/guest-invite.jpg
#
# Hinweis: Sonderzeichen nur als [char]-Code (PowerShell 5 liest das Skript
# nicht als UTF-8). Variablennamen sind ohne Gross-/Kleinschreibung.
param([string]$Logo, [string]$Out)
Add-Type -AssemblyName System.Drawing
$ImgW = 1200; $ImgH = 630
$bmp = New-Object System.Drawing.Bitmap $ImgW, $ImgH
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = 'AntiAlias'
$g.TextRenderingHint = 'AntiAliasGridFit'
$g.InterpolationMode = 'HighQualityBicubic'

function C($hex, $a = 255) { $c = [System.Drawing.ColorTranslator]::FromHtml($hex); [System.Drawing.Color]::FromArgb($a, $c.R, $c.G, $c.B) }
function RoundRect($x, $y, $rw, $rh, $r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2
  $p.AddArc($x, $y, $d, $d, 180, 90); $p.AddArc($x + $rw - $d, $y, $d, $d, 270, 90)
  $p.AddArc($x + $rw - $d, $y + $rh - $d, $d, $d, 0, 90); $p.AddArc($x, $y + $rh - $d, $d, $d, 90, 90)
  $p.CloseFigure(); return $p
}
function Glow($gx, $gy, $r, $hex, $alpha) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $p.AddEllipse($gx - $r, $gy - $r, 2 * $r, 2 * $r)
  $b = New-Object System.Drawing.Drawing2D.PathGradientBrush $p
  $b.CenterColor = C $hex $alpha
  $b.SurroundColors = @([System.Drawing.Color]::FromArgb(0, 0, 0, 0))
  $g.FillPath($b, $p)
}
$center = New-Object System.Drawing.StringFormat
$center.Alignment = 'Center'
function Centered($text, $font, $brush, $top, $height) {
  $g.DrawString($text, $font, $brush, (New-Object System.Drawing.RectangleF 0, $top, $ImgW, $height), $center)
}

# Hintergrund mit Lichtern links/rechts (ausserhalb des Quadrats)
$bg = New-Object System.Drawing.Drawing2D.LinearGradientBrush (New-Object System.Drawing.Point 0, 0), (New-Object System.Drawing.Point $ImgW, $ImgH), (C '#0B1220'), (C '#16203A')
$g.FillRectangle($bg, 0, 0, $ImgW, $ImgH)
Glow 600 250 380 '#0A84FF' 80
Glow 80 560 420 '#0A84FF' 55
Glow 1130 80 420 '#7C5CFF' 60
Glow 1080 600 300 '#FF9F0A' 26

# Logo mittig mit weichem Leuchten
$logoImg = [System.Drawing.Image]::FromFile($Logo)
$ls = 230; $lx = ($ImgW - $ls) / 2; $ly = 92
for ($i = 8; $i -ge 1; $i--) {
  $sh = RoundRect ($lx - $i * 3) ($ly + 8 - $i * 3) ($ls + $i * 6) ($ls + $i * 6) (52 + $i * 3)
  $g.FillPath((New-Object System.Drawing.SolidBrush (C '#0A84FF' 9)), $sh)
}
$g.DrawImage($logoImg, $lx, $ly, $ls, $ls)

# Ueberschrift + Untertitel (Breite < 600px, passt ins Quadrat)
$h1 = New-Object System.Drawing.Font 'Segoe UI', 62, ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
Centered 'Du bist eingeladen' $h1 (New-Object System.Drawing.SolidBrush (C '#FFFFFF')) 348 80
$sub = New-Object System.Drawing.Font 'Segoe UI Semibold', 27, ([System.Drawing.FontStyle]::Regular), ([System.Drawing.GraphicsUnit]::Pixel)
$dot = [char]0x00B7
Centered "Ohne App  $dot  Ohne Account" $sub (New-Object System.Drawing.SolidBrush (C '#C7CFE0')) 436 40

# Pille unten mittig
$pillFont = New-Object System.Drawing.Font 'Segoe UI Semibold', 19, ([System.Drawing.FontStyle]::Regular), ([System.Drawing.GraphicsUnit]::Pixel)
$pillText = "EINLADUNG  $dot  GASTZUGANG"
$ps = $g.MeasureString($pillText, $pillFont)
$pw = $ps.Width + 40; $px = ($ImgW - $pw) / 2
$pill = RoundRect $px 500 $pw 42 21
$g.FillPath((New-Object System.Drawing.SolidBrush (C '#FF9F0A' 40)), $pill)
$g.DrawPath((New-Object System.Drawing.Pen (C '#FF9F0A' 110), 1.5), $pill)
Centered $pillText $pillFont (New-Object System.Drawing.SolidBrush (C '#FFB340')) 510 30

# Marke unten rechts (nur im Breitformat sichtbar)
$far = New-Object System.Drawing.StringFormat
$far.Alignment = 'Far'
$brandFont = New-Object System.Drawing.Font 'Segoe UI', 26, ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
$urlFont = New-Object System.Drawing.Font 'Segoe UI', 22, ([System.Drawing.FontStyle]::Regular), ([System.Drawing.GraphicsUnit]::Pixel)
$g.DrawString('beequ.de', $urlFont, (New-Object System.Drawing.SolidBrush (C '#8E9AB5')), (New-Object System.Drawing.RectangleF 0, 568, ($ImgW - 40), 40), $far)
$g.DrawString('BeeQu', $brandFont, (New-Object System.Drawing.SolidBrush (C '#FFFFFF')), (New-Object System.Drawing.RectangleF 0, 564, ($ImgW - 40 - 104), 40), $far)

$g.Dispose()
$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
$ep = New-Object System.Drawing.Imaging.EncoderParameters 1
$ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), ([long]90)
$bmp.Save($Out, $codec, $ep)
$bmp.Dispose(); $logoImg.Dispose()
(Get-Item $Out).Length
