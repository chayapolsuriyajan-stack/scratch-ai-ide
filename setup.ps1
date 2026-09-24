# One-time setup for Scratch AI IDE (Windows, Node 24, git, gh, uv on PATH).
#   powershell -ExecutionPolicy Bypass -File setup.ps1
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$turbowarpCommit = '25c11c6f246de9c6d36b29a61c505cd35f34cb8c'

# 1. TurboWarp scratch-gui, pinned, plus our two-line patch
if (-not (Test-Path "$root\gui")) {
    git clone https://github.com/TurboWarp/scratch-gui "$root\gui"
    git -C "$root\gui" checkout $turbowarpCommit
    git -C "$root\gui" apply "$root\patches\turbowarp-gui.patch"
}

# npm ci's prepublish step downloads the micro:bit hex from packagerdata.turbowarp.org, which can
# stall for a long time. Fetch it from the upstream Scratch mirror (same SHA-256) and skip that step.
Push-Location "$root\gui"
npm ci --no-audit --no-fund --ignore-scripts
$zip = "$env:TEMP\scratch-microbit-1.2.0.hex.zip"
Invoke-WebRequest https://downloads.scratch.mit.edu/microbit/scratch-microbit-1.2.0.hex.zip -OutFile $zip
if ((Get-FileHash $zip -Algorithm SHA256).Hash -ne 'DFD574B709307FE76C44DBB6B0AC8942E7908F4D5C18359FAE25FBDA3C9F4399') { throw 'micro:bit hex checksum mismatch' }
New-Item -ItemType Directory -Force static\microbit, src\generated | Out-Null
Expand-Archive $zip -DestinationPath "$env:TEMP\microbit-hex" -Force
Copy-Item (Get-ChildItem "$env:TEMP\microbit-hex" -Recurse -Filter *.hex | Select-Object -First 1).FullName static\microbit\scratch-microbit-1.2.0.hex
Set-Content -Encoding utf8 src\generated\microbit-hex-url.cjs "module.exports = require('../../static/microbit/scratch-microbit-1.2.0.hex');"
Pop-Location

# 2. goboscript compiler (.gs -> .sb3) and sb2gs decompiler (.sb3 -> .gs)
if (-not (Test-Path "$root\tools\goboscript\goboscript.exe")) {
    New-Item -ItemType Directory -Force "$root\tools" | Out-Null
    gh release download v3.2.1 -R aspizu/goboscript -p goboscript_Windows_x86_64.zip -D "$root\tools" --clobber
    Expand-Archive "$root\tools\goboscript_Windows_x86_64.zip" -DestinationPath "$root\tools\goboscript" -Force
    Remove-Item "$root\tools\goboscript_Windows_x86_64.zip"
}
uv tool install git+https://github.com/aspizu/sb2gs

# 3. MCP server + vanilla scratch-vm used by the compatibility check
npm install --prefix "$root\mcp-server" --no-audit --no-fund
npm install --prefix "$root\tests" --no-audit --no-fund

Write-Host "Done. Start the IDE with:  cd gui; npx webpack-dev-server   then open http://localhost:8601/editor.html"
