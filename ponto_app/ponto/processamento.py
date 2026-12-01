"""Orquestra o recálculo: dias → compensação de feriados → inconsistências."""
from __future__ import annotations

from collections import Counter
from datetime import date, timedelta

from django.db import transaction
from django.utils import timezone

from . import engine
from .models import (
    AjustePonto, Colaborador, CompensacaoFeriado, Configuracao, DiaPonto, Feriado, Inconsistencia,
)

CONTEXTO_DIAS = 70  # dias anteriores à competência usados para sequências/interjornada


def primeiro_dia(d: date) -> date:
    return d.replace(day=1)


def ultimo_dia(d: date) -> date:
    prox = (d.replace(day=28) + timedelta(days=4)).replace(day=1)
    return prox - timedelta(days=1)


def competencias_de(colab: Colaborador) -> list[date]:
    datas = colab.dias.dates("data", "month")
    return [primeiro_dia(d) for d in datas]


def _compensacoes(colab, dias, feriados_map, cfg):
    """Casa cada feriado trabalhado com uma folga compensatória posterior."""
    por_data = {d.data: d for d in dias}
    ultima_data = dias[-1].data if dias else None
    existentes = {c.feriado_id: c for c in CompensacaoFeriado.objects.filter(colaborador=colab)}
    usados = {c.dia_compensacao_id for c in existentes.values() if c.dia_compensacao_id}
    vistos = set()

    for d in dias:
        if not (d.data in feriados_map and engine._trabalhou(d)):
            continue
        feriado = feriados_map[d.data]
        vistos.add(feriado.pk)
        c = existentes.get(feriado.pk) or CompensacaoFeriado(colaborador=colab, feriado=feriado)
        c.dia_trabalhado = d
        c.minutos_trabalhados = d.trabalhado_min
        c.prazo = d.data + timedelta(days=cfg.prazo_compensacao_feriado_dias)
        if c.status == "PAGO":
            c.save()
            continue
        if colab.escala == "12X36" and cfg.feriado_12x36_compensado:
            c.status = "ISENTO_12X36"
            c.save()
            continue
        if c.origem == "MANUAL" and c.data_compensacao:
            c.status = "COMPENSADO"
            c.save()
            continue
        # procura folga compensatória ainda não usada dentro do prazo
        achou = None
        if c.dia_compensacao_id and c.dia_compensacao_id in {x.pk for x in dias}:
            achou = next(x for x in dias if x.pk == c.dia_compensacao_id)
            if achou.tipo_efetivo != "COMPENSACAO" and "FERIADO" not in engine.normalizar(achou.ocorrencia):
                usados.discard(achou.pk)
                achou = None
        if not achou:
            cursor = d.data + timedelta(days=1)
            while cursor <= c.prazo:
                x = por_data.get(cursor)
                if x and x.pk not in usados and not engine._trabalhou(x):
                    oc = engine.normalizar(x.ocorrencia)
                    if x.tipo_efetivo == "COMPENSACAO" or ("FERIADO" in oc and x.data not in feriados_map):
                        achou = x
                        break
                cursor += timedelta(days=1)
        if achou:
            usados.add(achou.pk)
            c.dia_compensacao = achou
            c.data_compensacao = achou.data
            c.origem = "AUTOMATICO"
            c.status = "COMPENSADO"
        else:
            c.dia_compensacao = None
            c.data_compensacao = None
            c.status = "VENCIDO" if ultima_data and ultima_data > c.prazo else "PENDENTE"
        c.save()

    # feriados que deixaram de ser trabalhados (reimportação corrigida)
    CompensacaoFeriado.objects.filter(colaborador=colab).exclude(feriado_id__in=vistos).exclude(origem="MANUAL").delete()


@transaction.atomic
def processar_colaborador(colab: Colaborador, competencias: list[date] | None = None) -> int:
    cfg = Configuracao.atual()
    feriados_map = {f.data: f for f in Feriado.objects.all()}
    feriados = set(feriados_map)
    dias = list(colab.dias.order_by("data"))
    if not dias:
        return 0

    for d in dias:
        engine.calcular_dia(d, colab, cfg, feriados)
    por_data = {d.data: d for d in dias}
    if colab.escala == "12X36":
        # 12x36: trabalho em dois dias civis seguidos = um deles é plantão extra (dobra).
        # O plantão regular segue a paridade dominante (dia sim, dia não) dentro de cada mês.
        paridade = {}
        for comp_mes in {primeiro_dia(d.data) for d in dias}:
            cont = Counter(d.data.toordinal() % 2 for d in dias
                           if primeiro_dia(d.data) == comp_mes and engine._trabalhou(d))
            paridade[comp_mes] = cont.most_common(1)[0][0] if cont else None
        for d in dias:
            ant = por_data.get(d.data - timedelta(days=1))
            prox = por_data.get(d.data + timedelta(days=1))
            colado = engine._trabalhou(ant) or engine._trabalhou(prox)
            fora_da_escala = paridade.get(primeiro_dia(d.data)) not in (None, d.data.toordinal() % 2)
            if (d.tipo_dia == "TRABALHADO" and colado and fora_da_escala and not d.eh_feriado
                    and d.classificacao_gestor != "TRABALHOU"):
                d.he_folga_min, d.he_min, d.previsto_min = d.trabalhado_min, 0, 0
                d.atraso_min = d.saida_antecipada_min = d.debito_min = 0
    for d in dias:
        if d.tipo_dia == "SEM_REGISTRO" and not d.classificacao_gestor:
            tipo, texto = engine.sugerir_sem_registro(d, por_data, colab)
            d.sugestao = texto
            if tipo:
                d.tipo_dia = tipo

    _compensacoes(colab, dias, feriados_map, cfg)

    competencias = competencias or sorted({primeiro_dia(d.data) for d in dias})
    ajustes = set(AjustePonto.objects.filter(colaborador=colab, data__isnull=False).values_list("data", flat=True))
    total = 0
    for comp in competencias:
        inicio = comp - timedelta(days=CONTEXTO_DIAS)
        janela = [d for d in dias if inicio <= d.data <= ultimo_dia(comp)]
        achados = engine.detectar_inconsistencias(colab, janela, comp, cfg, ajustes)

        # feriados pendentes/vencidos com data no mês
        for c in CompensacaoFeriado.objects.filter(
            colaborador=colab, status__in=["PENDENTE", "VENCIDO"],
            feriado__data__year=comp.year, feriado__data__month=comp.month,
        ).select_related("feriado", "dia_trabalhado"):
            situacao = (f"prazo vencido em {c.prazo:%d/%m/%Y} sem folga compensatória — pagar em dobro"
                        if c.status == "VENCIDO" else f"compensar até {c.prazo:%d/%m/%Y}")
            achados.append(engine.Achado(
                "FERIADO_PENDENTE", f"FER:{colab.pk}:{c.feriado.data}", c.feriado.data, c.feriado.data,
                c.minutos_trabalhados,
                f"{colab.nome} trabalhou {engine.min_para_hhmm(c.minutos_trabalhados)} no feriado "
                f"{c.feriado.nome} ({engine.fmt(c.feriado.data)}) — {situacao}.",
                [c.dia_trabalhado], [c.feriado.data]))

        chaves = set()
        for a in achados:
            chaves.add(a.chave)
            inc, criada = Inconsistencia.objects.get_or_create(
                chave=a.chave,
                defaults=dict(colaborador=colab, competencia=comp, tipo=a.tipo, data_inicio=a.data_inicio,
                              data_fim=a.data_fim, quantidade=a.quantidade, descricao=a.descricao),
            )
            if not criada:
                inc.competencia, inc.tipo = comp, a.tipo
                inc.data_inicio, inc.data_fim = a.data_inicio, a.data_fim
                inc.quantidade, inc.descricao = a.quantidade, a.descricao
                inc.ativa = True
            inc.dias_destaque = [x.isoformat() for x in a.destaque]
            inc.save()
            # os dias de contexto (meses anteriores) também viram evidência
            inc.dias.set([x for x in a.dias if x.pk])
            total += 1
        (Inconsistencia.objects.filter(colaborador=colab, competencia=comp, ativa=True)
         .exclude(chave__in=chaves).update(ativa=False, atualizado_em=timezone.now()))

    DiaPonto.objects.bulk_update(dias, [
        "tipo_dia", "sugestao", "previsto_min", "trabalhado_min", "atraso_min", "saida_antecipada_min",
        "debito_min", "he_min", "he_folga_min", "feriado_min", "noturno_min", "intervalo_min",
        "interjornada_min", "eh_feriado", "eh_domingo",
    ])
    return total


def processar_todos(colaboradores=None) -> int:
    qs = colaboradores if colaboradores is not None else Colaborador.objects.filter(dias__isnull=False).distinct()
    return sum(processar_colaborador(c) for c in qs)


def saldo_banco_anterior(colab: Colaborador, competencia: date) -> int:
    from django.db.models import Sum

    agg = colab.dias.filter(data__lt=competencia).aggregate(c=Sum("he_min"), d=Sum("debito_min"))
    return (agg["c"] or 0) - (agg["d"] or 0)


def resumo(colab: Colaborador, competencia: date) -> dict:
    cfg = Configuracao.atual()
    dias = list(colab.dias.filter(data__gte=competencia, data__lte=ultimo_dia(competencia)).order_by("data"))
    comps = list(CompensacaoFeriado.objects.filter(
        colaborador=colab, feriado__data__year=competencia.year, feriado__data__month=competencia.month))
    return engine.resumo_mes(colab, dias, comps, cfg, saldo_banco_anterior(colab, competencia))


CONFERENCIA = [
    ("HE 50%", ("EXTRA",), ("100",), "he50_min", "h"),
    ("HE 100%", ("EXTRA", "100"), (), "he100_min", "h"),
    ("Adicional noturno", ("NOTURN",), (), "noturno_reduzido_min", "h"),
    ("Faltas (dias)", ("FALTA",), ("DSR",), "faltas_injustificadas", "d"),
]


def conferencia_folha(colab: Colaborador, competencia: date, r: dict) -> list[dict]:
    """Compara a referência (horas/dias) das rubricas da folha com o apurado no ponto."""
    itens = list(colab.folha.filter(competencia=competencia))
    if not itens:
        return []
    out = []
    for rotulo, inclui, exclui, chave, unidade in CONFERENCIA:
        sel = [i for i in itens if all(k in engine.normalizar(i.descricao) for k in inclui)
               and not any(k in engine.normalizar(i.descricao) for k in exclui)]
        folha = float(sum((i.referencia or 0) for i in sel))
        ponto = float(r.get(chave) or 0)
        if unidade == "h":
            ponto = round(ponto / 60, 2)
        if not sel and not ponto:
            continue
        out.append({"rubrica": rotulo, "folha": folha if sel else None, "ponto": ponto,
                    "dif": round(ponto - folha, 2), "itens": ", ".join(i.descricao for i in sel) or "não lançado na folha"})
    return out
