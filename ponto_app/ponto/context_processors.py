from .permissoes import perfil, pode



def perfil_ctx(request):
    if not request.user.is_authenticated:
        return {}
    return {
        "meu_perfil": perfil(request.user),
        "pode_importar": pode(request.user, "importar"),
        "pode_configurar": pode(request.user, "configurar"),
        "pode_tratar": pode(request.user, "tratar"),
    }

