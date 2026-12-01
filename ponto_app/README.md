# Auditoria de Ponto

Sistema web (login e senha) para importar folhas de ponto mensais, apurar automaticamente as
inconsistências trabalhistas com **evidência anexada** e gerar a planilha de fechamento para a folha.

## O que faz

| Análise | Regra (padrão — ajustável em *Regras*) |
|---|---|
| HE acima de 2h no dia | art. 59 CLT |
| HE em escala 12x36 (excedente do plantão ou plantão extra em dia de folga) | art. 59-A CLT |
| Interjornada < 11h (inclusive entre o último dia de um mês e o primeiro do seguinte) | art. 66 CLT / OJ 355 |
| Intrajornada < 55 min (jornada > 6h) e < 15 min (4–6h) | art. 71 CLT |
| Atrasos na entrada — total no mês e débito líquido para desconto | art. 58 §1º (tolerância 5/10 min) |
| Banco de horas do mês (créditos, débitos, saldo anterior e final) | — |
| Domingos consecutivos trabalhados | art. 67 / Lei 10.101 / Portaria 671 |
| Mais de 6 dias consecutivos trabalhados | art. 67 / OJ 410 |
| Feriados trabalhados × folga compensatória (data compensada, prazo, vencidos) | Lei 605 / Súmula 146 |
| Faltas, dias sem registro e marcações ímpares → **confirmação do gestor** | art. 74 §2º |
| Marcação ajustada manualmente sem motivo de ajuste | Portaria 671 |

Cada apontamento tem um **PDF de evidência**: relatório (colaborador, regra, dias, valores) + a(s) página(s)
**originais** da folha de ponto importada com a linha do dia destacada (vermelho = dia que viola, amarelo = contexto),
e o hash SHA-256 do arquivo original (cadeia de custódia). Para planilhas, o PDF traz o extrato literal da aba/linha.

**Relatórios:** Excel por unidade/setor (resumo, apontamentos, aba “Confirmar com gestor”, feriados),
dossiê PDF e **ZIP com uma pasta por unidade/setor** pronto para enviar a cada gestor.

**Fechamento:** planilha com dias trabalhados, faltas injustificadas, DSR a descontar, atrasos, HE 50%/100%,
feriado em dobro, adicional noturno (hora reduzida e prorrogação — Súmula 60), intra/interjornada suprimidas,
banco de horas e valores em R$ (quando houver salário). Com a folha de pagamento importada, mostra a
**conferência ponto × folha** (o que o ponto apurou e a folha não pagou, e vice-versa).

**Importação:** folha de ponto (PDF de texto, XLSX, XLS, CSV — vários arquivos e meses de uma vez, inclusive
meses futuros), motivos de ajuste, folha de pagamento e cadastro (escala/horário/salário).
Reimportar um mês preserva as confirmações já feitas pelos gestores.

**Perfis:** Administrador, RH/DP, Gestor (vê e trata só seus setores/unidades) e Diretoria (somente leitura).
Usuários e escopo dos gestores em `/admin/` → Usuários → Perfil. Toda ação fica no log de auditoria.

## Instalar e rodar no Windows

1. Instale o Python 3.12+ (python.org — marque “Add python.exe to PATH”).
2. Dê dois cliques em `iniciar.bat`. Na primeira vez ele instala tudo, carrega os feriados do Rio
   e pede para criar o usuário administrador. Depois disso, `iniciar.bat` só abre o sistema em http://127.0.0.1:8000.

Para testar sem dados reais: `python manage.py demo` (cria usuários `admin`, `rh` e `gestor.recepcao`,
senha `Ponto@2025`, e importa arquivos **fictícios** de dez/2025 com todas as inconsistências).

Testes: `python manage.py test ponto`.

## Formatos de folha de ponto aceitos

- **Espelho de ponto** (PDF ou planilha): cabeçalho com `Nome:`, `Matrícula:`, `Setor:`, `Empresa:`, `Horário:`
  e tabela com `Data`, `Entrada`/`Saída` (ou `Marcações`) e `Ocorrência`. Colunas calculadas do espelho
  (Normais, Extras, Faltas…) são ignoradas pela posição — o sistema recalcula tudo.
- **Planilha uma linha por dia**: baixe o modelo em *Importar → Baixar modelo de planilha*.
- Marcações com `*`, `i`, `(I)` ou `p` são tratadas como ajustadas manualmente.
- PDF digitalizado (imagem) não é lido — exporte o espelho em PDF de texto/XLSX/CSV no sistema de ponto.

## Pontos a validar com o jurídico/DP antes de usar em produção

- Parâmetros da **CCT de hotelaria do Rio** (adicional noturno, % de HE, regra de domingos, prazo de compensação
  de feriado, banco de horas). Os padrões são os da CLT.
- O calendário de feriados (Configurações → Feriados) — inclua pontos facultativos da CCT.
- Valores em R$ são estimativa para conferência; a folha oficial continua no sistema de folha.

## LGPD

Banco local (SQLite) por padrão; arquivos importados ficam em `arquivos/` e só são baixados por usuário logado com
permissão (nunca por link público). Não versione `db.sqlite3`, `arquivos/` nem `.env` (já estão no `.gitignore`).
Para uso em rede, configure PostgreSQL via `.env` (`POSTGRES_DB`, `POSTGRES_USER`, …), `DJANGO_DEBUG=false`,
`DJANGO_SECRET_KEY` e HTTPS.
