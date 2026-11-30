"""Gera o Excel da triagem."""
from __future__ import annotations

import re
from datetime import datetime
from pathlib import Path
from statistics import median

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation

from config_vagas import VAGAS

COR = {"Apto": "C6EFCE", "Potencial": "FFEB9C", "Não indicado": "F2F2F2"}
CAB = PatternFill("solid", fgColor="1F3864")

COLUNAS_VAGA = [
    ("Classificação", 13), ("Nota", 7), ("Nome", 28), ("Telefone", 16), ("E-mail", 26),
    ("Cidade/Bairro", 20), ("Pretensão (R$)", 13), ("Pretensão (texto)", 18),
    ("Meses na função", 10), ("Meses equivalentes", 11), ("Curso", 28),
    ("Inglês", 13), ("Espanhol", 13), ("Estabilidade", 13), ("Detalhe estabilidade", 40),
    ("Pontos fortes", 45), ("Alertas", 45), ("Outras vagas aptas", 30),
    ("Observações", 40), ("Link / origem", 30), ("Decisão RH", 14), ("Comentário RH", 30),
]


def _aba(nome: str) -> str:
    return re.sub(r"[\\/*?:\[\]]", "-", nome)[:31]


def _cabecalho(ws, colunas):
    for i, (titulo, larg) in enumerate(colunas, 1):
        c = ws.cell(row=1, column=i, value=titulo)
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = CAB
        c.alignment = Alignment(wrap_text=True, vertical="center")
        ws.column_dimensions[get_column_letter(i)].width = larg
    ws.freeze_panes = "D2"
    ws.row_dimensions[1].height = 32


def gerar_excel(resultados: list[dict], erros: list[dict], destino: Path, modo: str) -> Path:
    wb = Workbook()
    resumo = wb.active
    resumo.title = "Resumo"

    # ---- abas por vaga ----------------------------------------------------
    linhas_resumo = []
    for cod, vaga in VAGAS.items():
        ws = wb.create_sheet(_aba(vaga["titulo"]))
        _cabecalho(ws, COLUNAS_VAGA)
        dv = DataValidation(type="list", formula1='"Chamar,Banco,Descartar"', allow_blank=True)
        ws.add_data_validation(dv)
        linhas = []
        for r in resultados:
            av = next(v for v in r["avaliacao"]["vagas"] if v["vaga"] == cod)
            if av["classe"] == "Não indicado":
                continue
            linhas.append((r, av))
        linhas.sort(key=lambda x: (x[1]["classe"] != "Apto", -x[1]["nota"]))

        for n, (r, av) in enumerate(linhas, 2):
            p, est = r["perfil"], r["avaliacao"]["estabilidade"]
            outras = [v["titulo"] for v in r["avaliacao"]["vagas"]
                      if v["classe"] == "Apto" and v["vaga"] != cod]
            valores = [
                av["classe"], av["nota"], p.get("nome") or r["registro"]["nome"],
                p.get("telefone"), p.get("email"), p.get("cidade_bairro"),
                p.get("pretensao_salarial"), p.get("pretensao_texto"),
                av["meses_diretos"], av["meses_equivalentes"], av["curso"] or "",
                p.get("idiomas", {}).get("ingles"), p.get("idiomas", {}).get("espanhol"),
                est["status"], est["detalhe"], av["motivos"], av["alertas"],
                ", ".join(outras[:4]), p.get("observacoes"),
                r["registro"].get("link") or r["registro"]["fonte"], "", "",
            ]
            for col, v in enumerate(valores, 1):
                c = ws.cell(row=n, column=col, value=v)
                c.alignment = Alignment(wrap_text=col > 14, vertical="top")
            ws.cell(row=n, column=1).fill = PatternFill("solid", fgColor=COR[av["classe"]])
            ws.cell(row=n, column=7).number_format = "#,##0"
            dv.add(ws.cell(row=n, column=21))
        ws.auto_filter.ref = f"A1:{get_column_letter(len(COLUNAS_VAGA))}{max(len(linhas) + 1, 2)}"

        aptos = [x for x in linhas if x[1]["classe"] == "Apto"]
        pret = [x[0]["perfil"].get("pretensao_salarial") for x in aptos
                if x[0]["perfil"].get("pretensao_salarial")]
        linhas_resumo.append((vaga["titulo"], len(aptos), len(linhas) - len(aptos),
                              median(pret) if pret else None, len(pret),
                              "%s – %s" % vaga["faixa_salarial"] if vaga["faixa_salarial"] else "não definida"))

    # ---- resumo -----------------------------------------------------------
    resumo["A1"] = "Triagem do Banco de Talentos — Sólides"
    resumo["A1"].font = Font(bold=True, size=14)
    resumo["A2"] = (f"Gerado em {datetime.now():%d/%m/%Y %H:%M} · {len(resultados)} candidatos "
                    f"analisados · {len(erros)} com erro · extração: {modo}")
    resumo["A3"] = ("Triagem automática é apoio à decisão: toda contratação/descarte deve ter "
                    "revisão humana (coluna 'Decisão RH').")
    resumo["A3"].font = Font(italic=True, color="7F7F7F")
    cols = [("Vaga", 28), ("Aptos", 8), ("Potenciais", 11), ("Pretensão mediana aptos (R$)", 18),
            ("Aptos c/ pretensão informada", 16), ("Faixa salarial configurada", 22)]
    for i, (t, w) in enumerate(cols, 1):
        c = resumo.cell(row=5, column=i, value=t)
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = CAB
        c.alignment = Alignment(wrap_text=True)
        resumo.column_dimensions[get_column_letter(i)].width = w
    for n, linha in enumerate(linhas_resumo, 6):
        for i, v in enumerate(linha, 1):
            c = resumo.cell(row=n, column=i, value=v)
            if i == 4:
                c.number_format = "#,##0"

    # ---- todos os candidatos ---------------------------------------------
    ws = wb.create_sheet("Todos os candidatos")
    cols = [("Nome", 28), ("Melhor encaixe", 24), ("Classificação", 13), ("Nota", 7),
            ("Vagas aptas", 40), ("Vagas potenciais", 40), ("Pretensão (R$)", 13),
            ("Estabilidade", 13), ("Inglês", 12), ("Espanhol", 12), ("Nº experiências", 10),
            ("Fonte", 10), ("Link / origem", 30)]
    _cabecalho(ws, cols)
    ws.freeze_panes = "B2"
    for n, r in enumerate(sorted(resultados, key=lambda x: -x["avaliacao"]["vagas"][0]["nota"]), 2):
        p, vs = r["perfil"], r["avaliacao"]["vagas"]
        melhor = vs[0]
        valores = [p.get("nome") or r["registro"]["nome"], melhor["titulo"], melhor["classe"],
                   melhor["nota"],
                   ", ".join(v["titulo"] for v in vs if v["classe"] == "Apto"),
                   ", ".join(v["titulo"] for v in vs if v["classe"] == "Potencial"),
                   p.get("pretensao_salarial"), r["avaliacao"]["estabilidade"]["status"],
                   p.get("idiomas", {}).get("ingles"), p.get("idiomas", {}).get("espanhol"),
                   len(p.get("experiencias", [])), r["registro"]["fonte"],
                   r["registro"].get("link") or ""]
        for col, v in enumerate(valores, 1):
            ws.cell(row=n, column=col, value=v)
        ws.cell(row=n, column=3).fill = PatternFill("solid", fgColor=COR[melhor["classe"]])
        ws.cell(row=n, column=7).number_format = "#,##0"
    ws.auto_filter.ref = f"A1:M{len(resultados) + 1}"

    if erros:
        ws = wb.create_sheet("Erros")
        _cabecalho(ws, [("Registro", 30), ("Fonte", 10), ("Erro", 80)])
        for n, e in enumerate(erros, 2):
            ws.cell(row=n, column=1, value=e["id"])
            ws.cell(row=n, column=2, value=e["fonte"])
            ws.cell(row=n, column=3, value=e["erro"])

    destino.parent.mkdir(parents=True, exist_ok=True)
    wb.save(destino)
    return destino
