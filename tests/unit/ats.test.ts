/** Importação das vagas do ATS da Sólides — regras puras (leitura, salário, datas, cargos). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mapHeaders, parseBrDateCell, parseRow, parseSalary, suggestPosition, titleVariants, importedDescription } from "../../src/modules/integrations/solides/ats-rules";
import { positionKey } from "../../src/modules/quality/service";

const HEAD = ["Código Sólides", "Título/Cargo", "Unidade", "Departamento", "Gestor responsável", "Quantidade de posições", "Status", "Data de abertura", "Salário previsto", "Escala/turno", "Tipo de contrato", "URL da vaga"];

test("Salário: valor único, faixa e zero — nada é inventado", () => {
  assert.deepEqual(parseSalary("R$ 1.922,00"), { salary: 1922, range: null });
  assert.deepEqual(parseSalary("R$ 2.709,69 até R$ 3.030,50"), { salary: null, range: [2709.69, 3030.5] });
  assert.deepEqual(parseSalary("R$ 0,00 até R$ 8.000,00"), { salary: null, range: [0, 8000] });
  assert.deepEqual(parseSalary(""), { salary: null, range: null });
  assert.equal(parseSalary("R$ 0,00").salary, null, "zero não vira salário previsto");
  assert.ok(parseSalary("a combinar").error);
});

test("Datas da exportação (dd/mm/aaaa) e datas impossíveis", () => {
  assert.equal(parseBrDateCell("03/12/2024"), "2024-12-03");
  assert.equal(parseBrDateCell(new Date("2025-01-02T00:00:00Z")), "2025-01-02");
  assert.equal(parseBrDateCell("31/02/2025"), null);
  assert.equal(parseBrDateCell("2025-01-02"), null);
});

test("Cabeçalho: reconhece as 12 colunas e aponta as ausentes", () => {
  assert.deepEqual(mapHeaders(HEAD).missing, []);
  assert.deepEqual(mapHeaders(HEAD.slice(0, 10)).missing, ["contract", "url"]);
});

test("Linha: gestores separados, erros de status/quantidade/data explicados", () => {
  const { index } = mapHeaders(HEAD);
  const ok = parseRow(2, [100001, "Garçom - Restaurante X", "Brisa Barra", "Restaurante", "Pessoa A; Pessoa B", 2, "Atrasado", "13/11/2025", "R$ 2.511,00", "Noite", "CLT", "https://exemplo.vagas.solides.com.br/vaga/100001"], index);
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.managers, ["Pessoa A", "Pessoa B"]);
  assert.equal(ok.salary, 2511);
  const bad = parseRow(3, ["x", "", "Imperial", "", "", 0, "Rascunho", "99/99/2025", "R$ 1,00", "Plantão", "", "javascript:alert(1)"], index);
  assert.equal(bad.errors.length, 6);
  assert.equal(bad.url, "", "URL só https");
});

test("Cargos: '(a)' não atrapalha; título da Sólides casa com o catálogo; ambiguidade não é resolvida sozinha", () => {
  assert.equal(positionKey("Cozinheiro (a)"), positionKey("Cozinheiro"));
  assert.equal(positionKey("Supervisor (a) de Andar"), positionKey("Supervisor(a) de Andar"));
  assert.deepEqual(titleVariants("Garçom - Restaurante Peregrino").slice(0, 2), ["Garçom - Restaurante Peregrino", "Garçom"]);
  const cat = [
    { id: "g", title: "Garçom", aliases: [] },
    { id: "ah", title: "Assistente de Hospedagem", aliases: [] },
    { id: "ag", title: "Auxiliar de Governança", aliases: ["Auxiliar de Governança Brisa"] },
    { id: "s1", title: "Supervisor(a) de Andar", aliases: [] },
    { id: "s2", title: "SUPERVISOR DE ANDAR", aliases: [] },
  ];
  assert.equal(suggestPosition("Garçom - Restaurante Peregrino", cat), "g");
  assert.equal(suggestPosition("Garçonete", cat), "g");
  assert.equal(suggestPosition("Assistente de Hospedagem (Auditoria)", cat), "ah");
  assert.equal(suggestPosition("ASSISTENTE DE HOSPEDAGEM 5X2", cat), "ah");
  assert.equal(suggestPosition("Auxiliar de Governança - Camareiro(a) - Riale Flamengo", cat), "ag");
  assert.equal(suggestPosition("Supervisor (a) de Andar", cat), null, "dois cargos iguais no catálogo: o RH escolhe");
  assert.equal(suggestPosition("Revenue Management", cat), null);
});

test("Descrição registra o que não tem campo próprio (faixa salarial, gestores, motivo não informado)", () => {
  const { index } = mapHeaders(HEAD);
  const r = parseRow(2, [100002, "Supervisor de Andar", "Brisa Barra", "Governanca", "Pessoa A", 1, "Concluída", "09/12/2024", "R$ 2.709,69 até R$ 3.030,50", "Integral", "CLT", ""], index);
  const t = importedDescription(r);
  assert.match(t, /vaga 100002/);
  assert.match(t, /faixa — não convertida/);
  assert.match(t, /Gestor\(es\) responsável\(is\) na Sólides: Pessoa A/);
  assert.match(t, /Motivo da vaga não informado/);
});
