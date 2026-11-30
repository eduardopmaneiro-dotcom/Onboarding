"""
Triagem do Banco de Talentos do Sólides para vagas de hotelaria.

Uso:
  python triagem.py diagnostico            # abre o Sólides e mostra o que foi reconhecido na tela
  python triagem.py coletar                # coleta automática (cai no modo assistido se precisar)
  python triagem.py coletar --assistido    # você navega, o script grava cada perfil aberto
  python triagem.py analisar               # estrutura + pontua + gera Excel
  python triagem.py pdfs PASTA             # analisa currículos PDF exportados (sem navegador)
  python triagem.py tudo                   # coletar + analisar

Opções de análise:
  --sem-ia      usa o extrator heurístico (sem custo, qualidade menor)
  --limite N    analisa só os N primeiros candidatos (teste)
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from pathlib import Path

AQUI = Path(__file__).resolve().parent
sys.path.insert(0, str(AQUI))

from avaliar import avaliar_candidato  # noqa: E402
from coletar_solides import (URL_PADRAO, Coletor, montar_registros,  # noqa: E402
                             registros_de_pdfs)
from extrair_perfil import ExtratorClaude, extrair_heuristico  # noqa: E402
from relatorio import gerar_excel  # noqa: E402

DADOS = AQUI / "dados"


def analisar(registros: list[dict], sem_ia: bool, limite: int | None, paralelo: int) -> Path:
    if limite:
        registros = registros[:limite]
    if not registros:
        sys.exit("Nenhum candidato encontrado. Rode 'coletar' (ou 'pdfs PASTA') antes.")

    usar_ia = not sem_ia
    if usar_ia and not (os.environ.get("ANTHROPIC_API_KEY") or os.environ.get("ANTHROPIC_AUTH_TOKEN")):
        print("!! ANTHROPIC_API_KEY não definida — usando extrator heurístico (menos preciso).")
        usar_ia = False
    extrator = ExtratorClaude(DADOS / "cache_extracao") if usar_ia else None
    modo = f"Claude ({extrator.modelo})" if extrator else "heurística (sem IA)"
    print(f">> Analisando {len(registros)} candidatos · extração: {modo}")

    def processar(reg):
        perfil = extrator.extrair(reg["texto"]) if extrator else extrair_heuristico(reg["texto"])
        if reg.get("nome") and (not extrator or not perfil.get("nome")):
            perfil["nome"] = reg["nome"]
        return {"registro": {k: reg[k] for k in ("id", "nome", "link", "fonte")},
                "perfil": perfil, "avaliacao": avaliar_candidato(perfil)}

    resultados, erros = [], []
    with ThreadPoolExecutor(max_workers=paralelo if extrator else 1) as ex:
        futuros = {ex.submit(processar, r): r for r in registros}
        for i, f in enumerate(as_completed(futuros), 1):
            reg = futuros[f]
            try:
                resultados.append(f.result())
            except Exception as e:
                erros.append({"id": reg["id"], "fonte": reg["fonte"],
                              "erro": f"{type(e).__name__}: {e}"})
            if i % 10 == 0 or i == len(registros):
                print(f"   {i}/{len(registros)}")

    (DADOS / "resultados.json").write_text(
        json.dumps(resultados, ensure_ascii=False, indent=1, default=str), encoding="utf-8")
    destino = AQUI / "saida" / f"triagem_{datetime.now():%Y%m%d_%H%M}.xlsx"
    gerar_excel(resultados, erros, destino, modo)

    aptos = sum(1 for r in resultados if r["avaliacao"]["vagas"][0]["classe"] == "Apto")
    print(f"\n>> {len(resultados)} analisados · {aptos} aptos para pelo menos uma vaga · "
          f"{len(erros)} erros")
    print(f">> Relatório: {destino}")
    return destino


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("comando", choices=["diagnostico", "coletar", "analisar", "pdfs", "tudo"])
    ap.add_argument("pasta", nargs="?", help="pasta com PDFs (comando pdfs)")
    ap.add_argument("--url", default=URL_PADRAO)
    ap.add_argument("--assistido", action="store_true")
    ap.add_argument("--max-paginas", type=int, default=50)
    ap.add_argument("--max-candidatos", type=int, default=2000)
    ap.add_argument("--sem-ia", action="store_true")
    ap.add_argument("--limite", type=int)
    ap.add_argument("--paralelo", type=int, default=4)
    a = ap.parse_args()

    if a.comando == "diagnostico":
        Coletor(DADOS, a.url).diagnostico()
    elif a.comando in ("coletar", "tudo"):
        Coletor(DADOS, a.url).coletar(a.max_paginas, a.max_candidatos, a.assistido)
        if a.comando == "tudo":
            analisar(montar_registros(DADOS), a.sem_ia, a.limite, a.paralelo)
    elif a.comando == "analisar":
        analisar(montar_registros(DADOS), a.sem_ia, a.limite, a.paralelo)
    elif a.comando == "pdfs":
        if not a.pasta:
            sys.exit("Informe a pasta: python triagem.py pdfs CAMINHO")
        analisar(registros_de_pdfs(Path(a.pasta)), a.sem_ia, a.limite, a.paralelo)


if __name__ == "__main__":
    main()
