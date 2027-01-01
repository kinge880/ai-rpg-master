# Instala a voz local do narrador dentro de voice-server, sem mexer no Python do computador.
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$python = Join-Path $here '.venv\Scripts\python.exe'
$marker = Join-Path $here '.venv\instalada.txt'

function Invoke-Step($what, [scriptblock]$run) {
  Write-Host ''
  Write-Host "== $what"
  & $run
  if ($LASTEXITCODE -ne 0) { throw "Falhou em: $what" }
}

try {
  if (-not (Get-Command nvidia-smi -ErrorAction SilentlyContinue)) {
    throw 'Nenhuma placa NVIDIA encontrada. A voz local precisa de uma. O jogo continua funcionando com as outras vozes.'
  }
  $env:UV_INSTALL_DIR = Join-Path $here '.uv'
  $env:UV_NO_MODIFY_PATH = '1'
  $uv = Join-Path $env:UV_INSTALL_DIR 'uv.exe'
  if (-not (Test-Path $uv)) {
    Write-Host '== Baixando o instalador de Python (uv)'
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Invoke-RestMethod 'https://astral.sh/uv/install.ps1' | Invoke-Expression
  }
  if (Test-Path $marker) { Remove-Item $marker }
  if (-not (Test-Path $python)) {
    Invoke-Step 'Preparando o Python' { & $uv venv --python 3.12 (Join-Path $here '.venv') }
  }
  Invoke-Step 'Instalando os programas de voz (cerca de 3 GB)' {
    & $uv pip install --python $python --torch-backend=auto -r (Join-Path $here 'requirements.txt')
  }
  $sample = Join-Path $here 'teste.wav'
  Invoke-Step 'Baixando a voz (cerca de 4,5 GB) e gravando um teste' { & $python (Join-Path $here 'server.py') --testar $sample }
  Set-Content -Path $marker -Value 'ok'
  Write-Host ''
  Write-Host 'Pronto! Ouca o teste e depois abra INICIAR_SERVIDOR.bat. O jogo passa a usar o Cronista das Sombras.'
  Start-Process $sample
} catch {
  Write-Host ''
  Write-Host "ERRO: $($_.Exception.Message)" -ForegroundColor Red
  Write-Host 'Copie as ultimas linhas desta janela e mande no projeto.'
  exit 1
}
