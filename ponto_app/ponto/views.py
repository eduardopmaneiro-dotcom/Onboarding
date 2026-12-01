from __future__ import annotations

from collections import Counter, defaultdict
from datetime import date

from django.contrib import messages
from django.contrib.auth.decorators import login_required
from django.core.exceptions import PermissionDenied
from django.db.models import Count, Q
from django.http import FileResponse, Http404, HttpResponse
from django.shortcuts import get_object_or_404, redirect, render
from django.utils import timezone
from django.views.decorators.http import require_POST

from . import importadores, relatorios
from .engine import DIAS_SEMANA, extrair_horas_texto
from .forms import (
    ColaboradorForm, ConfiguracaoForm, ConfirmacaoGestorForm, FeriadoForm, ImportacaoForm, TratativaForm,
)
from .models import (
    TIPO_INCONSISTENCIA, TIPOS_CONFIRMACAO_GESTOR, CompensacaoFeriado, Configuracao, DiaPonto, Feriado,
    Importacao, Inconsistencia, Setor, Unidade, registrar,
)
from .permissoes import colaboradores_visiveis, perfil, pode
from .processamento import conferencia_folha, primeiro_dia, processar_colaborador, resumo, ultimo_dia


def exige(acao):
    def deco(fn):
        @login_required
        def wrap(request, *a, **kw):
            if not pode(request.user, acao):
                raise PermissionDenied("Seu perfil não tem permissão para esta ação.")
            return fn(request, *a, **kw)
        wrap.__name__ = fn.__name__
        return wrap
    return deco


def competencia_atual(request) -> date:
    v = request.GET.get("comp")
    if v:
        try:
            a, m = v.split("-")[:2]
            request.session["comp"] = f"{int(a):04d}-{int(m):02d}"
        except ValueError:
            pass
    v = request.session.get("comp")
    if v:
        a, m = v.split("-")
        return date(int(a), int(m), 1)
    ult = DiaPonto.objects.order_by("-data").values_list("data", flat=True).first()
    return primeiro_dia(ult or timezone.localdate())


def competencias_disponiveis():
    return [primeiro_dia(d) for d in DiaPonto.objects.dates("data", "month", order="DESC")]


def filtrar_incs(request, comp):
    colabs = colaboradores_visiveis(request.user)
    qs = (Inconsistencia.objects.filter(ativa=True, competencia=comp, colaborador__in=colabs)
          .select_related("colaborador", "colaborador__unidade", "colaborador__setor", "tratado_por"))
    f = request.GET
    if f.get("unidade"):
        qs = qs.filter(colaborador__unidade_id=f["unidade"])
    if f.get("setor"):
        qs = qs.filter(colaborador__setor_id=f["setor"])
    if f.get("tipo"):
        qs = qs.filter(tipo=f["tipo"])
    if f.get("status"):
        qs = qs.filter(status=f["status"])
    if f.get("q"):
        qs = qs.filter(Q(colaborador__nome__icontains=f["q"]) | Q(colaborador__matricula__icontains=f["q"]))
    return qs.order_by("colaborador__unidade__nome", "colaborador__setor__nome", "colaborador__nome", "data_inicio")


def ctx_filtros(request, comp):
    return {
        "comp": comp, "comps": competencias_disponiveis(), "unidades": Unidade.objects.all(),
        "setores": Setor.objects.select_related("unidade"), "tipos": TIPO_INCONSISTENCIA, "f": request.GET,
    }


# ───────────────────────── painel ─────────────────────────

@login_required
def painel(request):
    comp = competencia_atual(request)
    incs = filtrar_incs(request, comp)
    por_tipo = dict(incs.values_list("tipo").annotate(n=Count("id")).values_list("tipo", "n"))
    pend = incs.filter(tipo__in=TIPOS_CONFIRMACAO_GESTOR, status="ABERTA").count()
    por_setor = (incs.values("colaborador__unidade__nome", "colaborador__setor__nome")
                 .annotate(n=Count("id")).order_by("-n")[:12])
    top = (incs.values("colaborador__id", "colaborador__nome").annotate(n=Count("id")).order_by("-n")[:10])
    colabs = colaboradores_visiveis(request.user)
    feriados = CompensacaoFeriado.objects.filter(colaborador__in=colabs, status__in=["PENDENTE", "VENCIDO"]).count()
    return render(request, "ponto/painel.html", {
        **ctx_filtros(request, comp),
        "total": incs.count(), "abertas": incs.filter(status="ABERTA").count(), "pend": pend, "feriados": feriados,
        "por_tipo": [(t, lbl, por_tipo.get(t, 0)) for t, lbl in TIPO_INCONSISTENCIA],
        "por_setor": por_setor, "top": top, "colabs_mes": colabs.filter(
            dias__data__gte=comp, dias__data__lte=ultimo_dia(comp)).distinct().count(),
        "importacoes": Importacao.objects.all()[:8],
    })


# ───────────────────────── importação ─────────────────────────

@exige("importar")
def importar(request):
    resultados = []
    if request.method == "POST":
        form = ImportacaoForm(request.POST, request.FILES)
        if form.is_valid():
            tipo = form.cleaned_data["tipo"]
            comp = None
            if form.cleaned_data["competencia"]:
                a, m = form.cleaned_data["competencia"].split("-")[:2]
                comp = date(int(a), int(m), 1)
            for arq in form.cleaned_data["arquivos"]:
                resultados.append(_importar_arquivo(request, tipo, comp, arq))
    else:
        form = ImportacaoForm()
    return render(request, "ponto/importar.html", {"form": form, "resultados": resultados,
                                                   "importacoes": Importacao.objects.select_related("usuario")[:30]})


def _importar_arquivo(request, tipo, comp, arq):
    h = importadores.sha256(arq)
    dup = Importacao.objects.filter(tipo=tipo, sha256=h, status="OK").first()
    if dup:
        return {"arquivo": arq.name, "ok": False,
                "log": [f"Arquivo idêntico já importado em {timezone.localtime(dup.criado_em):%d/%m/%Y %H:%M} "
                        f"({dup.nome_original}). Use 'Reprocessar' se mudou alguma regra."]}
    imp = Importacao.objects.create(tipo=tipo, competencia=comp, arquivo=arq, nome_original=arq.name, sha256=h,
                                    usuario=request.user, status="PROCESSANDO")
    try:
        afetados, log = importadores.IMPORTADORES[tipo](imp, comp)
        n = 0
        for c in colaboradores_visiveis(request.user).filter(pk__in=afetados):
            n += processar_colaborador(c)
        if afetados:
            log.append(f"Análise concluída: {n} apontamento(s) ativo(s) para os colaboradores afetados.")
        imp.status = "OK"
    except importadores.ErroImportacao as e:
        log = [str(e)]
        imp.status = "ERRO"
    except Exception as e:  # noqa: BLE001 — registrar e seguir com os próximos arquivos
        log = [f"Erro inesperado ao ler o arquivo: {e.__class__.__name__}: {e}"]
        imp.status = "ERRO"
    imp.log = "\n".join(log)
    imp.save()
    registrar(request.user, f"IMPORTAR_{tipo}", imp, imp.log[:2000])
    return {"arquivo": arq.name, "ok": imp.status == "OK", "log": log, "id": imp.pk}


@login_required
def baixar_importacao(request, pk):
    imp = get_object_or_404(Importacao, pk=pk)
    if not (pode(request.user, "importar") or imp.dias.filter(colaborador__in=colaboradores_visiveis(request.user)).exists()):
        raise PermissionDenied
    registrar(request.user, "BAIXAR_ORIGINAL", imp)
    return FileResponse(imp.arquivo.open("rb"), as_attachment=True, filename=imp.nome_original)


@exige("importar")
@require_POST
def reprocessar(request):
    n = 0
    for c in colaboradores_visiveis(request.user).filter(dias__isnull=False).distinct():
        n += processar_colaborador(c)
    registrar(request.user, "REPROCESSAR", "todos", f"{n} apontamentos")
    messages.success(request, f"Reprocessamento concluído: {n} apontamento(s) ativo(s).")
    return redirect(request.POST.get("next") or "painel")


@exige("importar")
def modelo(request):
    resp = HttpResponse(relatorios.modelo_importacao(),
                        content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    resp["Content-Disposition"] = 'attachment; filename="modelo_importacao_ponto.xlsx"'
    return resp


# ───────────────────────── colaboradores ─────────────────────────

@login_required
def colaboradores(request):
    comp = competencia_atual(request)
    qs = colaboradores_visiveis(request.user)
    f = request.GET
    if f.get("q"):
        qs = qs.filter(Q(nome__icontains=f["q"]) | Q(matricula__icontains=f["q"]))
    if f.get("unidade"):
        qs = qs.filter(unidade_id=f["unidade"])
    if f.get("setor"):
        qs = qs.filter(setor_id=f["setor"])
    if f.get("escala"):
        qs = qs.filter(escala=f["escala"])
    qs = qs.annotate(n_incs=Count("inconsistencias", filter=Q(inconsistencias__competencia=comp,
                                                                inconsistencias__ativa=True), distinct=True))
    return render(request, "ponto/colaboradores.html", {**ctx_filtros(request, comp), "colaboradores": qs})


@login_required
def colaborador(request, pk):
    comp = competencia_atual(request)
    colab = get_object_or_404(colaboradores_visiveis(request.user), pk=pk)
    form = None
    if pode(request.user, "editar_cadastro"):
        if request.method == "POST":
            form = ColaboradorForm(request.POST, instance=colab)
            if form.is_valid():
                form.save()
                processar_colaborador(colab)
                registrar(request.user, "EDITAR_CADASTRO", colab, str(form.changed_data))
                messages.success(request, "Cadastro salvo e ponto reprocessado.")
                return redirect("colaborador", pk=pk)
        else:
            form = ColaboradorForm(instance=colab)
    dias = list(colab.dias.filter(data__gte=comp, data__lte=ultimo_dia(comp)).order_by("data"))
    incs = colab.inconsistencias.filter(competencia=comp, ativa=True)
    marcados = defaultdict(list)
    for i in incs:
        for d in i.dias_destaque:
            marcados[d].append(i)
    linhas = [{"d": d, "sem": DIAS_SEMANA[d.data.weekday()], "incs": marcados.get(d.data.isoformat(), [])} for d in dias]
    return render(request, "ponto/colaborador.html", {
        **ctx_filtros(request, comp), "c": colab, "form": form, "linhas": linhas, "incs": incs,
        "r": resumo(colab, comp) if dias else None,
        "feriados": colab.feriados.select_related("feriado").order_by("-feriado__data")[:12],
    })


# ───────────────────────── inconsistências ─────────────────────────

@login_required
def inconsistencias(request):
    comp = competencia_atual(request)
    incs = filtrar_incs(request, comp)
    return render(request, "ponto/inconsistencias.html", {**ctx_filtros(request, comp), "incs": incs,
                                                          "status_choices": Inconsistencia._meta.get_field("status").choices})


@login_required
def inconsistencia(request, pk):
    inc = get_object_or_404(Inconsistencia.objects.filter(colaborador__in=colaboradores_visiveis(request.user)), pk=pk)
    form = None
    if pode(request.user, "tratar"):
        if request.method == "POST":
            form = TratativaForm(request.POST)
            if form.is_valid():
                ant = inc.status
                inc.status = form.cleaned_data["status"]
                inc.tratativa = form.cleaned_data["tratativa"]
                inc.tratado_por, inc.tratado_em = request.user, timezone.now()
                inc.save()
                registrar(request.user, "TRATAR_INCONSISTENCIA", inc, f"{ant} → {inc.status}: {inc.tratativa}")
                messages.success(request, "Tratativa registrada.")
                return redirect("inconsistencia", pk=pk)
        else:
            form = TratativaForm(initial={"status": inc.status, "tratativa": inc.tratativa})
    destaque = set(inc.dias_destaque)
    dias = [{"d": d, "sem": DIAS_SEMANA[d.data.weekday()], "viol": d.data.isoformat() in destaque}
            for d in inc.dias.select_related("importacao").order_by("data")]
    return render(request, "ponto/inconsistencia.html", {"i": inc, "dias": dias, "form": form})


@login_required
def evidencia_pdf(request, pk):
    inc = get_object_or_404(Inconsistencia.objects.filter(colaborador__in=colaboradores_visiveis(request.user)), pk=pk)
    registrar(request.user, "GERAR_EVIDENCIA", inc)
    resp = HttpResponse(relatorios.pdf_evidencia(inc), content_type="application/pdf")
    resp["Content-Disposition"] = f'inline; filename="{relatorios._nome_evid(inc)}"'
    return resp


# ───────────────────────── confirmação com o gestor ─────────────────────────

@login_required
def pendencias(request):
    comp = competencia_atual(request)
    incs = filtrar_incs(request, comp).filter(tipo__in=TIPOS_CONFIRMACAO_GESTOR, status="ABERTA").prefetch_related("dias")
    itens = []
    for i in incs:
        d = i.dias.first()
        if d:
            itens.append({"i": i, "d": d, "sem": DIAS_SEMANA[d.data.weekday()]})
    return render(request, "ponto/pendencias.html", {**ctx_filtros(request, comp), "itens": itens,
                                                     "classif": ConfirmacaoGestorForm().fields["classificacao"].choices})


@exige("tratar")
@require_POST
def confirmar_pendencias(request):
    visiveis = colaboradores_visiveis(request.user)
    ids = request.POST.getlist("inc")
    afetados = set()
    feitos = erros = 0
    for iid in ids:
        inc = Inconsistencia.objects.filter(pk=iid, colaborador__in=visiveis).first()
        if not inc:
            continue
        classif = request.POST.get(f"classif_{iid}")
        if request.POST.get("acao") == "aceitar_sugestao" and not classif:
            d0 = inc.dias.first()
            if d0 and "folga" in (d0.sugestao or "").lower():
                classif = "FOLGA"
        if not classif:
            continue
        horarios = request.POST.get(f"horarios_{iid}", "")
        obs = request.POST.get(f"obs_{iid}", "")
        dia = inc.dias.first()
        if classif == "TRABALHOU":
            hs = extrair_horas_texto(horarios)
            existentes = [m for m in dia.marcacoes]
            horas_exist = {m["h"] for m in existentes}
            novas = existentes + [{"h": h, "ajustada": True} for h in hs if h not in horas_exist]
            if not hs or len(novas) < 2 or len(novas) % 2:
                erros += 1
                messages.error(request, f"{inc.colaborador.nome} {dia.data:%d/%m}: informe os horários de forma que o "
                                        "dia fique com marcações em pares (ex.: 08:00 12:00 13:00 17:00, ou só a "
                                        "batida que faltou).")
                continue
            dia.marcacoes = sorted(novas, key=lambda m: _ordem_marcacao(dia, m["h"], existentes))
            dia.motivo_ajuste = f"Informado pelo gestor {request.user.get_full_name() or request.user.username}: {obs}"[:255]
        dia.classificacao_gestor = classif
        dia.observacao_gestor = obs[:255]
        dia.save()
        inc.status = "CORRIGIDA" if classif == "TRABALHOU" else "JUSTIFICADA"
        if classif == "FALTA_INJUSTIFICADA":
            inc.status = "CONFIRMADA"
        inc.tratativa = f"Gestor classificou como: {dict(ConfirmacaoGestorForm().fields['classificacao'].choices)[classif]}" \
                        + (f" — horários {horarios}" if classif == "TRABALHOU" else "") + (f" — {obs}" if obs else "")
        inc.tratado_por, inc.tratado_em = request.user, timezone.now()
        inc.save()
        registrar(request.user, "CONFIRMACAO_GESTOR", inc, inc.tratativa)
        afetados.add(inc.colaborador)
        feitos += 1
    for c in afetados:
        processar_colaborador(c)
    if feitos:
        messages.success(request, f"{feitos} dia(s) confirmado(s) e ponto recalculado.")
    elif not erros:
        messages.warning(request, "Nenhuma classificação escolhida.")
    return redirect(request.POST.get("next") or "pendencias")


def _ordem_marcacao(dia, h, existentes):
    # mantém ordem cronológica considerando turno que vira a noite (a partir da 1ª marcação)
    base = int((existentes[0]["h"] if existentes else h)[:2]) * 60 + int((existentes[0]["h"] if existentes else h)[3:])
    m = int(h[:2]) * 60 + int(h[3:])
    return (m - base) % 1440


# ───────────────────────── feriados ─────────────────────────

@login_required
def feriados(request):
    comp = competencia_atual(request)
    colabs = colaboradores_visiveis(request.user)
    qs = CompensacaoFeriado.objects.filter(colaborador__in=colabs).select_related(
        "colaborador", "colaborador__setor", "colaborador__unidade", "feriado")
    st = request.GET.get("status")
    if st:
        qs = qs.filter(status=st)
    else:
        qs = qs.exclude(status="ISENTO_12X36")
    if request.GET.get("unidade"):
        qs = qs.filter(colaborador__unidade_id=request.GET["unidade"])
    form = FeriadoForm()
    if request.method == "POST" and pode(request.user, "configurar"):
        form = FeriadoForm(request.POST)
        if form.is_valid():
            form.save()
            registrar(request.user, "CADASTRAR_FERIADO", form.instance)
            messages.success(request, "Feriado cadastrado. Use 'Reprocessar' para reavaliar o ponto.")
            return redirect("feriados")
    return render(request, "ponto/feriados.html", {
        **ctx_filtros(request, comp), "comps_fer": qs.order_by("-feriado__data", "colaborador__nome"),
        "status_choices": CompensacaoFeriado.STATUS, "lista_feriados": Feriado.objects.order_by("-data")[:40],
        "form": form,
    })


@exige("tratar")
@require_POST
def compensacao_manual(request, pk):
    c = get_object_or_404(CompensacaoFeriado.objects.filter(colaborador__in=colaboradores_visiveis(request.user)), pk=pk)
    acao = request.POST.get("acao")
    if acao == "pago":
        c.status = "PAGO"
    elif acao == "compensar" and request.POST.get("data"):
        c.data_compensacao = date.fromisoformat(request.POST["data"])
        c.origem, c.status = "MANUAL", "COMPENSADO"
    elif acao == "reabrir":
        c.origem, c.data_compensacao, c.dia_compensacao, c.status = "AUTOMATICO", None, None, "PENDENTE"
    c.save()
    registrar(request.user, "COMPENSACAO_FERIADO", f"{c.colaborador} {c.feriado}", f"{acao} {c.data_compensacao or ''}")
    processar_colaborador(c.colaborador)
    messages.success(request, "Compensação atualizada.")
    return redirect(request.POST.get("next") or "feriados")


# ───────────────────────── banco de horas e fechamento ─────────────────────────

def _colabs_mes(request, comp):
    qs = colaboradores_visiveis(request.user).filter(dias__data__gte=comp, dias__data__lte=ultimo_dia(comp)).distinct()
    if request.GET.get("unidade"):
        qs = qs.filter(unidade_id=request.GET["unidade"])
    if request.GET.get("setor"):
        qs = qs.filter(setor_id=request.GET["setor"])
    return qs.order_by("unidade__nome", "setor__nome", "nome")


@login_required
def fechamento(request):
    comp = competencia_atual(request)
    linhas = [(c, resumo(c, comp)) for c in _colabs_mes(request, comp)]
    conf = []
    for c, r in linhas:
        for x in conferencia_folha(c, comp, r):
            if abs(x["dif"]) >= 0.25:
                conf.append((c, x))
    tot = Counter()
    for _, r in linhas:
        for k, v in r.items():
            if isinstance(v, (int, float)) and not isinstance(v, bool):
                tot[k] += v
    return render(request, "ponto/fechamento.html", {**ctx_filtros(request, comp), "linhas": linhas, "tot": tot,
                                                     "cfg": Configuracao.atual(), "conf": conf})


@login_required
def fechamento_xlsx(request):
    comp = competencia_atual(request)
    registrar(request.user, "EXPORTAR_FECHAMENTO", f"{comp:%m/%Y}")
    resp = HttpResponse(relatorios.excel_fechamento(_colabs_mes(request, comp), comp),
                        content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    resp["Content-Disposition"] = f'attachment; filename="fechamento_ponto_{comp:%Y-%m}.xlsx"'
    return resp


# ───────────────────────── relatórios ─────────────────────────

@login_required
def relatorios_view(request):
    comp = competencia_atual(request)
    return render(request, "ponto/relatorios.html", {**ctx_filtros(request, comp),
                                                     "status_choices": Inconsistencia._meta.get_field("status").choices})


@exige("exportar")
def exportar(request, formato):
    comp = competencia_atual(request)
    incs = list(filtrar_incs(request, comp))
    sufixo = f"{comp:%Y-%m}"
    if formato == "xlsx":
        ids = {i.colaborador_id for i in incs}
        comps = CompensacaoFeriado.objects.filter(colaborador_id__in=ids, feriado__data__year=comp.year,
                                                  feriado__data__month=comp.month).select_related("colaborador", "feriado")
        url = request.build_absolute_uri("/").rstrip("/")
        data, ct, nome = (relatorios.excel_apontamentos(incs, comp, comps, url),
                          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", f"apontamentos_{sufixo}.xlsx")
    elif formato == "pdf":
        if len(incs) > 400:
            messages.error(request, "Muitos apontamentos para um único PDF — filtre por unidade/setor ou use o ZIP.")
            return redirect("relatorios")
        data, ct, nome = relatorios.pdf_dossie(incs, f"Apontamentos de ponto — {comp:%m/%Y}"), "application/pdf", f"dossie_{sufixo}.pdf"
    elif formato == "zip":
        data, ct, nome = relatorios.zip_por_setor(incs, comp), "application/zip", f"pacote_gestores_{sufixo}.zip"
    else:
        raise Http404
    registrar(request.user, f"EXPORTAR_{formato.upper()}", f"{comp:%m/%Y}", request.GET.urlencode())
    resp = HttpResponse(data, content_type=ct)
    resp["Content-Disposition"] = f'attachment; filename="{nome}"'
    return resp


# ───────────────────────── configuração ─────────────────────────

@exige("configurar")
def configuracao(request):
    cfg = Configuracao.atual()
    if request.method == "POST":
        form = ConfiguracaoForm(request.POST, instance=cfg)
        if form.is_valid():
            form.save()
            registrar(request.user, "CONFIGURACAO", "regras", str(form.changed_data))
            messages.success(request, "Configuração salva. Clique em 'Reprocessar tudo' para aplicar às competências já importadas.")
            return redirect("configuracao")
    else:
        form = ConfiguracaoForm(instance=cfg)
    return render(request, "ponto/configuracao.html", {"form": form})


@exige("configurar")
def auditoria(request):
    from .models import Auditoria

    return render(request, "ponto/auditoria.html", {"logs": Auditoria.objects.select_related("usuario")[:300]})
