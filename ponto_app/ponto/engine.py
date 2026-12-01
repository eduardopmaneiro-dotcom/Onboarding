"""Motor de apuração do ponto.

Duas etapas:
1. `calcular_dia` — classifica o dia e calcula trabalhado, previsto, atraso, HE,
   noturno, intervalo (sem acesso a banco; recebe objetos com atributos).
2. `detectar_inconsistencias` — percorre a sequência de dias de um colaborador
   (incluindo meses anteriores, para sequências que atravessam a virada do mês)
   e devolve as violações com as datas-evidência.

Todas as quantidades são em minutos.
"""
from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta

NOITE_INICIO = 22 * 60
NOITE_FIM = 5 * 60


# ───────────────────────── utilidades de tempo ─────────────────────────

def hhmm_para_min(h: str) -> int:
    hh, mm = h.strip().split(":")[:2]
    return int(hh) * 60 + int(mm)


def min_para_hhmm(m: int | None, sinal=False) -> str:
    if m is None:
        return "—"
    neg = m < 0
    m = abs(int(round(m)))
    txt = f"{m // 60:02d}:{m % 60:02d}"
    if neg:
        return "-" + txt
    return ("+" + txt) if sinal and m else txt


def normalizar(txt: str) -> str:
    txt = unicodedata.normalize("NFKD", txt or "").encode("ascii", "ignore").decode()
    return re.sub(r"\s+", " ", txt).strip().upper()


def montar_datetimes(dia: date, horas: list[str]) -> list[datetime]:
    """Converte marcações em datetimes, virando o dia quando o horário 'volta' (turno noturno)."""
    out: list[datetime] = []
    base = datetime.combine(dia, time(0, 0))
    offset = 0
    anterior = None
    for h in horas:
        m = hhmm_para_min(h)
        if anterior is not None and m + offset <= anterior:
            offset += 24 * 60
        anterior = m + offset
        out.append(base + timedelta(minutes=m + offset))
    return out


def pares(dts: list[datetime]) -> list[tuple[datetime, datetime]]:
    return [(dts[i], dts[i + 1]) for i in range(0, len(dts) - 1, 2)]


def minutos_noturnos(intervalos: list[tuple[datetime, datetime]], prorrogacao: bool = True) -> int:
    """Minutos de relógio entre 22h e 5h (e prorrogação após 5h — Súmula 60, II TST)."""
    total = 0
    for ini, fim in intervalos:
        d = ini.date() - timedelta(days=1)
        while d <= fim.date():
            n_ini = datetime.combine(d, time(22, 0))
            n_fim = datetime.combine(d + timedelta(days=1), time(5, 0))
            a, b = max(ini, n_ini), min(fim, n_fim)
            if b > a:
                total += int((b - a).total_seconds() // 60)
            d += timedelta(days=1)
    if prorrogacao and intervalos:
        jornada_ini, jornada_fim = intervalos[0][0], intervalos[-1][1]
        d = jornada_ini.date()
        n_ini = datetime.combine(d, time(22, 0))
        n_fim = datetime.combine(d + timedelta(days=1), time(5, 0))
        if jornada_ini <= n_ini and jornada_fim > n_fim:
            for ini, fim in intervalos:
                a = max(ini, n_fim)
                if fim > a:
                    total += int((fim - a).total_seconds() // 60)
    return total


def noturno_reduzido(minutos_relogio: int) -> float:
    """Hora noturna reduzida (52'30") — art. 73 §1º CLT."""
    return minutos_relogio * 60 / 52.5


# ───────────────────────── classificação do dia ─────────────────────────

PADROES_OCORRENCIA = [
    ("FERIAS", ("FERIAS",)),
    ("ATESTADO", ("ATEST", "LICEN", "AFAST", "INSS", "ABONO", "ABONAD", "DECLARAC", "NOJO", "GALA", "DOACAO",
                  "FALTA JUSTIF", "LUTO", "MATERNID", "PATERNID", "JUSTIFICAD")),
    ("COMPENSACAO", ("COMPENS", "BANCO DE HORAS", "FOLGA FERIADO", "FOLGA BH")),
    ("FALTA", ("FALTA",)),
    ("FERIADO", ("FERIADO",)),
    ("FOLGA", ("FOLGA", "DSR", "DESCANSO", "REPOUSO", "D.S.R", "FOLG")),
]


def classificar_ocorrencia(ocorrencia: str) -> str | None:
    oc = normalizar(ocorrencia)
    if not oc:
        return None
    if "INJUST" in oc:
        return "FALTA"
    for tipo, chaves in PADROES_OCORRENCIA:
        if any(k in oc for k in chaves):
            return tipo
    return None


@dataclass
class Jornada:
    entrada: int  # minutos desde 00:00
    saida: int  # pode passar de 1440 (turno noturno)
    intervalo: int

    @property
    def carga(self) -> int:
        return max(0, self.saida - self.entrada - self.intervalo)


def jornada_do_dia(dia, colab) -> Jornada | None:
    hp = [h for h in (dia.horario_previsto or []) if h]
    if len(hp) >= 2:
        mins = []
        off = 0
        for h in hp:
            m = hhmm_para_min(h) + off
            if mins and m <= mins[-1]:
                off += 1440
                m += 1440
            mins.append(m)
        intervalo = sum(mins[i + 1] - mins[i] for i in range(1, len(mins) - 1, 2))
        return Jornada(mins[0], mins[-1], intervalo)
    if colab.entrada and colab.saida:
        e = colab.entrada.hour * 60 + colab.entrada.minute
        s = colab.saida.hour * 60 + colab.saida.minute
        if s <= e:
            s += 1440
        return Jornada(e, s, colab.intervalo_min or 0)
    return None


CLASSIF_GESTOR_PARA_TIPO = {
    "FALTA_INJUSTIFICADA": "FALTA_INJUSTIFICADA",
    "ATESTADO": "ATESTADO",
    "FOLGA": "FOLGA",
    "COMPENSACAO": "COMPENSACAO",
    "FERIAS": "FERIAS",
}


def calcular_dia(dia, colab, cfg, feriados: set[date]) -> None:
    """Preenche os campos calculados de `dia` (não salva)."""
    horas = [m["h"] for m in (dia.marcacoes or [])]
    tipo_oc = classificar_ocorrencia(dia.ocorrencia)
    dia.eh_feriado = dia.data in feriados
    dia.eh_domingo = dia.data.weekday() == 6

    for campo in ("previsto_min", "trabalhado_min", "atraso_min", "saida_antecipada_min", "debito_min",
                  "he_min", "he_folga_min", "feriado_min", "noturno_min"):
        setattr(dia, campo, 0)
    dia.intervalo_min = None
    dia.sugestao = ""

    # 1) tipo do dia
    if dia.classificacao_gestor and dia.classificacao_gestor != "TRABALHOU":
        dia.tipo_dia = CLASSIF_GESTOR_PARA_TIPO[dia.classificacao_gestor]
    elif horas:
        dia.tipo_dia = "INCOMPLETO" if len(horas) % 2 else "TRABALHADO"
    elif tipo_oc:
        dia.tipo_dia = tipo_oc
    elif dia.eh_feriado:
        dia.tipo_dia = "FERIADO"
    else:
        dia.tipo_dia = "SEM_REGISTRO"

    jornada = jornada_do_dia(dia, colab)
    if dia.tipo_dia in ("FALTA", "FALTA_INJUSTIFICADA") and jornada:
        dia.previsto_min = jornada.carga
        dia.debito_min = jornada.carga if dia.tipo_dia == "FALTA_INJUSTIFICADA" else 0

    if not horas:
        return

    dts = montar_datetimes(dia.data, horas)
    intervalos = pares(dts)
    dia.trabalhado_min = sum(int((b - a).total_seconds() // 60) for a, b in intervalos)
    dia.noturno_min = minutos_noturnos(intervalos, cfg.prorrogacao_noturna)
    if len(intervalos) >= 2:
        dia.intervalo_min = max(int((intervalos[i + 1][0] - intervalos[i][1]).total_seconds() // 60)
                                for i in range(len(intervalos) - 1))
    elif len(intervalos) == 1:
        dia.intervalo_min = 0

    if dia.tipo_dia == "INCOMPLETO":
        return

    dia_de_folga = tipo_oc in ("FOLGA", "COMPENSACAO", "FERIADO") or dia.classificacao_gestor in ("FOLGA", "COMPENSACAO")
    feriado_trabalhado = dia.eh_feriado and not (colab.escala == "12X36" and cfg.feriado_12x36_compensado)

    if feriado_trabalhado:
        dia.feriado_min = dia.trabalhado_min
        return
    if dia_de_folga:
        dia.he_folga_min = dia.trabalhado_min
        return
    if not jornada:
        return

    dia.previsto_min = jornada.carga
    base = datetime.combine(dia.data, time(0, 0))
    prev_ini = base + timedelta(minutes=jornada.entrada)
    prev_fim = base + timedelta(minutes=jornada.saida)
    dev_ent = int((dts[0] - prev_ini).total_seconds() // 60)  # + = chegou atrasado
    dev_sai = int((dts[-1] - prev_fim).total_seconds() // 60)  # - = saiu antes
    saldo = dia.trabalhado_min - dia.previsto_min

    tol_m, tol_d = cfg.tolerancia_marcacao_min, cfg.tolerancia_diaria_min
    dentro_tolerancia = (abs(dev_ent) <= tol_m and abs(dev_sai) <= tol_m and abs(dev_ent) + abs(dev_sai) <= tol_d)
    if dentro_tolerancia and abs(saldo) <= tol_d:
        return
    dia.atraso_min = max(0, dev_ent) if max(0, dev_ent) > tol_m else 0
    dia.saida_antecipada_min = max(0, -dev_sai) if max(0, -dev_sai) > tol_m else 0
    if saldo > tol_d:
        dia.he_min = saldo
    elif saldo < -tol_d:
        dia.debito_min = -saldo


# ───────────────────────── detecção de inconsistências ─────────────────────────

@dataclass
class Achado:
    tipo: str
    chave: str
    data_inicio: date
    data_fim: date
    quantidade: int
    descricao: str
    dias: list = field(default_factory=list)  # objetos DiaPonto (evidência)
    destaque: list = field(default_factory=list)  # datas violadoras


def _mesmo_mes(d: date, comp: date) -> bool:
    return d.year == comp.year and d.month == comp.month


def _trabalhou(dia) -> bool:
    return dia is not None and bool(dia.marcacoes) and dia.trabalhado_min > 0


def _fim_jornada(dia):
    horas = [m["h"] for m in dia.marcacoes]
    return montar_datetimes(dia.data, horas)[-1]


def _ini_jornada(dia):
    return datetime.combine(dia.data, time(0, 0)) + timedelta(minutes=hhmm_para_min(dia.marcacoes[0]["h"]))


DIAS_SEMANA = ["seg", "ter", "qua", "qui", "sex", "sáb", "dom"]


def fmt(d: date) -> str:
    return f"{d:%d/%m/%Y} ({DIAS_SEMANA[d.weekday()]})"


def sugerir_sem_registro(dia, por_data: dict, colab) -> tuple[str, str]:
    """Devolve (tipo_sugerido, texto). Para 12x36, presume folga ao lado de plantão."""
    d = dia.data
    ant, prox = por_data.get(d - timedelta(days=1)), por_data.get(d + timedelta(days=1))
    if colab.escala == "12X36" and (_trabalhou(ant) or _trabalhou(prox)):
        return "FOLGA", "Folga presumida da escala 12x36"
    segunda = d - timedelta(days=d.weekday())
    trabalhados = sum(1 for i in range(7) if _trabalhou(por_data.get(segunda + timedelta(days=i))))
    limite = 5 if colab.escala == "5X2" else 6
    if trabalhados >= limite:
        return "", f"Provável folga (semana com {trabalhados} dias trabalhados)"
    return "", "Possível falta — semana com poucos dias trabalhados"


def detectar_inconsistencias(colab, dias: list, competencia: date, cfg, ajustes_por_data: set[date]) -> list[Achado]:
    """`dias` deve estar ordenado por data e pode incluir meses anteriores (contexto)."""
    achados: list[Achado] = []
    por_data = {d.data: d for d in dias}
    do_mes = [d for d in dias if _mesmo_mes(d.data, competencia)]
    cid = colab.pk
    comp_txt = f"{competencia:%Y-%m}"

    # Escala não cadastrada
    if do_mes and not (colab.entrada and colab.saida) and not any(d.horario_previsto for d in do_mes):
        achados.append(Achado(
            "ESCALA_NAO_CADASTRADA", f"ESC:{cid}:{comp_txt}", do_mes[0].data, do_mes[-1].data, 0,
            f"{colab.nome} não possui jornada contratual cadastrada nem horário previsto na folha de ponto. "
            "Atrasos, horas extras e banco de horas não puderam ser apurados.", do_mes[:1], []))

    atrasos = []
    for d in do_mes:
        tipo = d.tipo_efetivo
        # HE acima do limite / HE em 12x36
        if colab.escala == "12X36" and (d.he_min > 0 or d.he_folga_min > 0):
            q = d.he_min + d.he_folga_min
            extra = "plantão extra em dia de folga" if d.he_folga_min else "excedente da jornada do plantão"
            achados.append(Achado(
                "HE_12X36", f"HE12:{cid}:{d.data}", d.data, d.data, q,
                f"{colab.nome} (escala 12x36) registrou {min_para_hhmm(q)} de hora extra em {fmt(d.data)} — {extra}. "
                f"Marcações: {d.marcacoes_texto}.", [d], [d.data]))
        elif d.he_min > cfg.limite_he_diario_min:
            achados.append(Achado(
                "HE_ACIMA_LIMITE", f"HE:{cid}:{d.data}", d.data, d.data, d.he_min,
                f"{colab.nome} fez {min_para_hhmm(d.he_min)} de hora extra em {fmt(d.data)} "
                f"(limite {min_para_hhmm(cfg.limite_he_diario_min)}). Trabalhado {min_para_hhmm(d.trabalhado_min)} "
                f"x previsto {min_para_hhmm(d.previsto_min)}. Marcações: {d.marcacoes_texto}.", [d], [d.data]))

        # Intrajornada
        if tipo == "TRABALHADO" and d.intervalo_min is not None:
            minimo = 0
            if d.trabalhado_min > 360:
                minimo = cfg.intrajornada_min
            elif d.trabalhado_min > 240:
                minimo = cfg.intrajornada_curta_min
            if minimo and d.intervalo_min < minimo:
                achados.append(Achado(
                    "INTRAJORNADA", f"INTRA:{cid}:{d.data}", d.data, d.data, minimo - d.intervalo_min,
                    f"{colab.nome} teve intervalo de {d.intervalo_min} min em {fmt(d.data)} para jornada de "
                    f"{min_para_hhmm(d.trabalhado_min)} (mínimo {minimo} min). Marcações: {d.marcacoes_texto}.",
                    [d], [d.data]))

        # Interjornada (com o último dia trabalhado anterior, mesmo de outro mês)
        d.interjornada_min = None
        if _trabalhou(d) and tipo == "TRABALHADO":
            for back in (1, 2):
                ant = por_data.get(d.data - timedelta(days=back))
                if _trabalhou(ant) and len(ant.marcacoes) % 2 == 0:
                    gap = int((_ini_jornada(d) - _fim_jornada(ant)).total_seconds() // 60)
                    if gap >= 0:
                        d.interjornada_min = gap
                        if gap < cfg.interjornada_min:
                            achados.append(Achado(
                                "INTERJORNADA", f"INTER:{cid}:{d.data}", ant.data, d.data, cfg.interjornada_min - gap,
                                f"{colab.nome} teve apenas {min_para_hhmm(gap)} de descanso entre a saída de "
                                f"{fmt(ant.data)} ({ant.marcacoes[-1]['h']}) e a entrada de {fmt(d.data)} "
                                f"({d.marcacoes[0]['h']}). Mínimo legal: {min_para_hhmm(cfg.interjornada_min)}.",
                                [ant, d], [d.data]))
                    break

        if d.atraso_min > 0:
            atrasos.append(d)

        # Pendências para o gestor
        if not d.classificacao_gestor:
            if tipo == "FALTA":
                achados.append(Achado(
                    "FALTA_CONFIRMAR", f"FALTA:{cid}:{d.data}", d.data, d.data, d.previsto_min,
                    f"{colab.nome} — falta registrada em {fmt(d.data)} (ocorrência: '{d.ocorrencia or '—'}'). "
                    "Gestor deve confirmar: falta injustificada, atestado, folga ou compensação.", [d], [d.data]))
            elif tipo == "SEM_REGISTRO":
                achados.append(Achado(
                    "SEM_REGISTRO", f"SEMREG:{cid}:{d.data}", d.data, d.data, 0,
                    f"{colab.nome} — nenhum registro de ponto nem ocorrência em {fmt(d.data)}. "
                    f"Sugestão: {d.sugestao or '—'}. Gestor deve informar se foi folga, falta, atestado "
                    "ou se trabalhou (informando os horários).", [d], [d.data]))
            elif tipo == "INCOMPLETO":
                achados.append(Achado(
                    "MARCACAO_INCOMPLETA", f"INCOMP:{cid}:{d.data}", d.data, d.data, len(d.marcacoes),
                    f"{colab.nome} — {len(d.marcacoes)} marcação(ões) em {fmt(d.data)} ({d.marcacoes_texto}); "
                    "número ímpar indica batida faltante. Gestor deve informar o horário correto.", [d], [d.data]))

        # Ajuste manual sem motivo
        if any(m.get("ajustada") for m in d.marcacoes) and not d.motivo_ajuste and d.data not in ajustes_por_data:
            achados.append(Achado(
                "AJUSTE_SEM_MOTIVO", f"AJ:{cid}:{d.data}", d.data, d.data,
                sum(1 for m in d.marcacoes if m.get("ajustada")),
                f"{colab.nome} — marcação(ões) incluída(s)/alterada(s) manualmente em {fmt(d.data)} "
                f"({d.marcacoes_texto}; * = ajustada) sem motivo de ajuste importado.", [d], [d.data]))

    if atrasos:
        total = sum(d.atraso_min for d in atrasos)
        lista = "; ".join(f"{d.data:%d/%m} +{d.atraso_min}min" for d in atrasos)
        achados.append(Achado(
            "ATRASOS_MES", f"ATR:{cid}:{comp_txt}", atrasos[0].data, atrasos[-1].data, total,
            f"{colab.nome} acumulou {min_para_hhmm(total)} de atraso na entrada em {len(atrasos)} dia(s) no mês: {lista}.",
            atrasos, [d.data for d in atrasos]))

    # Dias consecutivos trabalhados
    seq: list = []
    def fechar_seq(seq):
        if len(seq) > cfg.max_dias_consecutivos:
            viol = [x for x in seq[cfg.max_dias_consecutivos:] if _mesmo_mes(x.data, competencia)]
            if viol:
                achados.append(Achado(
                    "DIAS_CONSECUTIVOS", f"CONS:{cid}:{seq[0].data}:{comp_txt}", seq[0].data, seq[-1].data, len(seq),
                    f"{colab.nome} trabalhou {len(seq)} dias consecutivos, de {fmt(seq[0].data)} a {fmt(seq[-1].data)}, "
                    f"sem folga. Dias acima do limite de {cfg.max_dias_consecutivos}: "
                    + ", ".join(f"{x.data:%d/%m}" for x in viol) + ".", list(seq), [x.data for x in viol]))
    for d in dias:
        if _trabalhou(d) and seq and d.data == seq[-1].data + timedelta(days=1):
            seq.append(d)
        else:
            fechar_seq(seq)
            seq = [d] if _trabalhou(d) else []
    fechar_seq(seq)

    # Domingos consecutivos trabalhados
    domingos = [d for d in dias if d.data.weekday() == 6]
    seq = []
    def fechar_dom(seq):
        if len(seq) > cfg.max_domingos_consecutivos:
            viol = [x for x in seq[cfg.max_domingos_consecutivos:] if _mesmo_mes(x.data, competencia)]
            if viol:
                achados.append(Achado(
                    "DOMINGOS_CONSECUTIVOS", f"DOM:{cid}:{seq[0].data}:{comp_txt}", seq[0].data, seq[-1].data, len(seq),
                    f"{colab.nome} trabalhou {len(seq)} domingos consecutivos: "
                    + ", ".join(f"{x.data:%d/%m/%Y}" for x in seq)
                    + f". Limite configurado: {cfg.max_domingos_consecutivos}.", list(seq), [x.data for x in viol]))
    for d in domingos:
        if _trabalhou(d) and seq and d.data == seq[-1].data + timedelta(days=7):
            seq.append(d)
        else:
            fechar_dom(seq)
            seq = [d] if _trabalhou(d) else []
    fechar_dom(seq)

    return achados


# ───────────────────────── resumo para folha ─────────────────────────

def resumo_mes(colab, dias_mes: list, compensacoes: list, cfg, saldo_banco_anterior: int = 0) -> dict:
    from decimal import Decimal

    r = {
        "dias_trabalhados": 0, "faltas_injustificadas": 0, "faltas_pendentes": 0, "atestados": 0,
        "atraso_min": 0, "saida_antecipada_min": 0, "debito_min": 0, "he50_min": 0, "he100_min": 0,
        "feriado_dobro_min": 0, "feriado_pendente_min": 0, "noturno_min": 0, "noturno_reduzido_min": 0.0,
        "intra_suprimida_min": 0, "inter_suprimida_min": 0, "dsr_perdidos": 0,
    }
    semanas_falta = set()
    for d in dias_mes:
        t = d.tipo_efetivo
        if _trabalhou(d):
            r["dias_trabalhados"] += 1
        if t == "FALTA_INJUSTIFICADA":
            r["faltas_injustificadas"] += 1
            semanas_falta.add(d.data.isocalendar()[:2])
        elif t in ("FALTA", "SEM_REGISTRO", "INCOMPLETO") and not d.classificacao_gestor:
            r["faltas_pendentes"] += 1
        elif t == "ATESTADO":
            r["atestados"] += 1
        r["atraso_min"] += d.atraso_min
        r["saida_antecipada_min"] += d.saida_antecipada_min
        r["debito_min"] += d.debito_min if t != "FALTA_INJUSTIFICADA" else 0
        r["he50_min"] += d.he_min
        r["he100_min"] += d.he_folga_min
        r["noturno_min"] += d.noturno_min
        if t == "TRABALHADO" and d.intervalo_min is not None:
            minimo = cfg.intrajornada_min if d.trabalhado_min > 360 else (cfg.intrajornada_curta_min if d.trabalhado_min > 240 else 0)
            if minimo and d.intervalo_min < minimo:
                # pagamento do período suprimido tomando como base 1h (art. 71 §4º)
                r["intra_suprimida_min"] += (60 if minimo == cfg.intrajornada_min else 15) - d.intervalo_min
        if d.interjornada_min is not None and d.interjornada_min < cfg.interjornada_min:
            r["inter_suprimida_min"] += cfg.interjornada_min - d.interjornada_min
    for c in compensacoes:
        if c.status == "VENCIDO":
            r["feriado_dobro_min"] += c.minutos_trabalhados
        elif c.status == "PENDENTE":
            r["feriado_pendente_min"] += c.minutos_trabalhados
    r["dsr_perdidos"] = len(semanas_falta)
    r["noturno_reduzido_min"] = round(noturno_reduzido(r["noturno_min"]), 1)
    r["banco_credito_min"] = r["he50_min"]
    r["banco_debito_min"] = r["debito_min"]
    r["banco_saldo_mes_min"] = r["he50_min"] - r["debito_min"]
    r["banco_saldo_anterior_min"] = saldo_banco_anterior
    r["banco_saldo_final_min"] = saldo_banco_anterior + r["banco_saldo_mes_min"]

    # Valores (estimativa para conferência — depende da CCT e da base de cálculo da folha)
    sal = colab.salario_base
    r["salario_base"] = sal
    if sal:
        vh = Decimal(sal) / Decimal(colab.horas_mensais or 220)
        vd = Decimal(sal) / Decimal(30)
        h = lambda m: Decimal(m) / Decimal(60)
        p50 = 1 + Decimal(cfg.he_dia_util_pct) / 100
        p100 = 1 + Decimal(cfg.he_folga_pct) / 100
        no_banco = cfg.he_vai_para_banco
        r["valor_hora"] = vh.quantize(Decimal("0.01"))
        r["v_he50"] = Decimal(0) if no_banco else (vh * p50 * h(r["he50_min"])).quantize(Decimal("0.01"))
        r["v_he100"] = (vh * p100 * h(r["he100_min"])).quantize(Decimal("0.01"))
        r["v_feriado"] = (vh * 2 * h(r["feriado_dobro_min"])).quantize(Decimal("0.01"))
        r["v_noturno"] = (vh * Decimal(cfg.adicional_noturno_pct) / 100 * Decimal(r["noturno_reduzido_min"]) / 60).quantize(Decimal("0.01"))
        r["v_intra"] = (vh * p50 * h(r["intra_suprimida_min"])).quantize(Decimal("0.01"))
        r["v_inter"] = (vh * p50 * h(r["inter_suprimida_min"])).quantize(Decimal("0.01"))
        r["v_desc_faltas"] = (vd * r["faltas_injustificadas"]).quantize(Decimal("0.01"))
        r["v_desc_dsr"] = (vd * r["dsr_perdidos"]).quantize(Decimal("0.01"))
        r["v_desc_atrasos"] = Decimal(0) if no_banco else (vh * h(r["debito_min"])).quantize(Decimal("0.01"))
        r["v_proventos"] = sum(r[k] for k in ("v_he50", "v_he100", "v_feriado", "v_noturno", "v_intra", "v_inter"))
        r["v_descontos"] = r["v_desc_faltas"] + r["v_desc_dsr"] + r["v_desc_atrasos"]
    return r


def extrair_horas_texto(s: str) -> list[str]:
    return [f"{int(h):02d}:{m}" for h, m in re.findall(r"\b([01]?\d|2[0-3])[:hH]([0-5]\d)\b", s or "")]
