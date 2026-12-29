$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$dir = Join-Path $PSScriptRoot '.data/render-tools'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
function Download-Verified($name, $url, $digest) {
    $dest = Join-Path $dir $name
    if ((Test-Path -LiteralPath $dest) -and (Get-FileHash -LiteralPath $dest).Hash -eq $digest) {return}
    & curl.exe -fL --retry 2 --max-time 900 $url -o "$dest.part"
    if ($LASTEXITCODE -ne 0 -or (Get-FileHash -LiteralPath "$dest.part").Hash -ne $digest) {throw "Download or checksum failed: $name"}
    Move-Item -LiteralPath "$dest.part" -Destination $dest -Force
}
& npm.cmd install --prefix $dir --ignore-scripts --no-audit --no-fund --save-exact '@ffmpeg-installer/win32-x64@4.1.0' '@ffprobe-installer/win32-x64@5.1.0'
if ($LASTEXITCODE -ne 0) { throw 'FFmpeg installation failed' }
Download-Verified 'whisper.zip' 'https://github.com/ggml-org/whisper.cpp/releases/download/v1.8.2/whisper-bin-x64.zip' 'B1514EBC099765E39FA37EB780B92A140A94C86BB0B3B3D98226B38825979732'
Expand-Archive -LiteralPath "$dir/whisper.zip" -DestinationPath "$dir/whisper" -Force
Download-Verified 'ggml-base-q5_1.bin' 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base-q5_1.bin' '422F1AE452ADE6F30A004D7E5C6A43195E4433BC370BF23FAC9CC591F01A8898'
Download-Verified 'ggml-silero-v5.1.2.bin' 'https://huggingface.co/ggml-org/whisper-vad/resolve/e5614ed76a5dd4b03fad5068c89efcd2617a9d1e/ggml-silero-v5.1.2.bin' '29940D98D42B91FBD05CE489F3ECF7C72F0A42F027E4875919A28FB4C04EA2CF'
Write-Host 'FFmpeg, ffprobe, whisper.cpp and Silero VAD installed.'
