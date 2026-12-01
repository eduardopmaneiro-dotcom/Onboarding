@echo off
REM Auditoria de Ponto — primeira execução instala tudo; depois só abre o sistema.
cd /d %~dp0
if not exist venv (
  python -m venv venv
  call venv\Scripts\activate
  pip install -r requirements.txt
  python manage.py migrate
  python manage.py carregar_feriados
  echo.
  echo Crie o usuario administrador:
  python manage.py createsuperuser
) else (
  call venv\Scripts\activate
  python manage.py migrate
)
start http://127.0.0.1:8000/
python manage.py runserver 127.0.0.1:8000
