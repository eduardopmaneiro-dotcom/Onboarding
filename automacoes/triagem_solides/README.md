# Triagem do Banco de Talentos — Sólides

Lê os currículos do Banco de Talentos do Sólides
(`hr.solides.com/talent-bank?copilot_class_list=copilot_ats`), estrutura cada
um com Claude e classifica os candidatos para 17 vagas de hotelaria, gerando
um Excel com uma aba por vaga, já ordenado por nota, com a pretensão salarial.

**Vagas:** Recepcionista, Camareira, Supervisora de Governança, Supervisor de
Manutenção, Manutenção Geral, Auxiliar de Serviços Gerais, Garçom, Cumim,
Ajudante de Cozinha, Auxiliar de Cozinha, 1º/2º/3º Cozinheiro, Maître, Chefe
de Fila, Barman/Barwoman, Mensageiro.

## Como funciona

```
Sólides (seu login) ──► coletar ──► dados/ ──► Claude estrutura o CV ──► regras (config_vagas.py) ──► saida/triagem_*.xlsx
```

1. **Coleta** (`coletar_solides.py`): abre um Chrome visível, você faz login
   normalmente (a sessão fica salva). O script percorre a lista, abre cada
   candidato e grava o perfil. Também grava os JSON que o próprio Sólides
   carrega — é a fonte mais completa. Se não reconhecer a tela, entra no
   **modo assistido**: você abre os candidatos e ele grava cada um.
2. **Extração** (`extrair_perfil.py`): Claude transforma o texto em dados:
   experiências (cargo real, empresa, datas, tipo de vínculo, se foi em
   hotel), cursos, inglês/espanhol, pretensão salarial.
3. **Avaliação** (`avaliar.py`): regras fixas, auditáveis, em `config_vagas.py`.
   A IA não decide quem é aprovado.

## Regras aplicadas

| Critério | Regra |
|---|---|
| Base mínima | Experiência na função ≥ mínimo da vaga **ou** curso profissionalizante da área. Para cargos de liderança (supervisões, 1º cozinheiro, maître, chefe de fila) e 2º cozinheiro, curso sozinho não basta. |
| Funções correlatas | Contam parcialmente (ex.: reservas → recepção 80%; camareira → supervisão 35%; cumim → garçom 60%). Quem só tem experiência correlata vira **Potencial**. |
| Recepção | Inglês **e** espanhol ≥ intermediário para "Apto". Nível básico → no máximo "Potencial". Em maître, garçom, barman, mensageiro e chefe de fila, idioma é bônus. |
| Estabilidade | Todo vínculo ≥ 6 meses = **Estável**. Passagens curtas são **Compensadas** se forem até 1/3 dos vínculos e houver um vínculo ≥ 24 meses ou média dos demais ≥ 18 meses. Se as **duas últimas saídas** foram curtas = **Instável** (o padrão recente pesa mais). Temporada/extra/estágio não contam como instabilidade. |
| Pretensão | Mostrada em todas as abas. Se você preencher `faixa_salarial` da vaga, aparece o alerta "acima da faixa". |
| Nota (0–100) | Experiência 50 (+5 se foi em hotel) · Curso 15 · Estabilidade 25 · Idiomas 10. Apto ≥ 55; Potencial ≥ 35. |

Tudo isso pode ser ajustado em `config_vagas.py`.

## Instalação rápida (recomendado)

- **Windows:** dois cliques em `instalar_windows.bat` (instala Python se faltar,
  bibliotecas, navegador e pede a chave da API). Depois use `triagem_windows.bat`.
- **Mac:** dois cliques em `instalar_mac.command` (se o macOS bloquear: botão
  direito → Abrir). Depois use `triagem_mac.command`.

## Instalação manual

Precisa de Python 3.10+.

```bash
cd automacoes/triagem_solides
python -m venv .venv
```

Ative o ambiente (Windows: `.venv\Scripts\activate` · Mac/Linux: `source .venv/bin/activate`) e instale:

```bash
pip install -r requirements.txt
```

```bash
playwright install chromium
```

Chave da API da Anthropic (console.anthropic.com → API Keys). Windows:
`setx ANTHROPIC_API_KEY "sk-ant-..."` (abra um novo terminal depois) ·
Mac/Linux: `export ANTHROPIC_API_KEY=sk-ant-...`

## Uso

1. Primeira vez: confira se a coleta reconhece a tela.

```bash
python triagem.py diagnostico
```

Isso grava `dados/diagnostico/` (print, HTML e quais seletores acharam
algo). Se `card` der 0 em todos, ajuste `SELETORES` em `coletar_solides.py`
ou use o modo assistido.

2. Coletar e analisar:

```bash
python triagem.py tudo
```

ou em etapas: `python triagem.py coletar` / `python triagem.py coletar --assistido` / `python triagem.py analisar`

3. Teste barato antes de rodar a base inteira:

```bash
python triagem.py analisar --limite 20
```

4. Alternativa sem navegador: exporte os currículos em PDF do Sólides para uma pasta.

```bash
python triagem.py pdfs "C:\caminho\curriculos"
```

O resultado sai em `saida/triagem_AAAAMMDD_HHMM.xlsx`.

### Dica de uso no Sólides
Antes de coletar, aplique no próprio Banco de Talentos os filtros que já
reduzem a base (região: Rio de Janeiro; área: hotelaria/alimentação;
atualizados nos últimos 12 meses). Menos candidatos irrelevantes = coleta
mais rápida e menor custo de API.

## Custo e tempo

- Modelo padrão: Claude Opus 5.5 (`TRIAGEM_MODELO` troca o modelo). Estimativa
  ~US$ 0,02–0,05 por currículo; 1.000 currículos ≈ US$ 20–50.
  `TRIAGEM_MODELO=claude-haiku-5-5` corta para centavos, com alguma perda de
  precisão na leitura de currículos confusos.
- Extrações ficam em cache: reanalisar depois de mudar regras em
  `config_vagas.py` **não** custa de novo.
- `--sem-ia` roda sem custo com um extrator por regex (bem menos preciso;
  útil só para teste).

## LGPD e governança

- `dados/`, `saida/` e `.perfil_navegador/` têm dados pessoais e sua sessão
  logada; estão no `.gitignore` e não devem ser compartilhados.
  Apague `dados/` ao fim de cada processo seletivo.
- Os currículos são enviados à API da Anthropic para estruturação (pela
  política comercial da API, não são usados para treinar modelos). Registre
  esse tratamento no seu inventário de dados/RIPD.
- A classificação é **apoio à decisão**. O Excel tem as colunas "Decisão RH"
  e "Comentário RH": nenhum candidato deve ser descartado sem revisão
  humana (LGPD art. 20).
- Verifique se os termos de uso do Sólides permitem automação na interface.
  Se a sua conta tiver acesso à API oficial do Sólides, trocar a coleta por
  ela é o caminho mais estável.

## Limitações conhecidas

- O coletor foi testado contra uma réplica local do fluxo (lista paginada →
  abrir perfil → capturar JSON), **não** contra o Sólides real, que exige
  login. Os seletores podem precisar de ajuste na primeira execução — por
  isso existem o `diagnostico` e o modo assistido.
- Currículos em PDF escaneado (imagem) não têm texto e são ignorados.
- Tempo de experiência depende das datas no currículo; sem datas, a
  experiência não conta meses.

## Testes

```bash
python -m pytest -q tests
```
