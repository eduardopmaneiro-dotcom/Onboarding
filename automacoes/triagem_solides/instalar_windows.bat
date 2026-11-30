@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
echo ============================================
echo   Instalador - Triagem Banco de Talentos
echo ============================================
echo.

where py >nul 2>nul
if errorlevel 1 (
  echo Python nao encontrado. Instalando Python 3.12 via winget...
  winget install -e --id Python.Python.3.12 --accept-source-agreements --accept-package-agreements
  if errorlevel 1 (
    echo.
    echo Nao consegui instalar o Python automaticamente.
    echo Baixe em https://www.python.org/downloads/ ^(marque "Add python.exe to PATH"^)
    echo e rode este instalador de novo.
    pause
    exit /b 1
  )
  echo.
  echo Python instalado. FECHE esta janela e rode o instalador de novo.
  pause
  exit /b 0
)

echo [1/4] Criando ambiente Python...
if not exist .venv py -3 -m venv .venv || goto erro

echo [2/4] Instalando bibliotecas...
.venv\Scripts\python.exe -m pip install --upgrade pip -q || goto erro
.venv\Scripts\python.exe -m pip install -r requirements.txt -q || goto erro

echo [3/4] Instalando navegador Chromium...
.venv\Scripts\python.exe -m playwright install chromium || goto erro

echo [4/4] Chave da API da Anthropic
if defined ANTHROPIC_API_KEY (
  echo Chave ja configurada.
) else (
  echo Crie em https://console.anthropic.com  ^(Settings ^> API Keys^)
  set /p CHAVE="Cole a chave (sk-ant-...) e ENTER, ou so ENTER para pular: "
)
if defined CHAVE (
  setx ANTHROPIC_API_KEY "%CHAVE%" >nul
  echo Chave salva.
)

echo.
echo Instalacao concluida. Use o arquivo "triagem_windows.bat" para rodar.
pause
exit /b 0

:erro
echo.
echo Ocorreu um erro na instalacao. Copie as mensagens acima e envie ao suporte.
pause
exit /b 1
