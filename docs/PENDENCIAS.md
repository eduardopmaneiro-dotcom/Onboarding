# Pendências para operação corporativa (situação em 04/12/2026)

A plataforma passou nos testes funcionais e de segurança (ver README, seção 4). **Os itens abaixo
dependem de credenciais, serviços externos ou decisões que ainda não foram tomadas — não estão
concluídos.**

| # | Pendência | Quem resolve | Enquanto isso |
|---|---|---|---|
| 1 | E-mail corporativo (SMTP) em produção: `EMAIL_PROVIDER`, `SMTP_*` na Vercel | TI / Admin Google ou Microsoft | avisos aos gestores e convites do portal ficam na fila; o RH entrega o link do convite em mãos |
| 2 | Token da API Sólides (`SOLIDES_API_TOKEN`) + homologação | Admin da conta Sólides | exportação Excel estruturada |
| 3 | Confirmar com a Sólides os valores de `tipo` do vínculo externo e o tipo de contrato para PJ | RH + suporte Sólides | conciliação só depois da confirmação |
| 4 | Importar `Vagas_Solides.xlsx` em produção (Vagas › Importar da Sólides) e decidir as correspondências pendentes (departamentos sem equivalente, cargos duplicados no catálogo, 1 vaga sem unidade, 1 sem contrato) | RH | — |
| 5 | Segredos do backup no GitHub (`DATABASE_URL_UNPOOLED`, `BACKUP_GPG_PUBLIC_KEY`) | TI | backup depende só do Neon |
| 6 | Confirmar a janela de PITR do plano Neon | TI / financeiro | — |
| 7 | Tabela de retenção de documentos de desligados | Jurídico / DP | sem descarte automático (inventário na tela de LGPD) |
| 8 | Aprovar prazo de retenção de candidatos e ligar o descarte automático | Jurídico / RH | descarte manual pela tela de LGPD |
| 9 | Confirmar `CRON_SECRET` na Vercel. O `vercel.json` agenda o `cron/tick` uma vez por dia (19h, Brasília); se for preciso processar a fila Sólides com mais frequência, será necessário um plano com crons mais frequentes ou um agendador externo | TI | fila Sólides e retenção processadas 1×/dia ou pelo botão "Processar agora" |
| 10 | Primeiro teste de restauração em produção | TI | — |
| 11 | Enviar o Plano de Carreira (.zip) em produção, confirmar as correspondências de cargos (ex.: Auxiliar × Ajudante de Cozinha; Supervisor de Andar Jr/Pleno/Sênior) e revisar a aderência antes de o Admin aplicar | RH + Admin | faixas atuais da tabela salarial continuam valendo |
