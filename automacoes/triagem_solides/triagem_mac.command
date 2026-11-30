#!/bin/bash
cd "$(dirname "$0")" || exit 1
[ -x .venv/bin/python ] || { echo "Rode primeiro instalar_mac.command"; read -r; exit 1; }
[ -f .chave_api ] && export ANTHROPIC_API_KEY="$(cat .chave_api)"
PY=.venv/bin/python
while true; do
  echo; echo "===== Triagem Banco de Talentos - Sólides ====="
  echo " 1 - Diagnóstico (primeira vez)"
  echo " 2 - Teste com 20 candidatos"
  echo " 3 - Coletar e analisar tudo"
  echo " 4 - Coleta assistida (você abre os candidatos)"
  echo " 5 - Reanalisar o que já foi coletado"
  echo " 6 - Analisar pasta de PDFs"
  echo " 7 - Abrir pasta de relatórios"
  echo " 0 - Sair"
  read -r -p "Opção: " OP
  case "$OP" in
    1) $PY triagem.py diagnostico ;;
    2) $PY triagem.py tudo --limite 20 ;;
    3) $PY triagem.py tudo ;;
    4) $PY triagem.py coletar --assistido && $PY triagem.py analisar ;;
    5) $PY triagem.py analisar ;;
    6) read -r -p "Caminho da pasta com os PDFs: " PASTA; $PY triagem.py pdfs "$PASTA" ;;
    7) mkdir -p saida; open saida ;;
    0) exit 0 ;;
  esac
done
