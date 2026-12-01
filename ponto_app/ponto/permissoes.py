from django.db.models import Q

from .models import Colaborador, Perfil

ACOES = {
    "importar": {"ADMIN", "RH"},
    "configurar": {"ADMIN", "RH"},
    "tratar": {"ADMIN", "RH", "GESTOR"},
    "editar_cadastro": {"ADMIN", "RH"},
    "exportar": {"ADMIN", "RH", "GESTOR", "DIRETORIA"},
}


def perfil(user) -> Perfil:
    p, criado = Perfil.objects.get_or_create(usuario=user, defaults={"papel": "ADMIN" if user.is_superuser else "GESTOR"})
    if user.is_superuser and p.papel != "ADMIN":
        p.papel = "ADMIN"
        p.save(update_fields=["papel"])
    return p


def pode(user, acao: str) -> bool:
    return user.is_authenticated and perfil(user).papel in ACOES.get(acao, set())


def colaboradores_visiveis(user):
    qs = Colaborador.objects.select_related("unidade", "setor")
    p = perfil(user)
    if p.papel in ("ADMIN", "RH", "DIRETORIA"):
        return qs
    return qs.filter(Q(unidade__in=p.unidades.all()) | Q(setor__in=p.setores.all())).distinct()
