/** Fase 8 — regras puras: tradução para a API da Sólides, chave de duplicidade de cargos, diff do histórico e competências. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { brDate, departmentName, departmentPayload, dismissalPayload, employeeBlockers, employeePayload, payloadKey, positionPayload, TERMINATION_MAP } from "../../src/modules/integrations/solides/mapping";
import { positionKey, diff } from "../../src/modules/quality/service";
import { competencesOf } from "../../src/modules/analytics/executive";

const emp = { id: "e1", fullName: "Ana Souza", email: "ana@x.com", cpf: "52998224725", phone: "21999990000", internalId: "0042", contractType: "CLT" as const, shift: "NOTURNO" as const, admissionDate: new Date("2026-03-02T11:00:00Z"), terminationDate: null, departmentId: "d1", positionId: "p1", unitId: "u1" };

test("Sólides: datas, colaborador e campos obrigatórios", () => {
  assert.equal(brDate("2026-12-04"), "04/12/2026");
  const p = employeePayload(emp);
  assert.deepEqual(p, { externo_id: "e1", name: "Ana Souza", email: "ana@x.com", cpf: "52998224725", cellPhone: "21999990000", registration: "0042", typeContract: "CLT", workShift: "Noturno", dateAdmission: "2026-03-02", departamentId: "d1", positionId: "p1", unityId: "u1" });
  assert.ok(!("salary" in p), "salário só vai quando configurado");
  assert.equal(employeePayload({ ...emp, salary: 2100 }).salary, 2100);
  assert.equal(employeePayload({ ...emp, contractType: "APRENDIZ" }).typeContract, "Jovem aprendiz");
  assert.deepEqual(employeeBlockers({ ...emp, email: null, cpf: null }), ["CPF não cadastrado", "e-mail não cadastrado (obrigatório na Sólides)"]);
  assert.deepEqual(employeeBlockers(emp), []);
});

test("Sólides: desligamento usa o enum oficial e bloqueia o tipo \"Outro\"", () => {
  const ok = dismissalPayload({ id: "e1", terminationDate: new Date("2026-11-30T12:00:00Z"), terminationType: "PEDIDO_DEMISSAO" });
  assert.deepEqual("body" in ok && ok.body, { externo_id: "e1", dateDismissal: "30/11/2026", formDismissal: "pedido_demissao_funcionario", decisionDismissal: "pediu_saida" });
  assert.ok("error" in dismissalPayload({ id: "e1", terminationDate: new Date(), terminationType: "OUTRO" }));
  assert.ok("error" in dismissalPayload({ id: "e1", terminationDate: null, terminationType: "ACORDO" }));
  const official = new Set(["sem_justa_causa", "com_justa_causa", "pedido_demissao_funcionario", "acordo_entre_partes", "antecipada_termo_empregado", "antecipada_termo_empregador", "termino_contrato_termo", "falecimento_empregado"]);
  for (const v of Object.values(TERMINATION_MAP)) if (v) { assert.ok(official.has(v.form), v.form); assert.ok(["pediu_saida", "demitido"].includes(v.decision)); }
});

test("Sólides: departamento identifica a unidade; cargo envia CBO e descritivo; hash estável", () => {
  assert.equal(departmentName({ name: "Recepção", unitName: "Imperial" }), "Recepção — Imperial");
  assert.deepEqual(departmentPayload({ id: "d1", name: "Recepção", unitName: "Imperial" }, null), { externo_id: "d1", name: "Recepção — Imperial" });
  assert.equal(departmentPayload({ id: "d1", name: "A", unitName: "B" }, "77").employee_id, "77");
  assert.deepEqual(positionPayload({ id: "p1", title: "Garçom", cbo: "513405", description: "Atende", activities: null }), { externo_id: "p1", nome: "Garçom", cbo: "513405", descricao: "Atende" });
  assert.equal(payloadKey({ b: 1, a: { d: 2, c: 3 } }), payloadKey({ a: { c: 3, d: 2 }, b: 1 }));
});

test("Duplicidade de cargos: acento, abreviação e gênero", () => {
  assert.equal(positionKey("Garçom"), positionKey("Garçonete"));
  assert.equal(positionKey("Ass. Governança"), positionKey("Assistente de Governança"));
  assert.equal(positionKey("Camareira"), positionKey("Camareiro"));
  assert.equal(positionKey("Supervisora de Recepção"), positionKey("Supervisor de Recepção"));
  assert.equal(positionKey("Aux. Cozinha"), positionKey("Auxiliar de Cozinha"));
  assert.notEqual(positionKey("Cozinheiro"), positionKey("Auxiliar de Cozinha"));
  assert.notEqual(positionKey("Recepcionista"), positionKey("Supervisor de Recepção"));
});

test("Histórico: diff campo a campo sem campos técnicos ou protegidos", () => {
  const d = diff({ title: "A", updatedAt: "x", cpfHash: "1", level: "N1" }, { title: "B", updatedAt: "y", cpfHash: "2", level: "N1", cbo: "123" });
  assert.deepEqual(d, [{ field: "title", from: "A", to: "B" }, { field: "cbo", from: "", to: "123" }]);
});

test("Relatório executivo: competências do período até o mês corrente", () => {
  assert.deepEqual(competencesOf("2026-10-01", "2027-01-01", "2026-12-04"), ["2026-10", "2026-11", "2026-12"]);
  assert.deepEqual(competencesOf("2027-01-01", "2028-01-01", "2026-12-04"), []);
  assert.equal(competencesOf("2026-01-01", "2027-01-01", "2026-12-04").length, 12);
});
