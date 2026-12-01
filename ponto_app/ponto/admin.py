from django.contrib import admin
from django.contrib.auth.admin import UserAdmin
from django.contrib.auth.models import User

from .models import Colaborador, Feriado, Perfil, Setor, Unidade


class PerfilInline(admin.StackedInline):
    model = Perfil
    can_delete = False
    filter_horizontal = ("unidades", "setores")


class UsuarioAdmin(UserAdmin):
    inlines = [PerfilInline]


admin.site.unregister(User)
admin.site.register(User, UsuarioAdmin)
admin.site.register(Unidade)
admin.site.register(Setor, list_display=("nome", "unidade"), list_filter=("unidade",))
admin.site.register(Colaborador, list_display=("matricula", "nome", "unidade", "setor", "escala", "entrada", "saida"),
                    list_filter=("unidade", "escala"), search_fields=("nome", "matricula"))
admin.site.register(Feriado, list_display=("data", "nome", "abrangencia"))
