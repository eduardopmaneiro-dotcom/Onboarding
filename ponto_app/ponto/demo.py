"""Gera arquivos FICTÍCIOS de exemplo (dez/2025) com inconsistências conhecidas — para testes e demonstração."""
from __future__ import annotations

import csv
from datetime import date, timedelta

DIAS = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"]


def _dez():
    d = date(2025, 12, 1)
    while d.month == 12:
        yield d
        d += timedelta(days=1)


def espelho_ana() -> list[tuple[date, list[str], str]]:
    """Recepcionista 6x1, 08:00–17:00 (1h). Contém várias violações propositais."""
    out = []
    especiais = {
        2: (["08:25", "12:00", "13:00", "17:00"], ""),                    # atraso 25 min
        3: (["08:40", "12:00", "13:00", "17:40"], ""),                    # atraso 40 (compensado no dia)
        4: (["08:00", "12:00", "12:30", "17:00"], ""),                    # intervalo 30 min
        10: (["08:00", "12:00", "13:00", "20:30"], ""),                   # HE 3h30
        11: (["08:00", "12:00", "13:00", "23:00"], ""),                   # HE + interjornada
        12: (["08:00", "12:00", "13:00", "17:00"], ""),                   # interjornada 9h
        13: ([], "FOLGA"),
        15: ([], ""),                                                     # sem registro
        16: ([], "FALTA"),
        17: (["08:00", "12:00", "13:00"], ""),                            # ímpar
        18: (["08:00*", "12:00", "13:00", "17:00"], ""),                  # ajuste sem motivo
        19: (["08:00i", "12:00", "13:00", "17:00"], ""),                  # ajuste com motivo (arquivo de motivos)
        20: ([], "FOLGA"),
        25: (["08:00", "12:00", "13:00", "17:00"], ""),                   # Natal trabalhado
        27: ([], "FOLGA"),
    }
    for d in _dez():
        if d.day in especiais:
            m, oc = especiais[d.day]
        else:
            m, oc = ["08:00", "12:00", "13:00", "17:00"], ""
        out.append((d, m, oc))
    return out


def espelho_bruno() -> list[tuple[date, list[str], str]]:
    """Porteiro 12x36 noturno 19:00–07:00 (1h). Trabalha dias ímpares; dobra no dia 6 e estica no dia 9."""
    out = []
    for d in _dez():
        if d.day % 2 == 1:
            m = ["19:00", "23:00", "00:00", "07:00"]
            if d.day == 9:
                m = ["19:00", "23:00", "00:00", "08:30"]
            out.append((d, m, ""))
        elif d.day == 6:
            out.append((d, ["07:00", "12:00", "13:00", "19:00"], ""))  # plantão extra na folga
        else:
            out.append((d, [], ""))
    return out


def gerar_pdf(caminho: str):
    from reportlab.lib.pagesizes import A4
    from reportlab.pdfgen import canvas

    cv = canvas.Canvas(caminho, pagesize=A4)
    w, h = A4
    pessoas = [
        ("Hotel Copacabana", "ANA PAULA SOUZA", "1001", "Recepção", "Recepcionista", "08:00 12:00 13:00 17:00", espelho_ana()),
        ("Hotel Copacabana", "BRUNO LIMA COSTA", "1002", "Portaria", "Porteiro noturno", "19:00 23:00 00:00 07:00 (12x36)", espelho_bruno()),
    ]
    cols = {"data": 40, "dia": 100, "e1": 135, "s1": 180, "e2": 225, "s2": 270, "normais": 330, "extras": 380, "oc": 430}
    for unidade, nome, mat, setor, cargo, horario, dias in pessoas:
        y = h - 40
        cv.setFont("Helvetica-Bold", 12)
        cv.drawString(40, y, "ESPELHO DE PONTO — 01/12/2025 a 31/12/2025 (DADOS FICTÍCIOS)")
        cv.setFont("Helvetica", 9)
        y -= 18
        cv.drawString(40, y, f"Empresa: {unidade}")
        y -= 13
        cv.drawString(40, y, f"Nome: {nome}")
        cv.drawString(330, y, f"Matrícula: {mat}")
        y -= 13
        cv.drawString(40, y, f"Setor: {setor}")
        cv.drawString(330, y, f"Cargo: {cargo}")
        y -= 13
        cv.drawString(40, y, f"Horário: {horario}")
        y -= 20
        cv.setFont("Helvetica-Bold", 8.5)
        for k, lbl in (("data", "Data"), ("dia", "Dia"), ("e1", "Entrada"), ("s1", "Saída"), ("e2", "Entrada"),
                       ("s2", "Saída"), ("normais", "Normais"), ("extras", "Extras"), ("oc", "Ocorrência")):
            cv.drawString(cols[k], y, lbl)
        cv.setFont("Helvetica", 8.5)
        for d, marcs, oc in dias:
            y -= 12.5
            if y < 50:
                cv.showPage()
                y = h - 40
                cv.setFont("Helvetica", 9)
                cv.drawString(40, y, f"Nome: {nome}")
                cv.drawString(330, y, f"Matrícula: {mat}")
                y -= 16
                cv.setFont("Helvetica-Bold", 8.5)
                for k, lbl in (("data", "Data"), ("dia", "Dia"), ("e1", "Entrada"), ("s1", "Saída"), ("e2", "Entrada"),
                               ("s2", "Saída"), ("normais", "Normais"), ("extras", "Extras"), ("oc", "Ocorrência")):
                    cv.drawString(cols[k], y, lbl)
                cv.setFont("Helvetica", 8.5)
                y -= 12.5
            cv.drawString(cols["data"], y, f"{d:%d/%m/%Y}")
            cv.drawString(cols["dia"], y, DIAS[d.weekday()])
            for k, m in zip(("e1", "s1", "e2", "s2"), marcs):
                cv.drawString(cols[k], y, m)
            if marcs:
                cv.drawString(cols["normais"], y, "08:00")
                cv.drawString(cols["extras"], y, "00:00")
            if oc:
                cv.drawString(cols["oc"], y, oc)
        cv.showPage()
    cv.save()


def gerar_xlsx(caminho: str):
    from openpyxl import Workbook

    wb = Workbook()
    ws = wb.active
    ws.title = "Ponto dez-2025"
    ws.append(["Matrícula", "Nome", "Unidade", "Setor", "Cargo", "Data", "Entrada 1", "Saída 1", "Entrada 2",
               "Saída 2", "Ocorrência"])
    # Carla — 5x2 09:00–18:00, A&B Ipanema: trabalha no Natal e compensa em 29/12; trabalha 3 domingos seguidos
    for d in _dez():
        linha = ["2001", "CARLA MENDES", "Hotel Ipanema", "Alimentos e Bebidas", "Garçonete", d]
        if d.weekday() == 5 or (d.weekday() == 6 and d.day < 14) or d.day == 29:
            oc = "FOLGA COMPENSAÇÃO FERIADO" if d.day == 29 else "FOLGA"
            if d.weekday() == 6 and d.day < 14:
                oc = "DSR"
            ws.append(linha + ["", "", "", "", oc])
        else:
            ws.append(linha + ["09:00", "13:00", "14:00", "18:00", ""])
    # Diego — sem horário cadastrado (gera alerta de escala), com noite
    for d in _dez():
        if d.day > 10:
            break
        ws.append(["2002", "DIEGO ROCHA", "Hotel Ipanema", "Cozinha", "Cozinheiro", d, "15:00", "19:00", "20:00", "00:30", ""])
    wb.save(caminho)


def gerar_motivos(caminho: str):
    with open(caminho, "w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f, delimiter=";")
        w.writerow(["Matrícula", "Data", "Código", "Motivo", "Observação"])
        w.writerow(["1001", "19/12/2025", "01", "Esquecimento de marcação", "Entrada confirmada pela supervisão"])


def gerar_folha(caminho: str):
    with open(caminho, "w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f, delimiter=";")
        w.writerow(["Matrícula", "Nome", "Rubrica", "Descrição", "Referência", "Valor", "Tipo"])
        w.writerow(["1001", "ANA PAULA SOUZA", "001", "Salário base", "30", "2.640,00", "P"])
        w.writerow(["1001", "ANA PAULA SOUZA", "150", "Hora extra 50%", "2,00", "36,00", "P"])
        w.writerow(["1002", "BRUNO LIMA COSTA", "001", "Salário base", "30", "2.200,00", "P"])
        w.writerow(["1002", "BRUNO LIMA COSTA", "160", "Adicional noturno 20%", "105,00", "210,00", "P"])
        w.writerow(["2001", "CARLA MENDES", "001", "Salário base", "30", "2.420,00", "P"])


def gerar_cadastro(caminho: str):
    with open(caminho, "w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f, delimiter=";")
        w.writerow(["Matrícula", "Nome", "Unidade", "Setor", "Cargo", "Escala", "Entrada", "Saída", "Intervalo", "Horas mensais"])
        w.writerow(["2001", "CARLA MENDES", "Hotel Ipanema", "Alimentos e Bebidas", "Garçonete", "5x2", "09:00", "18:00", "60", "220"])
