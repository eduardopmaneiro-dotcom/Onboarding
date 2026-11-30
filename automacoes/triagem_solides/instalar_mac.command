#!/bin/bash
cd "$(dirname "$0")" || exit 1
echo "=== Instalador - Triagem Banco de Talentos ==="
if ! command -v python3 >/dev/null 2>&1; then
  echo "Python 3 não encontrado. Instale em https://www.python.org/downloads/ e rode de novo."
  read -r -p "ENTER para sair"; exit 1
fi
set -e
echo "[1/4] Criando ambiente Python..."
[ -d .venv ] || python3 -m venv .venv
echo "[2/4] Instalando bibliotecas..."
.venv/bin/python -m pip install --upgrade pip -q
.venv/bin/python -m pip install -r requirements.txt -q
echo "[3/4] Instalando navegador Chromium..."
.venv/bin/python -m playwright install chromium
echo "[4/4] Chave da API da Anthropic (https://console.anthropic.com > API Keys)"
if [ -f .chave_api ]; then
  echo "Chave já configurada."
else
  read -r -p "Cole a chave (sk-ant-...) e ENTER, ou só ENTER para pular: " CHAVE
  if [ -n "$CHAVE" ]; then printf '%s' "$CHAVE" > .chave_api; chmod 600 .chave_api; echo "Chave salva."; fi
fi
chmod +x triagem_mac.command
echo; echo "Instalação concluída. Use 'triagem_mac.command' para rodar."
read -r -p "ENTER para fechar"
