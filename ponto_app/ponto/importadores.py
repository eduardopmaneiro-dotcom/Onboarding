"""Importadores de arquivos.

Folha de ponto — aceita os dois layouts mais comuns dos sistemas de ponto:
  a) Planilha "longa": uma linha por colaborador/dia (colunas Matrícula, Nome, Data, Entrada, Saída...).
  b) Espelho de ponto (PDF ou planilha): bloco de cabeçalho com "Nome:", "Matrícula:", "Setor:",
     "Horário:" e, abaixo, a tabela de dias. O leitor é "com estado": cada cabeçalho troca o colaborador.

Marcações com sufixo (*, i, I, p, (I)) são tratadas como ajustadas manualmente (Portaria 671/2021).
Toda linha lida guarda a origem (arquivo, página, posição na página ou planilha/linha e texto original),
que é usada para montar a evidência das inconsistências.
"""
from __future__ import annotations

import csv
import hashlib
import io
import re
from collections import Counter
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta
from decimal import Decimal, InvalidOperation

from django.db import transaction

from .engine import normalizar
from .models import AjustePonto, Colaborador, DiaPonto, FolhaItem, Setor, Unidade

RE_HORA = re.compile(r"(?<![\d/])([01]?\d|2[0-3])[:hH]([0-5]\d)(?![\d/])\s*(\*|\(?[iIpP]\)?(?![a-zA-Z]))?")
RE_DATA = re.compile(r"^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?$")
RE_DIA_SEMANA = re.compile(r"^(SEG|TER|QUA|QUI|SEX|SAB|DOM)", re.I)
DIAS_SEMANA = {"SEG", "TER", "QUA", "QUI", "SEX", "SAB", "DOM", "SEGUNDA", "TERCA", "QUARTA", "QUINTA", "SEXTA",
               "SABADO", "DOMINGO", "SEG.", "TER.", "QUA.", "QUI.", "SEX.", "SAB.", "DOM."}


class ErroImportacao(Exception):
    pass


def sha256(arquivo) -> str:
    h = hashlib.sha256()
    for chunk in arquivo.chunks():
        h.update(chunk)
    arquivo.seek(0)
    return h.hexdigest()


# ───────────────────────── leitura genérica de planilhas ─────────────────────────

def ler_planilha(caminho: str, nome: str) -> list[tuple[str, int, list]]:
    """Devolve [(aba, nº linha 1-based, [células])]."""
    ext = nome.lower().rsplit(".", 1)[-1]
    linhas = []
    if ext in ("xlsx", "xlsm"):
        import openpyxl

        wb = openpyxl.load_workbook(caminho, data_only=True, read_only=True)
        for ws in wb.worksheets:
            for i, row in enumerate(ws.iter_rows(values_only=True), start=1):
                linhas.append((ws.title, i, list(row)))
    elif ext == "xls":
        import xlrd

        wb = xlrd.open_workbook(caminho)
        for sh in wb.sheets():
            for i in range(sh.nrows):
                row = []
                for c in sh.row(i):
                    v = c.value
                    if c.ctype == xlrd.XL_CELL_DATE:
                        v = xlrd.xldate.xldate_as_datetime(v, wb.datemode)
                    row.append(v)
                linhas.append((sh.name, i + 1, row))
    elif ext in ("csv", "txt"):
        raw = open(caminho, "rb").read()
        for enc in ("utf-8-sig", "cp1252", "latin-1"):
            try:
                txt = raw.decode(enc)
                break
            except UnicodeDecodeError:
                continue
        amostra = txt[:5000]
        delim = ";" if amostra.count(";") >= amostra.count(",") else ","
        if amostra.count("\t") > amostra.count(delim):
            delim = "\t"
        for i, row in enumerate(csv.reader(io.StringIO(txt), delimiter=delim), start=1):
            linhas.append(("CSV", i, row))
    else:
        raise ErroImportacao(f"Formato não suportado: .{ext}. Use PDF, XLSX, XLS ou CSV.")
    return linhas


def txt(v) -> str:
    if v is None:
        return ""
    if isinstance(v, datetime):
        if v.time() == time(0, 0):
            return v.strftime("%d/%m/%Y")
        if v.date() <= date(1900, 1, 1):
            return v.strftime("%H:%M")
        return v.strftime("%d/%m/%Y %H:%M")
    if isinstance(v, date):
        return v.strftime("%d/%m/%Y")
    if isinstance(v, time):
        return v.strftime("%H:%M")
    if isinstance(v, timedelta):
        m = int(v.total_seconds() // 60)
        return f"{m // 60:02d}:{m % 60:02d}"
    if isinstance(v, float):
        if v.is_integer():
            return str(int(v))
        return str(v)
    return str(v).strip()


def horas_da_celula(v) -> list[dict]:
    if v is None or v == "":
        return []
    if isinstance(v, time):
        return [{"h": v.strftime("%H:%M"), "ajustada": False}]
    if isinstance(v, datetime):
        return [{"h": v.strftime("%H:%M"), "ajustada": False}]
    if isinstance(v, timedelta):
        return [{"h": txt(v), "ajustada": False}]
    if isinstance(v, float) and 0 <= v < 1:  # fração de dia do Excel
        m = round(v * 1440)
        return [{"h": f"{m // 60:02d}:{m % 60:02d}", "ajustada": False}]
    return extrair_horas(str(v))


def extrair_horas(s: str) -> list[dict]:
    out = []
    for m in RE_HORA.finditer(s):
        out.append({"h": f"{int(m.group(1)):02d}:{m.group(2)}", "ajustada": bool(m.group(3))})
    return out


def inferir_data(v, competencia: date | None) -> date | None:
    if isinstance(v, datetime):
        return v.date()
    if isinstance(v, date):
        return v
    s = txt(v)
    if not s:
        return None
    s = s.split()[0]
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})", s)
    if m:
        return date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    m = RE_DATA.match(s)
    if m:
        d, mes, a = int(m.group(1)), int(m.group(2)), m.group(3)
        if not (1 <= mes <= 12 and 1 <= d <= 31):
            return None
        if a:
            ano = int(a)
            if ano < 100:
                ano += 2000
        elif competencia:
            ano = competencia.year
            if competencia.month == 12 and mes == 1:
                ano += 1
            elif competencia.month == 1 and mes == 12:
                ano -= 1
        else:
            return None
        try:
            return date(ano, mes, d)
        except ValueError:
            return None
    m = re.match(r"^(\d{1,2})$", s)
    if m and competencia:
        try:
            return competencia.replace(day=int(m.group(1)))
        except ValueError:
            return None
    return None


# ───────────────────────── mapeamento de cabeçalhos ─────────────────────────

def tipo_coluna(h: str) -> str | None:
    n = normalizar(h).rstrip(":").strip()
    if not n:
        return None
    if n in ("DATA", "DIA", "DT") or n.startswith("DATA"):
        return "data"
    if n.startswith("MATR") or n in ("CODIGO", "COD", "COD.", "CHAPA", "CRACHA", "ID", "COD FUNC", "COD. FUNC",
                                     "CODIGO FUNCIONARIO", "REGISTRO FUNCIONAL", "RE"):
        return "matricula"
    if n in ("NOME", "FUNCIONARIO", "COLABORADOR", "EMPREGADO", "NOME DO FUNCIONARIO", "NOME DO COLABORADOR",
             "NOME FUNCIONARIO", "NOME COLABORADOR"):
        return "nome"
    if n in ("SETOR", "DEPARTAMENTO", "DEPTO", "AREA", "CENTRO DE CUSTO", "CENTRO CUSTO", "LOTACAO"):
        return "setor"
    if n in ("UNIDADE", "EMPRESA", "FILIAL", "HOTEL", "ESTABELECIMENTO", "LOJA", "RAZAO SOCIAL"):
        return "unidade"
    if n in ("CARGO", "FUNCAO"):
        return "cargo"
    if n in ("MARCACOES", "BATIDAS", "REGISTROS", "PONTOS", "MARCACOES REALIZADAS", "MARCACAO", "BATIDA"):
        return "marcacoes"
    if re.fullmatch(r"[ES]\s?\d", n) or re.fullmatch(r"\d\s?[AªO]?\s?(ENTRADA|SAIDA|ENT|SAI)\.?", n):
        return "marca"
    if any(k in n for k in ("ENTRADA", "SAIDA", "RETORNO", "INICIO INTERVALO", "FIM INTERVALO", "VOLTA")) \
            or re.fullmatch(r"(ENT|SAI|SAID)\.?\s?\d?", n):
        if "PREVIST" in n or "CONTRAT" in n:
            return "horario"
        return "marca"
    if n in ("OCORRENCIA", "OCORRENCIAS", "OBSERVACAO", "OBSERVACOES", "OBS", "OBS.", "SITUACAO", "JUSTIFICATIVA",
             "EVENTO", "EVENTOS", "STATUS", "AFASTAMENTO", "TIPO DIA", "TIPO DO DIA", "LEGENDA"):
        return "ocorrencia"
    if n.startswith("MOTIVO"):
        return "motivo"
    if n in ("HORARIO", "JORNADA", "HORARIO PREVISTO", "HORARIO CONTRATUAL", "ESCALA", "TURNO", "JORNADA PREVISTA"):
        return "horario"
    return None


ROTULOS_CONTEXTO = {
    "matricula": ("MATRICULA", "MATR", "CODIGO", "COD. FUNC", "CRACHA", "CHAPA", "PIS"),
    "nome": ("NOME", "FUNCIONARIO", "COLABORADOR", "EMPREGADO"),
    "setor": ("SETOR", "DEPARTAMENTO", "DEPTO", "CENTRO DE CUSTO", "LOTACAO"),
    "unidade": ("UNIDADE", "EMPRESA", "FILIAL", "HOTEL", "ESTABELECIMENTO"),
    "cargo": ("CARGO", "FUNCAO"),
    "horario": ("HORARIO", "JORNADA", "ESCALA", "TURNO"),
}
RE_ROTULO = re.compile(
    r"(MATR[IÍ]CULA|MATR\.?|C[OÓ]D(?:IGO)?\.?\s*(?:FUNC\.?)?|CRACH[AÁ]|CHAPA|NOME|FUNCION[AÁ]RIO|COLABORADOR|EMPREGADO|"
    r"SETOR|DEPARTAMENTO|DEPTO|CENTRO DE CUSTO|LOTA[CÇ][AÃ]O|UNIDADE|EMPRESA|FILIAL|HOTEL|ESTABELECIMENTO|"
    r"CARGO|FUN[CÇ][AÃ]O|HOR[AÁ]RIO|JORNADA|ESCALA|TURNO|PIS|CPF|CNPJ|ADMISS[AÃ]O|PER[IÍ]ODO|COMPET[EÊ]NCIA)\s*:",
    re.I,
)


def contexto_de_texto(linha: str) -> dict:
    """Extrai pares 'Rótulo: valor' de uma linha livre (cabeçalho de espelho de ponto)."""
    out = {}
    achados = list(RE_ROTULO.finditer(linha))
    for i, m in enumerate(achados):
        fim = achados[i + 1].start() if i + 1 < len(achados) else len(linha)
        valor = linha[m.end():fim].strip(" -|;")
        rot = normalizar(m.group(1)).rstrip(".")
        for campo, chaves in ROTULOS_CONTEXTO.items():
            if any(rot.startswith(k) for k in chaves):
                if campo == "matricula" and rot.startswith("PIS") and "matricula" in out:
                    break
                if valor:
                    out[campo] = valor
                break
    return out


# ───────────────────────── registro intermediário ─────────────────────────

@dataclass
class RegistroDia:
    data: date
    matricula: str = ""
    nome: str = ""
    setor: str = ""
    unidade: str = ""
    cargo: str = ""
    horario: str = ""
    marcacoes: list = field(default_factory=list)
    ocorrencia: str = ""
    motivo: str = ""
    origem: dict = field(default_factory=dict)


def _limpa_nome(s: str) -> str:
    return re.sub(r"\s+", " ", s).strip(" -:|")


def _matricula_de(reg: RegistroDia) -> str:
    m = re.sub(r"\s+", "", reg.matricula or "")
    m = re.sub(r"[^\w.-]", "", m)
    if m:
        return m.lstrip("0") or "0"
    if reg.nome:
        return "SEM-" + hashlib.md5(normalizar(reg.nome).encode()).hexdigest()[:8].upper()
    return ""


# ───────────────────────── folha de ponto: planilha ─────────────────────────

def ler_ponto_planilha(caminho, nome_arquivo, competencia) -> tuple[list[RegistroDia], list[str]]:
    linhas = ler_planilha(caminho, nome_arquivo)
    regs, avisos = [], []
    ctx: dict = {}
    mapa: dict | None = None
    aba_atual = None
    for aba, n, row in linhas:
        if aba != aba_atual:
            aba_atual, ctx, mapa = aba, {}, None
        celulas = [txt(c) for c in row]
        if not any(celulas):
            continue
        tipos = [tipo_coluna(c) for c in celulas]
        if "data" in tipos and ("marca" in tipos or "marcacoes" in tipos):
            mapa = {"marca": []}
            for i, t in enumerate(tipos):
                if t == "marca":
                    mapa["marca"].append(i)
                elif t and t not in mapa:
                    mapa[t] = i
            continue
        data = inferir_data(row[mapa["data"]], competencia) if mapa and mapa["data"] < len(row) else None
        if not data:
            # pode ser linha de cabeçalho do espelho ("Nome: Fulano" ou "Nome" | "Fulano")
            linha_txt = " ".join(c for c in celulas if c)
            novo = contexto_de_texto(linha_txt)
            if not novo:
                for i, c in enumerate(celulas[:-1]):
                    t = tipo_coluna(c)
                    if t in ROTULOS_CONTEXTO and celulas[i + 1] and not tipo_coluna(celulas[i + 1]):
                        novo[t] = celulas[i + 1]
            if novo:
                if "nome" in novo or "matricula" in novo:
                    ctx = {k: v for k, v in ctx.items() if k in ("unidade",)}
                ctx.update(novo)
            continue

        def col(k):
            i = mapa.get(k)
            return celulas[i] if i is not None and i < len(celulas) else ""

        marcs = []
        if "marcacoes" in mapa and mapa["marcacoes"] < len(row):
            marcs += horas_da_celula(row[mapa["marcacoes"]])
        for i in mapa["marca"]:
            if i < len(row):
                marcs += horas_da_celula(row[i])
        r = RegistroDia(
            data=data,
            matricula=col("matricula") or ctx.get("matricula", ""),
            nome=_limpa_nome(col("nome") or ctx.get("nome", "")),
            setor=col("setor") or ctx.get("setor", ""),
            unidade=col("unidade") or ctx.get("unidade", ""),
            cargo=col("cargo") or ctx.get("cargo", ""),
            horario=col("horario") or ctx.get("horario", ""),
            marcacoes=marcs,
            ocorrencia=col("ocorrencia"),
            motivo=col("motivo"),
            origem={"arquivo": nome_arquivo, "planilha": aba, "linha": n,
                    "texto": " | ".join(c for c in celulas if c)[:500]},
        )
        if not (r.matricula or r.nome):
            avisos.append(f"{aba} linha {n}: dia sem colaborador identificado — ignorado.")
            continue
        regs.append(r)
    if not regs:
        avisos.append("Nenhuma linha de dia reconhecida. Verifique se há colunas 'Data' e 'Entrada/Saída' "
                      "(ou 'Marcações') — ou baixe o modelo de importação.")
    return regs, avisos


# ───────────────────────── folha de ponto: PDF ─────────────────────────

def _agrupar_linhas(words, tol=3):
    linhas = []
    for w in sorted(words, key=lambda w: (round(w["top"]), w["x0"])):
        if linhas and abs(linhas[-1][0]["top"] - w["top"]) <= tol:
            linhas[-1].append(w)
        else:
            linhas.append([w])
    return [sorted(l, key=lambda w: w["x0"]) for l in linhas]


def _data_inicio_linha(ws, competencia):
    if not ws:
        return None, 0
    t0 = ws[0]["text"]
    d = inferir_data(t0, competencia)
    if d and (RE_DATA.match(t0) or re.match(r"^\d{4}-\d{2}-\d{2}$", t0)):
        return d, 1
    # "01 Seg" / "01 - Seg"
    if re.fullmatch(r"\d{1,2}", t0) and len(ws) > 1:
        prox = [w["text"] for w in ws[1:3]]
        if any(RE_DIA_SEMANA.match(normalizar(p)) for p in prox) and competencia:
            try:
                return competencia.replace(day=int(t0)), 1
            except ValueError:
                return None, 0
    # "Seg 01/12"
    if RE_DIA_SEMANA.match(normalizar(t0)) and len(ws) > 1:
        d = inferir_data(ws[1]["text"], competencia)
        if d and RE_DATA.match(ws[1]["text"]):
            return d, 2
    return None, 0


def ler_ponto_pdf(caminho, nome_arquivo, competencia) -> tuple[list[RegistroDia], list[str]]:
    import pdfplumber

    regs, avisos = [], []
    ctx: dict = {}
    sem_cabecalho = 0
    with pdfplumber.open(caminho) as pdf:
        for pnum, page in enumerate(pdf.pages, start=1):
            words = page.extract_words(keep_blank_chars=False, use_text_flow=False, x_tolerance=1.5)
            faixa_marc = None  # (x_ini, x_fim) das colunas de marcação
            faixa_oc = None
            for ws in _agrupar_linhas(words):
                texto = " ".join(w["text"] for w in ws)
                d, idx = _data_inicio_linha(ws, competencia)
                if not d:
                    tipos = [tipo_coluna(w["text"]) for w in ws]
                    # cabeçalho da tabela: precisa de Data/Dia e colunas de marcação
                    if "data" in tipos and ("marca" in tipos or "marcacoes" in tipos):
                        cols = [(w, t) for w, t in zip(ws, tipos)]
                        marc = [w for w, t in cols if t in ("marca", "marcacoes")]
                        x_ini = marc[0]["x0"] - 12
                        ult = marc[-1]
                        depois = [w for w in ws if w["x0"] > ult["x1"] + 2]
                        if any(t == "marcacoes" for _, t in cols):
                            x_fim = depois[0]["x0"] - 2 if depois else page.width
                        else:
                            x_fim = ult["x1"] + 14
                        faixa_marc = (x_ini, x_fim)
                        ocs = [w for w, t in cols if t in ("ocorrencia", "motivo")]
                        faixa_oc = (ocs[0]["x0"] - 4, page.width) if ocs else None
                        continue
                    novo = contexto_de_texto(texto)
                    if novo:
                        if "nome" in novo or "matricula" in novo:
                            ctx = {k: v for k, v in ctx.items() if k == "unidade"}
                        ctx.update(novo)
                    continue

                resto = ws[idx:]
                marcs, ocorr = [], []
                for w in resto:
                    horas = extrair_horas(w["text"])
                    centro = (w["x0"] + w["x1"]) / 2
                    if horas:
                        if faixa_marc is None or faixa_marc[0] <= centro <= faixa_marc[1]:
                            marcs += horas
                        continue
                    if normalizar(w["text"]).rstrip(".") in DIAS_SEMANA or w["text"] in ("-", "|"):
                        continue
                    if re.fullmatch(r"[\d,.:\-+]+", w["text"]):
                        continue
                    if faixa_oc is None or centro >= faixa_oc[0]:
                        ocorr.append(w["text"])
                if faixa_marc is None:
                    sem_cabecalho += 1
                x0 = min(w["x0"] for w in ws)
                x1 = max(w["x1"] for w in ws)
                top = min(w["top"] for w in ws)
                bottom = max(w["bottom"] for w in ws)
                r = RegistroDia(
                    data=d, matricula=ctx.get("matricula", ""), nome=_limpa_nome(ctx.get("nome", "")),
                    setor=ctx.get("setor", ""), unidade=ctx.get("unidade", ""), cargo=ctx.get("cargo", ""),
                    horario=ctx.get("horario", ""), marcacoes=marcs, ocorrencia=" ".join(ocorr)[:200],
                    origem={"arquivo": nome_arquivo, "pagina": pnum, "bbox": [x0, top, x1, bottom],
                            "largura": float(page.width), "altura": float(page.height), "texto": texto[:500]},
                )
                if not (r.matricula or r.nome):
                    avisos.append(f"Página {pnum}: linha '{texto[:60]}' sem colaborador identificado — ignorada.")
                    continue
                regs.append(r)
    if sem_cabecalho:
        avisos.append(f"{sem_cabecalho} linha(s) lida(s) sem cabeçalho de colunas identificado: todas as horas da linha "
                      "foram consideradas marcações. Confira a pré-visualização desses dias.")
    if not regs:
        avisos.append("Nenhum dia reconhecido no PDF. Se o PDF for imagem (digitalizado), exporte o espelho em "
                      "PDF de texto, XLSX ou CSV no sistema de ponto.")
    return regs, avisos


# ───────────────────────── gravação ─────────────────────────

def _horario_previsto(h: str) -> list[str]:
    horas = [x["h"] for x in extrair_horas(h or "")]
    return horas if len(horas) >= 2 and len(horas) % 2 == 0 else []


def _obter_colaborador(reg: RegistroDia, cache: dict, avisos: list) -> Colaborador | None:
    mat = _matricula_de(reg)
    if not mat:
        return None
    if mat in cache:
        return cache[mat]
    colab = Colaborador.objects.filter(matricula=mat).first()
    if not colab and reg.nome:
        colab = Colaborador.objects.filter(nome__iexact=reg.nome).first()
    if not colab:
        colab = Colaborador(matricula=mat, nome=reg.nome or mat)
    unidade = None
    if reg.unidade:
        unidade, _ = Unidade.objects.get_or_create(nome=_limpa_nome(reg.unidade)[:120])
        colab.unidade = unidade
    if reg.setor:
        u = unidade or colab.unidade
        if not u:
            u, _ = Unidade.objects.get_or_create(nome="Sem unidade")
            colab.unidade = u
        colab.setor, _ = Setor.objects.get_or_create(nome=_limpa_nome(reg.setor)[:120], unidade=u)
    if reg.cargo:
        colab.cargo = reg.cargo[:120]
    if reg.nome and colab.nome == colab.matricula:
        colab.nome = reg.nome
    hn = normalizar(reg.horario)
    if "12X36" in hn.replace(" ", "") and colab.escala == "A_DEFINIR":
        colab.escala = "12X36"
    hp = _horario_previsto(reg.horario)
    if hp and not (colab.entrada and colab.saida):
        colab.entrada = time(*map(int, hp[0].split(":")))
        colab.saida = time(*map(int, hp[-1].split(":")))
        mins = [int(h[:2]) * 60 + int(h[3:]) for h in hp]
        colab.intervalo_min = sum((mins[i + 1] - mins[i]) % 1440 for i in range(1, len(mins) - 1, 2))
        if colab.escala == "A_DEFINIR":
            colab.escala = "PADRAO"
    colab.save()
    cache[mat] = colab
    return colab


@transaction.atomic
def gravar_ponto(regs: list[RegistroDia], importacao) -> tuple[set, list[str]]:
    avisos = []
    cache: dict = {}
    afetados = set()
    vistos = set()
    for r in regs:
        colab = _obter_colaborador(r, cache, avisos)
        if not colab:
            continue
        chave = (colab.pk, r.data)
        if chave in vistos:
            # mesmo dia em duas linhas (ex.: segunda linha com marcações extras)
            dia = DiaPonto.objects.get(colaborador=colab, data=r.data)
            dia.marcacoes = dia.marcacoes + r.marcacoes
            if r.ocorrencia and r.ocorrencia not in dia.ocorrencia:
                dia.ocorrencia = (dia.ocorrencia + " " + r.ocorrencia).strip()[:200]
            dia.save()
            continue
        vistos.add(chave)
        ocorrencia = r.ocorrencia
        if not r.marcacoes and not ocorrencia and r.motivo:
            ocorrencia = r.motivo
        dia, criado = DiaPonto.objects.get_or_create(colaborador=colab, data=r.data)
        if not criado and not r.marcacoes and dia.classificacao_gestor:
            pass  # mantém a tratativa do gestor se o arquivo novo continua sem registro
        else:
            dia.marcacoes = r.marcacoes
            if r.marcacoes and dia.classificacao_gestor == "TRABALHOU":
                dia.classificacao_gestor = ""
        dia.ocorrencia = ocorrencia[:200]
        dia.motivo_ajuste = r.motivo[:255]
        dia.horario_previsto = _horario_previsto(r.horario)
        dia.origem = r.origem
        dia.importacao = importacao
        dia.save()
        afetados.add(colab.pk)
    return afetados, avisos


def detectar_competencia(regs: list[RegistroDia]) -> date | None:
    if not regs:
        return None
    c = Counter(date(r.data.year, r.data.month, 1) for r in regs)
    return c.most_common(1)[0][0]


def importar_ponto(importacao, competencia) -> tuple[set, list[str]]:
    caminho = importacao.arquivo.path
    nome = importacao.nome_original
    if nome.lower().endswith(".pdf"):
        regs, avisos = ler_ponto_pdf(caminho, nome, competencia)
    else:
        regs, avisos = ler_ponto_planilha(caminho, nome, competencia)
    if not competencia:
        competencia = detectar_competencia(regs)
        if competencia:
            importacao.competencia = competencia
            # reprocessa datas parciais ("01 Seg") agora que a competência é conhecida
            if nome.lower().endswith(".pdf"):
                regs, avisos = ler_ponto_pdf(caminho, nome, competencia)
            else:
                regs, avisos = ler_ponto_planilha(caminho, nome, competencia)
    afetados, av2 = gravar_ponto(regs, importacao)
    importacao.registros = len(regs)
    colabs = len(afetados)
    avisos = [f"{len(regs)} dia(s) lido(s) para {colabs} colaborador(es)."] + avisos + av2
    return afetados, avisos


# ───────────────────────── tabelas simples (motivos, folha, cadastro) ─────────────────────────

def _tabela(caminho, nome, sinonimos: dict[str, tuple], obrigatorios: tuple):
    """Encontra a linha de cabeçalho e devolve [(origem, {campo: valor_bruto})]."""
    linhas = ler_planilha(caminho, nome)
    mapa = None
    out = []
    extras = []
    for aba, n, row in linhas:
        celulas = [txt(c) for c in row]
        if not any(celulas):
            continue
        if mapa is None:
            m = {}
            for i, c in enumerate(celulas):
                cn = normalizar(c).rstrip(":")
                for campo, chaves in sinonimos.items():
                    if campo not in m and any(cn == k or cn.startswith(k + " ") for k in chaves):
                        m[campo] = i
                        break
            if all(k in m for k in obrigatorios):
                mapa = m
                extras = [(i, c) for i, c in enumerate(celulas) if c and i not in m.values()]
            continue
        reg = {k: (row[i] if i < len(row) else None) for k, i in mapa.items()}
        reg["_extras"] = {c: (row[i] if i < len(row) else None) for i, c in extras}
        out.append(((aba, n), reg))
    return out, mapa


def _dec(v) -> Decimal | None:
    if v is None or v == "":
        return None
    if isinstance(v, (int, float, Decimal)):
        return Decimal(str(v))
    s = str(v).strip().replace("R$", "").replace(" ", "")
    if re.fullmatch(r"\d{1,3}:\d{2}", s):
        h, m = s.split(":")
        return (Decimal(h) + Decimal(m) / 60).quantize(Decimal("0.01"))
    if "," in s:
        s = s.replace(".", "").replace(",", ".")
    try:
        return Decimal(s)
    except InvalidOperation:
        return None


def _buscar_colab(mat, nome):
    m = re.sub(r"[^\w.-]", "", txt(mat)).lstrip("0")
    if m:
        c = Colaborador.objects.filter(matricula=m).first() or Colaborador.objects.filter(matricula=txt(mat)).first()
        if c:
            return c
    if nome:
        return Colaborador.objects.filter(nome__iexact=txt(nome).strip()).first()
    return None


SIN_MAT = ("MATRICULA", "MATR", "MATR.", "CODIGO FUNCIONARIO", "COD FUNC", "COD. FUNC", "CHAPA", "CRACHA", "RE")
SIN_NOME = ("NOME", "FUNCIONARIO", "COLABORADOR", "EMPREGADO")


@transaction.atomic
def importar_motivos(importacao, competencia) -> tuple[set, list[str]]:
    caminho, nome = importacao.arquivo.path, importacao.nome_original
    avisos = []
    afetados = set()
    if nome.lower().endswith(".pdf"):
        import pdfplumber

        n = 0
        with pdfplumber.open(caminho) as pdf:
            for page in pdf.pages:
                for linha in (page.extract_text() or "").splitlines():
                    m = re.match(r"^\s*(\d{1,4})\s*[-–.]\s*(.+)$", linha)
                    if m:
                        AjustePonto.objects.create(codigo=m.group(1), motivo=m.group(2)[:255], importacao=importacao)
                        n += 1
        importacao.registros = n
        return afetados, [f"{n} motivo(s) de ajuste (catálogo) importado(s) do PDF."]

    sin = {
        "matricula": SIN_MAT, "nome": SIN_NOME, "data": ("DATA", "DIA", "DATA AJUSTE", "DATA DO AJUSTE"),
        "codigo": ("CODIGO", "COD", "COD.", "CODIGO MOTIVO", "COD MOTIVO"),
        "motivo": ("MOTIVO", "DESCRICAO", "JUSTIFICATIVA", "MOTIVO DO AJUSTE", "MOTIVO AJUSTE"),
        "detalhe": ("OBSERVACAO", "OBS", "OBS.", "DETALHE", "HORARIO", "MARCACAO"),
    }
    linhas, mapa = _tabela(caminho, nome, sin, ("motivo",))
    if mapa is None:
        raise ErroImportacao("Não encontrei a coluna 'Motivo'/'Descrição'/'Justificativa' no arquivo de motivos.")
    n = sem = 0
    for (aba, ln), r in linhas:
        motivo = txt(r.get("motivo"))
        if not motivo:
            continue
        colab = _buscar_colab(r.get("matricula"), r.get("nome")) if ("matricula" in r or "nome" in r) else None
        data = inferir_data(r.get("data"), competencia) if "data" in r else None
        if ("matricula" in r or "nome" in r) and not colab:
            sem += 1
            continue
        AjustePonto.objects.create(colaborador=colab, data=data, codigo=txt(r.get("codigo"))[:30],
                                   motivo=motivo[:255], detalhe=txt(r.get("detalhe"))[:255], importacao=importacao)
        if colab and data:
            DiaPonto.objects.filter(colaborador=colab, data=data, motivo_ajuste="").update(motivo_ajuste=motivo[:255])
            afetados.add(colab.pk)
        n += 1
    importacao.registros = n
    avisos.append(f"{n} motivo(s) de ajuste importado(s).")
    if sem:
        avisos.append(f"{sem} linha(s) com colaborador não encontrado (importe a folha de ponto antes).")
    return afetados, avisos


RE_SALARIO = re.compile(r"SALARIO|HORAS NORMAIS|HORAS TRABALHADAS|ORDENADO")
RE_NAO_SALARIO = re.compile(r"FAMILIA|MATERN|EDUC|FERIAS|13|ADIANT|LIQUIDO|INSS|IRRF|FGTS|BASE (DE )?CALC")


@transaction.atomic
def importar_folha(importacao, competencia) -> tuple[set, list[str]]:
    if not competencia:
        raise ErroImportacao("Informe a competência da folha de pagamento.")
    caminho, nome = importacao.arquivo.path, importacao.nome_original
    if nome.lower().endswith(".pdf"):
        raise ErroImportacao("Folha de pagamento em PDF ainda não é suportada — exporte em XLSX/CSV (relatório de "
                             "eventos/rubricas por colaborador).")
    sin = {
        "matricula": SIN_MAT, "nome": SIN_NOME,
        "codigo": ("RUBRICA", "COD RUBRICA", "CODIGO RUBRICA", "EVENTO", "COD EVENTO", "CODIGO EVENTO", "VERBA", "CODIGO", "COD"),
        "descricao": ("DESCRICAO", "DESCRICAO RUBRICA", "DESCRICAO EVENTO", "NOME RUBRICA", "NOME EVENTO", "HISTORICO"),
        "referencia": ("REFERENCIA", "REF", "REF.", "QTDE", "QUANTIDADE", "HORAS", "DIAS"),
        "valor": ("VALOR", "VALOR R$", "VALOR (R$)", "MONTANTE"),
        "provento": ("PROVENTO", "PROVENTOS", "VENCIMENTO", "VENCIMENTOS", "CREDITO"),
        "desconto": ("DESCONTO", "DESCONTOS", "DEBITO"),
        "tipo": ("TIPO", "NATUREZA", "P/D"),
    }
    linhas, mapa = _tabela(caminho, nome, sin, ("matricula",))
    if mapa is None:
        linhas, mapa = _tabela(caminho, nome, sin, ("nome",))
    if mapa is None:
        raise ErroImportacao("Não encontrei a coluna de Matrícula/Nome na folha de pagamento.")
    FolhaItem.objects.filter(competencia=competencia, importacao__tipo="FOLHA").exclude(importacao=importacao).delete()
    n = sem = 0
    afetados = set()
    largo = "descricao" not in mapa and "codigo" not in mapa
    for _, r in linhas:
        colab = _buscar_colab(r.get("matricula"), r.get("nome"))
        if not colab:
            if txt(r.get("matricula")) or txt(r.get("nome")):
                sem += 1
            continue
        itens = []
        if largo:  # uma coluna por rubrica
            for desc, v in r["_extras"].items():
                val = _dec(v)
                if val:
                    itens.append(("", desc, None, val, "DESCONTO" if "DESC" in normalizar(desc) else "PROVENTO"))
        else:
            desc = txt(r.get("descricao")) or txt(r.get("codigo"))
            prov, descv = _dec(r.get("provento")), _dec(r.get("desconto"))
            val = _dec(r.get("valor"))
            tipo = "DESCONTO" if (descv and not prov) or normalizar(txt(r.get("tipo"))).startswith("D") else "PROVENTO"
            val = val if val is not None else (prov or descv)
            if val is None:
                continue
            itens.append((txt(r.get("codigo"))[:30], desc, _dec(r.get("referencia")), val, tipo))
        for cod, desc, ref, val, tipo in itens:
            FolhaItem.objects.create(colaborador=colab, competencia=competencia, codigo=cod, descricao=desc[:200],
                                     referencia=ref, valor=val, tipo=tipo, importacao=importacao)
            dn = normalizar(desc)
            if tipo == "PROVENTO" and RE_SALARIO.search(dn) and not RE_NAO_SALARIO.search(dn):
                ref_ok = ref is None or ref >= 25  # 30 dias / 220 h: salário cheio
                if ref_ok and (not colab.salario_base or val > colab.salario_base):
                    colab.salario_base = val
                    colab.save(update_fields=["salario_base"])
            n += 1
        afetados.add(colab.pk)
    importacao.registros = n
    av = [f"{n} rubrica(s) importada(s) para {len(afetados)} colaborador(es). Salário base atualizado quando encontrado."]
    if sem:
        av.append(f"{sem} linha(s) com colaborador não encontrado (importe a folha de ponto antes ou o cadastro).")
    return set(), av


@transaction.atomic
def importar_cadastro(importacao, competencia) -> tuple[set, list[str]]:
    caminho, nome = importacao.arquivo.path, importacao.nome_original
    sin = {
        "matricula": SIN_MAT, "nome": SIN_NOME, "cargo": ("CARGO", "FUNCAO"),
        "setor": ("SETOR", "DEPARTAMENTO", "DEPTO", "AREA", "CENTRO DE CUSTO"),
        "unidade": ("UNIDADE", "EMPRESA", "FILIAL", "HOTEL"),
        "escala": ("ESCALA", "TIPO ESCALA", "REGIME"),
        "entrada": ("ENTRADA", "HORA ENTRADA", "HORARIO ENTRADA", "INICIO"),
        "saida": ("SAIDA", "HORA SAIDA", "HORARIO SAIDA", "FIM", "TERMINO"),
        "intervalo": ("INTERVALO", "INTERVALO MIN", "INTERVALO (MIN)"),
        "horas_mensais": ("HORAS MENSAIS", "CARGA MENSAL", "DIVISOR"),
        "salario": ("SALARIO", "SALARIO BASE", "SALARIO CONTRATUAL"),
    }
    linhas, mapa = _tabela(caminho, nome, sin, ("matricula", "nome"))
    if mapa is None:
        raise ErroImportacao("O cadastro precisa das colunas Matrícula e Nome.")
    n = 0
    afetados = set()
    for _, r in linhas:
        reg = RegistroDia(data=date.today(), matricula=txt(r.get("matricula")), nome=txt(r.get("nome")),
                          setor=txt(r.get("setor")), unidade=txt(r.get("unidade")), cargo=txt(r.get("cargo")))
        mat = _matricula_de(reg)
        if not mat or not reg.nome:
            continue
        colab = _obter_colaborador(reg, {}, [])
        esc = normalizar(txt(r.get("escala"))).replace(" ", "")
        for k in ("12X36", "6X1", "5X2"):
            if k in esc:
                colab.escala = k
        e = horas_da_celula(r.get("entrada"))
        s = horas_da_celula(r.get("saida"))
        if e and s:
            colab.entrada = time(*map(int, e[0]["h"].split(":")))
            colab.saida = time(*map(int, s[0]["h"].split(":")))
            if colab.escala == "A_DEFINIR":
                colab.escala = "PADRAO"
        iv = r.get("intervalo")
        if iv not in (None, ""):
            hh = horas_da_celula(iv)
            colab.intervalo_min = (int(hh[0]["h"][:2]) * 60 + int(hh[0]["h"][3:])) if hh else int(float(txt(iv)))
        hm = _dec(r.get("horas_mensais"))
        if hm:
            colab.horas_mensais = int(hm)
        sal = _dec(r.get("salario"))
        if sal:
            colab.salario_base = sal
        colab.save()
        afetados.add(colab.pk)
        n += 1
    importacao.registros = n
    return afetados, [f"{n} colaborador(es) cadastrado(s)/atualizado(s)."]


IMPORTADORES = {
    "PONTO": importar_ponto,
    "MOTIVOS": importar_motivos,
    "FOLHA": importar_folha,
    "CADASTRO": importar_cadastro,
}
