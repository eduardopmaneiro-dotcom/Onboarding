from django.contrib.auth import views as auth_views
from django.urls import path

from . import views

urlpatterns = [
    path("login/", auth_views.LoginView.as_view(template_name="ponto/login.html"), name="login"),
    path("logout/", auth_views.LogoutView.as_view(), name="logout"),
    path("senha/", auth_views.PasswordChangeView.as_view(template_name="ponto/senha.html", success_url="/"), name="senha"),
    path("", views.painel, name="painel"),
    path("importar/", views.importar, name="importar"),
    path("importar/modelo.xlsx", views.modelo, name="modelo"),
    path("importacoes/<int:pk>/arquivo/", views.baixar_importacao, name="baixar_importacao"),
    path("reprocessar/", views.reprocessar, name="reprocessar"),
    path("colaboradores/", views.colaboradores, name="colaboradores"),
    path("colaboradores/<int:pk>/", views.colaborador, name="colaborador"),
    path("inconsistencias/", views.inconsistencias, name="inconsistencias"),
    path("inconsistencias/<int:pk>/", views.inconsistencia, name="inconsistencia"),
    path("inconsistencias/<int:pk>/evidencia.pdf", views.evidencia_pdf, name="evidencia_pdf"),
    path("pendencias/", views.pendencias, name="pendencias"),
    path("pendencias/confirmar/", views.confirmar_pendencias, name="confirmar_pendencias"),
    path("feriados/", views.feriados, name="feriados"),
    path("feriados/<int:pk>/compensacao/", views.compensacao_manual, name="compensacao_manual"),
    path("fechamento/", views.fechamento, name="fechamento"),
    path("fechamento.xlsx", views.fechamento_xlsx, name="fechamento_xlsx"),
    path("relatorios/", views.relatorios_view, name="relatorios"),
    path("relatorios/exportar.<str:formato>", views.exportar, name="exportar"),
    path("configuracao/", views.configuracao, name="configuracao"),
    path("auditoria/", views.auditoria, name="auditoria"),
]
