@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist .venv\Scripts\python.exe (
  echo Rode primeiro o instalar_windows.bat
  pause
  exit /b 1
)
:menu
echo.
echo ===== Triagem Banco de Talentos - Solides =====
echo  1 - Diagnostico (primeira vez: confere se a tela foi reconhecida)
echo  2 - Teste com 20 candidatos
echo  3 - Coletar e analisar tudo
echo  4 - Coleta assistida (voce abre os candidatos)
echo  5 - Reanalisar o que ja foi coletado
echo  6 - Analisar pasta de PDFs
echo  7 - Abrir pasta de relatorios
echo  0 - Sair
set /p OP="Opcao: "
if "%OP%"=="1" .venv\Scripts\python.exe triagem.py diagnostico
if "%OP%"=="2" .venv\Scripts\python.exe triagem.py tudo --limite 20
if "%OP%"=="3" .venv\Scripts\python.exe triagem.py tudo
if "%OP%"=="4" (.venv\Scripts\python.exe triagem.py coletar --assistido && .venv\Scripts\python.exe triagem.py analisar)
if "%OP%"=="5" .venv\Scripts\python.exe triagem.py analisar
if "%OP%"=="6" (
  set /p PASTA="Caminho da pasta com os PDFs: "
  call .venv\Scripts\python.exe triagem.py pdfs "%%PASTA%%"
)
if "%OP%"=="7" (if not exist saida mkdir saida) & start "" saida
if "%OP%"=="0" exit /b 0
goto menu
