from django.contrib import admin
from django.urls import include, path

admin.site.site_header = "Auditoria de Ponto — Administração"

urlpatterns = [
    path("admin/", admin.site.urls),
    path("", include("ponto.urls")),
]
