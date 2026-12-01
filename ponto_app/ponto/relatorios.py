"""Geração de evidências (PDF) e relatórios (Excel / ZIP por setor)."""
from __future__ import annotations

import io
import zipfile
from collections import defaultdict
from datetime import date

from django.utils import timezone
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from .engine import DIAS_SEMANA, min_para_hhmm
from .models import BASE_LEGAL, CompensacaoFeriado, Inconsistencia
from .processamento import resumo

ESTILOS = getSampleStyleSheet()
P = ParagraphStyle("p", parent=ESTILOS["BodyText"], fontSize=8.5, leading=11)
P_PEQ = ParagraphStyle("pp", parent=P, fontSize=7, leading=9)
H1 = ParagraphStyle("h1", parent=ESTILOS["Heading1"], fontSize=14, spaceAfter=4)
H2 = ParagraphStyle("h2", parent=ESTILOS["Heading2"], fontSize=11, spaceBefore=8, spaceAfter=4)


def _esc(s) -> str:
    return (str(s or "")).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


# ───────────────────────── PDF de evidência ─────────────────────────

def _bloco_inconsistencia(inc: Inconsistencia) -> list:
    c = inc.colaborador
    destaque = set(inc.dias_destaque or [])
    els = [
        Paragraph(f"Evidência de inconsistência — {_esc(inc.get_tipo_display())}", H1),
        Table([
            ["Colaborador", f"{c.nome} (matrícula {c.matricula})", "Competência", f"{inc.competencia:%m/%Y}"],
            ["Unidade / setor", f"{c.unidade or '—'} / {c.setor.nome if c.setor else '—'}", "Escala", c.get_escala_display()],
            ["Período", f"{inc.data_inicio:%d/%m/%Y} a {inc.data_fim:%d/%m/%Y}", "Status", inc.get_status_display()],
        ], colWidths=[30 * mm, 120 * mm, 25 * mm, 50 * mm], style=TableStyle([
            ("FONTSIZE", (0, 0), (-1, -1), 8.5), ("BACKGROUND", (0, 0), (0, -1), colors.HexColor("#eef2f7")),
            ("BACKGROUND", (2, 0), (2, -1), colors.HexColor("#eef2f7")), ("GRID", (0, 0), (-1, -1), 0.3, colors.grey),
        ])),
        Spacer(1, 4),
        Paragraph(f"<b>Constatação:</b> {_esc(inc.descricao)}", P),
        Paragraph(f"<b>Base legal / regra:</b> {_esc(BASE_LEGAL.get(inc.tipo, ''))}", P),
    ]
    if inc.tratativa:
        quem = ""
        if inc.tratado_em:
            quem = f" — {_esc(inc.tratado_por or '')} em {timezone.localtime(inc.tratado_em):%d/%m/%Y %H:%M}"
        els.append(Paragraph(f"<b>Tratativa:</b> {_esc(inc.tratativa)}{quem}", P))

    dias = list(inc.dias.select_related("importacao").order_by("data"))
    els.append(Paragraph("Dias analisados (linhas em vermelho violam a regra)", H2))
    cab = ["Data", "Dia", "Marcações (* ajustada)", "Ocorrência", "Tipo", "Trab.", "Prev.", "HE", "Atraso",
           "Interv.", "Interjor.", "Origem"]
    linhas = [cab]
    for d in dias:
        o = d.origem or {}
        ref = f"p.{o['pagina']}" if o.get("pagina") else (f"{o.get('planilha', '')} L{o.get('linha', '')}" if o.get("linha") else "manual")
        linhas.append([
            f"{d.data:%d/%m/%Y}", DIAS_SEMANA[d.data.weekday()], Paragraph(_esc(d.marcacoes_texto), P_PEQ),
            Paragraph(_esc(d.ocorrencia or d.get_tipo_dia_display()), P_PEQ), d.get_tipo_dia_display()[:14],
            min_para_hhmm(d.trabalhado_min), min_para_hhmm(d.previsto_min), min_para_hhmm(d.he_min + d.he_folga_min),
            min_para_hhmm(d.atraso_min), "—" if d.intervalo_min is None else f"{d.intervalo_min}m",
            min_para_hhmm(d.interjornada_min), ref,
        ])
    t = Table(linhas, repeatRows=1, colWidths=[20 * mm, 9 * mm, 45 * mm, 42 * mm, 26 * mm, 13 * mm, 13 * mm,
                                               13 * mm, 13 * mm, 13 * mm, 15 * mm, 25 * mm])
    st = [("FONTSIZE", (0, 0), (-1, -1), 7.5), ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1f3b57")),
          ("TEXTCOLOR", (0, 0), (-1, 0), colors.white), ("GRID", (0, 0), (-1, -1), 0.25, colors.grey),
          ("VALIGN", (0, 0), (-1, -1), "MIDDLE")]
    for i, d in enumerate(dias, start=1):
        if d.data.isoformat() in destaque:
            st.append(("BACKGROUND", (0, i), (-1, i), colors.HexColor("#fde2e2")))
            st.append(("TEXTCOLOR", (0, i), (1, i), colors.HexColor("#a40000")))
    t.setStyle(TableStyle(st))
    els.append(t)

    # Cadeia de custódia
    imps = {}
    for d in dias:
        if d.importacao_id and d.importacao_id not in imps:
            imps[d.importacao_id] = d.importacao
    if imps:
        els.append(Paragraph("Origem dos dados (cadeia de custódia)", H2))
        linhas = [["Arquivo importado", "Importado em", "SHA-256 do arquivo original"]]
        for imp in imps.values():
            linhas.append([Paragraph(_esc(imp.nome_original), P_PEQ), f"{timezone.localtime(imp.criado_em):%d/%m/%Y %H:%M}",
                           Paragraph(imp.sha256, P_PEQ)])
        els.append(Table(linhas, colWidths=[80 * mm, 30 * mm, 150 * mm], style=TableStyle([
            ("FONTSIZE", (0, 0), (-1, -1), 7.5), ("GRID", (0, 0), (-1, -1), 0.25, colors.grey),
            ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#eef2f7"))])))
    planilha = [d for d in dias if (d.origem or {}).get("linha")]
    if planilha:
        els.append(Paragraph("Extrato literal das linhas da planilha original", H2))
        linhas = [["Aba", "Linha", "Conteúdo original"]]
        for d in planilha:
            o = d.origem
            linhas.append([o.get("planilha", ""), o.get("linha", ""), Paragraph(_esc(o.get("texto", "")), P_PEQ)])
        els.append(Table(linhas, colWidths=[30 * mm, 15 * mm, 215 * mm], style=TableStyle([
            ("FONTSIZE", (0, 0), (-1, -1), 7.5), ("GRID", (0, 0), (-1, -1), 0.25, colors.grey),
            ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#eef2f7"))])))
    if any((d.origem or {}).get("pagina") for d in dias):
        els.append(Spacer(1, 4))
        els.append(Paragraph("As páginas originais da folha de ponto seguem anexas, com as linhas analisadas "
                             "destacadas (amarelo = contexto, vermelho = dia que viola a regra).", P))
    return els


def _paginas_originais(incs: list[Inconsistencia]):
    """Devolve páginas do PDF original com destaques (pypdf PageObject)."""
    from pypdf import PdfReader
    from reportlab.pdfgen import canvas

    por_pagina = defaultdict(lambda: {"ctx": [], "viol": []})
    imps = {}
    for inc in incs:
        destaque = set(inc.dias_destaque or [])
        for d in inc.dias.select_related("importacao"):
            o = d.origem or {}
            if not (o.get("pagina") and d.importacao and d.importacao.is_pdf):
                continue
            imps[d.importacao_id] = d.importacao
            chave = (d.importacao_id, o["pagina"])
            alvo = "viol" if d.data.isoformat() in destaque else "ctx"
            por_pagina[chave][alvo].append(o.get("bbox"))
    paginas = []
    for (imp_id, pnum) in sorted(por_pagina):
        imp = imps[imp_id]
        try:
            reader = PdfReader(imp.arquivo.path)
            page = reader.pages[pnum - 1]
        except Exception:  # arquivo removido/corrompido
            continue
        w, h = float(page.mediabox.width), float(page.mediabox.height)
        buf = io.BytesIO()
        cv = canvas.Canvas(buf, pagesize=(w, h))
        for alvo, cor in (("ctx", (1, 0.9, 0.2)), ("viol", (1, 0.15, 0.15))):
            for bbox in por_pagina[(imp_id, pnum)][alvo]:
                if not bbox:
                    continue
                x0, top, x1, bottom = bbox
                cv.setFillColorRGB(*cor, alpha=0.28)
                cv.setStrokeColorRGB(*cor, alpha=0.9)
                cv.rect(x0 - 2, h - bottom - 2, (x1 - x0) + 4, (bottom - top) + 4, fill=1, stroke=1)
        cv.setFillColorRGB(0.4, 0, 0)
        cv.setFont("Helvetica", 7)
        cv.drawString(10, 8, f"Anexo — {imp.nome_original} — página {pnum} — SHA-256 {imp.sha256[:16]}…")
        cv.save()
        buf.seek(0)
        overlay = PdfReader(buf).pages[0]
        page.merge_page(overlay)
        paginas.append(page)
    return paginas


def _montar_pdf(elementos: list, incs: list[Inconsistencia]) -> bytes:
    from pypdf import PdfReader, PdfWriter

    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=landscape(A4), leftMargin=12 * mm, rightMargin=12 * mm,
                            topMargin=10 * mm, bottomMargin=10 * mm,
                            title="Evidências — auditoria de ponto")

    def rodape(cv, doc_):
        cv.setFont("Helvetica", 7)
        cv.setFillColor(colors.grey)
        cv.drawString(12 * mm, 6 * mm, f"Auditoria de ponto — gerado em {timezone.localtime():%d/%m/%Y %H:%M} — "
                                       "documento interno, contém dados pessoais (LGPD)")
        cv.drawRightString(landscape(A4)[0] - 12 * mm, 6 * mm, f"pág. {doc_.page}")

    doc.build(elementos, onFirstPage=rodape, onLaterPages=rodape)
    writer = PdfWriter()
    buf.seek(0)
    for p in PdfReader(buf).pages:
        writer.add_page(p)
    for p in _paginas_originais(incs):
        writer.add_page(p)
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()


def pdf_evidencia(inc: Inconsistencia) -> bytes:
    return _montar_pdf(_bloco_inconsistencia(inc), [inc])


def pdf_dossie(incs: list[Inconsistencia], titulo: str) -> bytes:
    from reportlab.platypus import PageBreak

    els = [Paragraph(_esc(titulo), H1),
           Paragraph(f"{len(incs)} apontamento(s). Gerado em {timezone.localtime():%d/%m/%Y %H:%M}.", P), Spacer(1, 6)]
    resumo_tab = [["Colaborador", "Tipo", "Período", "Qtde", "Status"]]
    for i in incs:
        resumo_tab.append([Paragraph(_esc(i.colaborador.nome), P_PEQ), Paragraph(_esc(i.get_tipo_display()), P_PEQ),
                           f"{i.data_inicio:%d/%m}–{i.data_fim:%d/%m/%Y}", _qtd(i), i.get_status_display()])
    els.append(Table(resumo_tab, repeatRows=1, colWidths=[70 * mm, 80 * mm, 40 * mm, 25 * mm, 30 * mm],
                     style=TableStyle([("FONTSIZE", (0, 0), (-1, -1), 7.5), ("GRID", (0, 0), (-1, -1), 0.25, colors.grey),
                                       ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1f3b57")),
                                       ("TEXTCOLOR", (0, 0), (-1, 0), colors.white)])))
    for i in incs:
        els.append(PageBreak())
        els += _bloco_inconsistencia(i)
    return _montar_pdf(els, incs)


def _qtd(inc) -> str:
    if inc.tipo in ("DIAS_CONSECUTIVOS",):
        return f"{inc.quantidade} dias"
    if inc.tipo == "DOMINGOS_CONSECUTIVOS":
        return f"{inc.quantidade} dom."
    if inc.tipo in ("FALTA_CONFIRMAR", "SEM_REGISTRO", "ESCALA_NAO_CADASTRADA"):
        return "1 dia" if inc.tipo != "ESCALA_NAO_CADASTRADA" else "—"
    if inc.tipo in ("MARCACAO_INCOMPLETA", "AJUSTE_SEM_MOTIVO"):
        return f"{inc.quantidade} marc."
    return min_para_hhmm(inc.quantidade)


# ───────────────────────── Excel ─────────────────────────

CAB = Font(bold=True, color="FFFFFF")
CAB_FILL = PatternFill("solid", fgColor="1F3B57")
VERM = PatternFill("solid", fgColor="FDE2E2")


def _aba(wb, titulo, cabecalho, linhas, larguras=None):
    ws = wb.create_sheet(titulo[:31])
    ws.append(cabecalho)
    for c in ws[1]:
        c.font, c.fill = CAB, CAB_FILL
        c.alignment = Alignment(wrap_text=True, vertical="center")
    for l in linhas:
        ws.append(l)
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = ws.dimensions
    for i, _ in enumerate(cabecalho, start=1):
        ws.column_dimensions[get_column_letter(i)].width = (larguras or {}).get(i, 16)
    return ws


def excel_apontamentos(incs: list[Inconsistencia], competencia: date, compensacoes, url_base="") -> bytes:
    wb = Workbook()
    wb.remove(wb.active)
    por_colab = defaultdict(lambda: defaultdict(int))
    tipos = [t for t, _ in Inconsistencia._meta.get_field("tipo").choices]
    for i in incs:
        por_colab[i.colaborador][i.tipo] += 1
    _aba(wb, "Resumo", ["Unidade", "Setor", "Matrícula", "Colaborador"] + [dict(Inconsistencia._meta.get_field("tipo").choices)[t] for t in tipos] + ["Total"],
         [[str(c.unidade or ""), c.setor.nome if c.setor else "", c.matricula, c.nome] + [v.get(t, 0) for t in tipos] + [sum(v.values())]
          for c, v in sorted(por_colab.items(), key=lambda x: (str(x[0].unidade), x[0].setor.nome if x[0].setor else "", x[0].nome))],
         {4: 34})
    linhas = []
    for i in incs:
        c = i.colaborador
        linhas.append([str(c.unidade or ""), c.setor.nome if c.setor else "", c.matricula, c.nome, i.get_tipo_display(),
                       i.data_inicio, i.data_fim, _qtd(i), ", ".join(x[8:10] + "/" + x[5:7] for x in i.dias_destaque),
                       i.descricao, BASE_LEGAL.get(i.tipo, ""), i.get_status_display(), i.tratativa,
                       f"{url_base}/inconsistencias/{i.pk}/evidencia.pdf" if url_base else f"evidencias/{_nome_evid(i)}"])
    ws = _aba(wb, "Apontamentos", ["Unidade", "Setor", "Matrícula", "Colaborador", "Inconsistência", "Início", "Fim", "Quantidade",
                                   "Dias que violam", "Descrição / evidência", "Base legal", "Status", "Tratativa", "Arquivo de evidência"],
              linhas, {4: 30, 5: 30, 9: 22, 10: 80, 11: 50, 13: 30, 14: 40})
    for row in ws.iter_rows(min_row=2):
        row[5].number_format = row[6].number_format = "DD/MM/YYYY"
        row[9].alignment = Alignment(wrap_text=True, vertical="top")
    pend = [i for i in incs if i.requer_gestor and i.status == "ABERTA"]
    _aba(wb, "Confirmar com gestor", ["Unidade", "Setor", "Matrícula", "Colaborador", "Data", "Situação", "Sugestão do sistema",
                                      "Classificação do gestor (falta injust./atestado/folga/compensação/férias/trabalhou)",
                                      "Horários (se trabalhou)", "Observação"],
         [[str(i.colaborador.unidade or ""), i.colaborador.setor.nome if i.colaborador.setor else "", i.colaborador.matricula,
           i.colaborador.nome, i.data_inicio, i.get_tipo_display(),
           (i.dias.first().sugestao if i.dias.exists() else ""), "", "", ""] for i in pend],
         {4: 30, 6: 34, 7: 40, 8: 45, 9: 25, 10: 30})
    _aba(wb, "Feriados", ["Colaborador", "Feriado", "Data", "Horas trabalhadas", "Compensado em", "Prazo", "Situação"],
         [[c.colaborador.nome, c.feriado.nome, c.feriado.data, min_para_hhmm(c.minutos_trabalhados), c.data_compensacao,
           c.prazo, c.get_status_display()] for c in compensacoes], {1: 30, 2: 28, 7: 36})
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def _nome_evid(i: Inconsistencia) -> str:
    return f"{i.colaborador.matricula}_{i.tipo}_{i.data_inicio:%Y%m%d}_{i.pk}.pdf"


CAMPOS_FECHAMENTO = [
    ("dias_trabalhados", "Dias trabalhados", "n"),
    ("faltas_injustificadas", "Faltas injustificadas (dias)", "n"),
    ("dsr_perdidos", "DSR a descontar (semanas)", "n"),
    ("faltas_pendentes", "Dias pendentes de confirmação", "n"),
    ("atestados", "Atestados / abonos (dias)", "n"),
    ("atraso_min", "Atrasos na entrada (h)", "h"),
    ("debito_min", "Horas a descontar (líquido, h)", "h"),
    ("he50_min", "HE 50% (h)", "h"),
    ("he100_min", "HE 100% — folga/DSR (h)", "h"),
    ("feriado_dobro_min", "Feriado não compensado — dobro (h)", "h"),
    ("feriado_pendente_min", "Feriado trabalhado no prazo de compensação (h)", "h"),
    ("noturno_min", "Horas noturnas relógio (h)", "h"),
    ("noturno_reduzido_min", "Horas noturnas reduzidas (h)", "h"),
    ("intra_suprimida_min", "Intrajornada suprimida (h)", "h"),
    ("inter_suprimida_min", "Interjornada suprimida (h)", "h"),
    ("banco_saldo_anterior_min", "Banco — saldo anterior (h)", "h"),
    ("banco_saldo_mes_min", "Banco — saldo do mês (h)", "h"),
    ("banco_saldo_final_min", "Banco — saldo final (h)", "h"),
    ("salario_base", "Salário base", "r"),
    ("valor_hora", "Valor-hora", "r"),
    ("v_he50", "R$ HE 50%", "r"),
    ("v_he100", "R$ HE 100%", "r"),
    ("v_feriado", "R$ feriado em dobro", "r"),
    ("v_noturno", "R$ adicional noturno", "r"),
    ("v_intra", "R$ intrajornada (art. 71 §4º)", "r"),
    ("v_inter", "R$ interjornada (OJ 355)", "r"),
    ("v_desc_faltas", "R$ desconto faltas", "r"),
    ("v_desc_dsr", "R$ desconto DSR", "r"),
    ("v_desc_atrasos", "R$ desconto atrasos", "r"),
    ("v_proventos", "R$ total a pagar", "r"),
    ("v_descontos", "R$ total a descontar", "r"),
]


def excel_fechamento(colabs, competencia: date) -> bytes:
    wb = Workbook()
    wb.remove(wb.active)
    cab = ["Unidade", "Setor", "Matrícula", "Colaborador", "Cargo", "Escala"] + [c[1] for c in CAMPOS_FECHAMENTO]
    linhas = []
    for c in colabs:
        r = resumo(c, competencia)
        l = [str(c.unidade or ""), c.setor.nome if c.setor else "", c.matricula, c.nome, c.cargo, c.get_escala_display()]
        for k, _, fmt in CAMPOS_FECHAMENTO:
            v = r.get(k)
            if v is None:
                l.append(None)
            elif fmt == "h":
                l.append(round(float(v) / 60, 2))
            elif fmt == "r":
                l.append(float(v))
            else:
                l.append(v)
        linhas.append(l)
    ws = _aba(wb, f"Fechamento {competencia:%m-%Y}", cab, linhas, {4: 32, 5: 20})
    for row in ws.iter_rows(min_row=2):
        for j, (_, _, fmt) in enumerate(CAMPOS_FECHAMENTO, start=6):
            if fmt == "r":
                row[j].number_format = '"R$" #,##0.00'
            elif fmt == "h":
                row[j].number_format = "0.00"
        if row[9].value:  # pendências de confirmação
            row[9].fill = VERM
    notas = wb.create_sheet("Notas")
    for linha in [
        "Horas em formato decimal (1,50 = 1h30).",
        "Valores em R$ são ESTIMATIVA para conferência: dependem da CCT, de médias de variáveis e da base de cálculo do sistema de folha.",
        "Dias pendentes de confirmação (coluna em vermelho) precisam ser classificados pelo gestor antes do fechamento.",
        "Feriado no prazo de compensação não é pago no mês; se vencer sem folga compensatória, entra como dobro.",
        "Horas noturnas reduzidas: art. 73 §1º CLT (52'30\"). Prorrogação do horário noturno: Súmula 60, II TST.",
        "Intrajornada suprimida: paga apenas o período suprimido com 50% (art. 71 §4º, Reforma Trabalhista).",
        "Interjornada: horas subtraídas das 11h pagas como extras (OJ 355 SDI-1 TST).",
    ]:
        notas.append([linha])
    notas.column_dimensions["A"].width = 140
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def zip_por_setor(incs: list[Inconsistencia], competencia: date) -> bytes:
    """Um pacote por unidade/setor: Excel de apontamentos + PDF dossiê + PDFs individuais."""
    grupos = defaultdict(list)
    for i in incs:
        c = i.colaborador
        grupos[(str(c.unidade or "Sem unidade"), c.setor.nome if c.setor else "Sem setor")].append(i)
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for (unid, setor), lista in sorted(grupos.items()):
            pasta = f"{_slug(unid)}/{_slug(setor)}"
            ids = {i.colaborador_id for i in lista}
            comps = CompensacaoFeriado.objects.filter(
                colaborador_id__in=ids, feriado__data__year=competencia.year, feriado__data__month=competencia.month
            ).select_related("colaborador", "feriado")
            z.writestr(f"{pasta}/apontamentos_{competencia:%Y-%m}.xlsx", excel_apontamentos(lista, competencia, comps))
            z.writestr(f"{pasta}/dossie_{competencia:%Y-%m}.pdf",
                       pdf_dossie(lista, f"Apontamentos de ponto — {unid} / {setor} — {competencia:%m/%Y}"))
            for i in lista:
                z.writestr(f"{pasta}/evidencias/{_nome_evid(i)}", pdf_evidencia(i))
    return out.getvalue()


def _slug(s: str) -> str:
    import re
    import unicodedata

    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode()
    return re.sub(r"[^\w-]+", "_", s).strip("_") or "x"


def modelo_importacao() -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Ponto"
    ws.append(["Matrícula", "Nome", "Unidade", "Setor", "Cargo", "Data", "Entrada 1", "Saída 1", "Entrada 2",
               "Saída 2", "Entrada 3", "Saída 3", "Ocorrência", "Motivo ajuste", "Horário previsto"])
    ws.append(["1001", "MARIA DA SILVA", "Hotel Copacabana", "Recepção", "Recepcionista", "01/12/2025", "08:00",
               "12:00", "13:00", "17:00", "", "", "", "", "08:00 12:00 13:00 17:00"])
    ws.append(["1001", "MARIA DA SILVA", "Hotel Copacabana", "Recepção", "Recepcionista", "02/12/2025", "", "", "",
               "", "", "", "ATESTADO", "", ""])
    ws.append(["1001", "MARIA DA SILVA", "Hotel Copacabana", "Recepção", "Recepcionista", "03/12/2025", "08:20*",
               "12:00", "13:00", "17:00", "", "", "", "Esquecimento", ""])
    cad = wb.create_sheet("Cadastro")
    cad.append(["Matrícula", "Nome", "Unidade", "Setor", "Cargo", "Escala", "Entrada", "Saída", "Intervalo",
                "Horas mensais", "Salário"])
    cad.append(["1001", "MARIA DA SILVA", "Hotel Copacabana", "Recepção", "Recepcionista", "6x1", "08:00", "17:00",
                "60", "220", "2500,00"])
    mot = wb.create_sheet("Motivos")
    mot.append(["Matrícula", "Data", "Código", "Motivo", "Observação"])
    mot.append(["1001", "03/12/2025", "01", "Esquecimento de marcação", "Entrada às 08:20 informada pelo gestor"])
    fol = wb.create_sheet("Folha")
    fol.append(["Matrícula", "Nome", "Rubrica", "Descrição", "Referência", "Valor", "Tipo"])
    fol.append(["1001", "MARIA DA SILVA", "001", "Salário base", "30", "2500,00", "P"])
    fol.append(["1001", "MARIA DA SILVA", "150", "Hora extra 50%", "3,5", "59,66", "P"])
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()
