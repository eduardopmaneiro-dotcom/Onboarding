import Link from "next/link";
import { can, requirePermission } from "@/lib/session";
import { fmtDate, fmtDateTime, todayKey } from "@/lib/datetime";
import { adherenceReport, getCareerPlan } from "@/modules/career/plan-import/service";
import { ADHERENCE_LABEL, ANNUAL_FACTOR, type AdherenceGroup, type AdherenceStatus } from "@/modules/career/plan-import/adherence";
import { PLAN_BANDS, STEP_STATUS_LABEL } from "@/modules/career/plan-import/parse";
import { ActionForm, Submit } from "@/components/forms";
import { Badge, Card, PageHeader } from "@/components/ui";
import { brl } from "@/components/rem-tabs";
import { applyCareerPlanAction, discardCareerPlanAction, saveCareerPlanDecisionsAction } from "../actions";

export const metadata = { title: "Revisar Plano de Carreira" };

const TONE: Record<AdherenceStatus, "red" | "green" | "blue" | "gold" | "gray"> = { ABAIXO: "red", DENTRO: "green", ACIMA: "blue", SEM_FAIXA: "gold", SEM_SALARIO: "gold", FORA_ESCOPO: "gray" };
const num = (n: number) => n.toLocaleString("pt-BR");

function GroupTable({ title, groups }: { title: string; groups: AdherenceGroup[] }) {
  return (
    <Card title={title}>
      <div className="-mx-5 -mb-5 overflow-x-auto">
        <table className="table">
          <thead><tr><th></th><th className="text-center">Pessoas</th><th className="text-center">Abaixo</th><th className="text-center">Dentro</th><th className="text-center">Acima</th><th className="text-center">Sem faixa</th><th className="text-right">Falta p/ piso (mês)</th><th className="text-right">(ano)</th></tr></thead>
          <tbody>
            {groups.map((g) => (
              <tr key={g.key}>
                <td className="font-medium">{g.key}</td><td className="text-center">{g.total}</td>
                <td className="text-center">{g.counts.ABAIXO || "—"}</td><td className="text-center">{g.counts.DENTRO || "—"}</td><td className="text-center">{g.counts.ACIMA || "—"}</td>
                <td className="text-center">{g.counts.SEM_FAIXA + g.counts.SEM_SALARIO || "—"}</td>
                <td className="text-right tabular-nums">{g.gapMonthly ? brl(g.gapMonthly) : "—"}</td><td className="text-right tabular-nums">{g.gapAnnual ? brl(g.gapAnnual) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

export default async function CareerPlanPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ f?: string }> }) {
  const user = await requirePermission("carreira.planos");
  const { id } = await params;
  const { f } = await searchParams;
  const { batch: b, plan, decisions: d, catalog: cat, mappings } = await getCareerPlan(user, id);
  const open = b.status === "CARREGADO";
  const showSalary = can(user, "remuneracao.view");
  const rep = showSalary ? await adherenceReport(user, id) : null;
  const canApply = can(user, "carreira.planos.aplicar") && open;
  const blocked = mappings.filter((m) => m.conflict);
  const levelChanges = mappings.filter((m) => !m.conflict && m.titles[0].band !== "N0").filter((m) => {
    const p = cat.positions.find((x) => x.id === m.positionId);
    return p && (p.level !== m.titles[0].band || !p.levelConfirmed);
  });
  const mapped = plan.titles.filter((t) => !t.future && d.positions[t.title]).length;
  const pending = plan.titles.filter((t) => !t.future && !d.positions[t.title]).length;
  const summary = b.summary as { levels: Array<{ title: string; from: string; to: string }>; salaryRows: number; paths: Array<{ name: string; steps: number; skipped: string[] }>; blocked: string[]; n0Kept: string[] } | null;
  const rows = rep ? rep.rows.filter((r) => (f ? r.status === f : r.status === "ABAIXO" || r.status === "ACIMA" || r.status === "SEM_FAIXA")) : [];

  return (
    <>
      <PageHeader title={`Plano de Carreira — ${b.fileName}`} breadcrumb={{ href: "/carreira/planos", label: "Importar Plano de Carreira" }}
        subtitle={`${plan.files.length} exemplar(es) · ${plan.units.length} unidade(s) · ${plan.areas.length} área(s) · ${plan.titles.length} cargo(s) · carregado em ${fmtDateTime(b.createdAt)}`}
        actions={rep ? <a href={`/api/v1/career-plans/${b.id}/aderencia`} className="btn-ghost">Exportar aderência (Excel)</a> : undefined} />

      {b.status === "APLICADO" && summary && (
        <div className="mb-4 rounded-lg bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          <p>Aplicado em {fmtDateTime(b.appliedAt)} com vigência em <strong>{fmtDate(b.effectiveFrom)}</strong>: {summary.levels.length} nível(is) de cargo alterado(s), {summary.salaryRows} faixa(s) gravada(s) na tabela salarial, {summary.paths.filter((p) => p.steps).length} trilha(s) em rascunho. Nenhum salário de colaborador foi alterado.</p>
          {summary.levels.length > 0 && <p className="mt-1 text-xs">Níveis: {summary.levels.map((l) => `${l.title} ${l.from}→${l.to}`).join(" · ")}</p>}
          {summary.blocked.length > 0 && <p className="mt-1 text-xs">Não aplicados (correspondência em conflito): {summary.blocked.join(" · ")}</p>}
          {summary.n0Kept.length > 0 && <p className="mt-1 text-xs">Banda N0 (formação) não é nível de carreira — nível mantido: {summary.n0Kept.join(", ")}</p>}
          <p className="mt-1 text-xs">Revise e publique as trilhas em <Link href="/carreira" className="underline">Trilhas de carreira</Link>.</p>
        </div>
      )}
      {b.status === "DESCARTADO" && <p className="mb-4 rounded-lg bg-stone-100 px-4 py-3 text-sm text-stone-600">Importação descartada.</p>}

      {(plan.conflicts.length > 0 || plan.warnings.length > 0) && (
        <Card title="Conferência do documento" className="mb-6">
          {plan.conflicts.length > 0 && (
            <div className="mb-3 break-words rounded-lg bg-red-50 px-4 py-3 text-sm text-red-800">
              <p className="font-medium">{plan.conflicts.length} divergência(s) entre exemplares — a aplicação fica bloqueada até os documentos serem corrigidos:</p>
              <ul className="mt-1 list-disc pl-5">{plan.conflicts.slice(0, 40).map((c) => <li key={c}>{c}</li>)}</ul>
            </div>
          )}
          {plan.warnings.length > 0 && <ul className="list-disc space-y-1 break-words pl-5 text-sm text-stone-700">{plan.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
        </Card>
      )}

      <Card title="Bandas e faixas por unidade (R$ por mês)" className="mb-6">
        <div className="-mx-5 -mb-5 overflow-x-auto">
          <table className="table">
            <thead><tr><th>Unidade</th><th>Categoria</th>{PLAN_BANDS.map((x) => <th key={x} className="text-right">{x}</th>)}</tr></thead>
            <tbody>
              {plan.units.map((u) => (
                <tr key={u.name}>
                  <td className="font-medium">{u.name}</td><td>{u.category ?? "—"}</td>
                  {PLAN_BANDS.map((x) => { const r = u.bands.find((y) => y.band === x); return <td key={x} className="whitespace-nowrap text-right text-xs tabular-nums">{r ? `${num(r.min)}–${num(r.max)}` : "—"}</td>; })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <ActionForm action={saveCareerPlanDecisionsAction} className="mb-6 space-y-6">
        <input type="hidden" name="planId" value={b.id} />
        <Card title="Unidades do plano → unidades da plataforma">
          <div className="grid gap-3 md:grid-cols-3">
            {plan.units.map((u) => (
              <label key={u.name} className="block text-sm"><span className="label">{u.name} (categoria {u.category ?? "?"})</span>
                <select name={`unit::${u.name}`} defaultValue={d.units[u.name] ?? ""} disabled={!open} className={`input ${!d.units[u.name] ? "border-gold-400" : ""}`}>
                  <option value="">— pendente —</option>{cat.units.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              </label>
            ))}
          </div>
        </Card>

        <Card title={`Cargos do plano → catálogo (${mapped} com correspondência, ${pending} pendente(s))`}>
          <p className="mb-3 text-xs text-stone-500">Sugestões pelo nome e pelas grafias já aprendidas do catálogo; nada é adivinhado quando há mais de um candidato. Dois cargos do plano podem apontar para o mesmo cargo do catálogo só se forem da mesma banda — se não, o cargo fica bloqueado até você decidir (ex.: Auxiliar N1 × Ajudante de Cozinha N2).</p>
          {blocked.length > 0 && (
            <div className="mb-3 rounded-lg bg-gold-100/50 px-4 py-2 text-sm text-stone-800">
              <p className="font-medium">Bloqueados por correspondência em conflito:</p>
              <ul className="list-disc pl-5">{blocked.map((m) => <li key={m.positionId}><strong>{m.title}</strong>: {m.conflict}</li>)}</ul>
            </div>
          )}
          <div className="-mx-5 -mb-5 overflow-x-auto">
            <table className="table">
              <thead><tr><th>Banda</th><th>Cargo no plano</th><th>Área</th><th>Existe hoje em</th><th>Cargo no catálogo</th></tr></thead>
              <tbody>
                {plan.titles.map((t) => (
                  <tr key={t.title}>
                    <td><Badge tone="gold">{t.band}</Badge></td>
                    <td className="font-medium">{t.title}{t.network && <span className="block text-xs text-stone-500">posição de rede · {num(t.network.min)}–{num(t.network.max)}</span>}</td>
                    <td className="text-xs">{t.area}</td>
                    <td className="text-xs">{t.future ? <Badge tone="gray">{STEP_STATUS_LABEL.FUTURO}</Badge> : t.units.join(", ") || "—"}</td>
                    <td className="min-w-64">
                      {t.future ? <span className="text-xs text-stone-400">sem posição criada</span> : (
                        <select name={`pos::${t.title}`} defaultValue={d.positions[t.title] ?? ""} disabled={!open} className={`input py-1.5 ${!d.positions[t.title] ? "border-gold-400" : ""}`}>
                          <option value="">— sem correspondência —</option>
                          {cat.positions.map((p) => <option key={p.id} value={p.id}>{p.title}{p.levelConfirmed ? ` (${p.level})` : " (nível a definir)"}</option>)}
                        </select>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
        {open && <div className="flex justify-end"><Submit className="btn-primary" pendingText="Salvando…">Salvar correspondências</Submit></div>}
      </ActionForm>

      {rep ? (
        <div className="mb-6 space-y-6">
          <div>
            <h2 className="font-serif text-xl text-riale-900">Aderência do quadro atual às faixas</h2>
            <p className="text-sm text-stone-600">Posição em {fmtDate(new Date(`${todayKey()}T12:00:00`))}: salário-base vigente × faixa da banda na categoria da unidade. Diagnóstico — nada é alterado na folha. Custo anual = mensal × {ANNUAL_FACTOR.toFixed(2).replace(".", ",")} (12 salários + 13º + ⅓ de férias); estágio × 12.</p>
          </div>
          {rep.total && (
            <div className="grid grid-cols-2 gap-3 md:grid-cols-6">
              <Link href="?" className="card p-3 hover:border-gold-400"><p className="text-xs text-stone-500">Colaboradores</p><p className="font-serif text-2xl text-riale-900">{rep.total.total}</p></Link>
              {(Object.keys(ADHERENCE_LABEL) as AdherenceStatus[]).map((s) => (
                <Link key={s} href={`?f=${s}`} className={`card p-3 hover:border-gold-400 ${f === s ? "border-gold-400" : ""}`}><p className="text-xs text-stone-500">{ADHERENCE_LABEL[s]}</p><p className="font-serif text-2xl text-riale-900">{rep.total!.counts[s]}</p></Link>
              ))}
            </div>
          )}
          {rep.total && (
            <div className="grid gap-3 md:grid-cols-3">
              <div className="card p-4"><p className="text-xs text-stone-500">Para levar todos ao piso — por mês</p><p className="font-serif text-2xl text-riale-900">{brl(rep.total.gapMonthly)}</p></div>
              <div className="card p-4"><p className="text-xs text-stone-500">Por ano (sem encargos)</p><p className="font-serif text-2xl text-riale-900">{brl(rep.total.gapAnnual)}</p></div>
              <div className="card p-4"><p className="text-xs text-stone-500">Por ano com encargos</p><p className="font-serif text-2xl text-riale-900">{rep.total.gapAnnualWithCharges === null ? "—" : brl(rep.total.gapAnnualWithCharges)}</p>{rep.total.gapAnnualWithCharges === null && <p className="text-xs text-stone-500">Alíquotas de encargos não cadastradas para todas as unidades (Remuneração › Parâmetros).</p>}</div>
            </div>
          )}
          <div className="grid gap-6 xl:grid-cols-3">
            <GroupTable title="Por unidade" groups={rep.byUnit} />
            <GroupTable title="Por área do plano" groups={rep.byArea} />
            <GroupTable title="Por banda" groups={rep.byBand} />
          </div>
          {rep.uncovered.length > 0 && (
            <Card title={`Cargos ocupados sem faixa no plano (${rep.uncovered.length})`}>
              <p className="mb-2 text-xs text-stone-500">Ou o plano não cobre a área (ex.: TI, revenue, eventos), ou falta a correspondência acima.</p>
              <p className="text-sm">{rep.uncovered.map((u) => `${u.title} (${u.employees})`).join(" · ")}</p>
            </Card>
          )}
          <Card title={f ? `${ADHERENCE_LABEL[f as AdherenceStatus] ?? f} (${rows.length})` : `Abaixo do piso, acima do teto e sem faixa (${rows.length})`}>
            <div className="-mx-5 -mb-5 overflow-x-auto">
              <table className="table">
                <thead><tr><th>Colaborador</th><th>Unidade</th><th>Cargo</th><th>Banda</th><th className="text-right">Faixa</th><th className="text-right">Salário</th><th>Situação</th><th>Observações</th></tr></thead>
                <tbody>
                  {rows.slice(0, 300).map((r) => (
                    <tr key={r.id}>
                      <td><Link href={`/colaboradores/${r.id}`} className="font-medium text-riale-900 hover:underline">{r.name}</Link><p className="text-xs text-stone-400">{r.contractType}{r.weeklyHours ? ` · ${r.weeklyHours}h` : ""}</p></td>
                      <td className="text-xs">{r.unitName}</td>
                      <td className="text-xs">{r.positionTitle}</td>
                      <td>{r.band ?? "—"}</td>
                      <td className="whitespace-nowrap text-right text-xs tabular-nums">{r.min !== null ? `${num(r.min)}–${num(r.max!)}` : "—"}</td>
                      <td className="text-right tabular-nums">{brl(r.salary)}</td>
                      <td><Badge tone={TONE[r.status]}>{ADHERENCE_LABEL[r.status]}</Badge>{r.penetration !== null && r.status === "DENTRO" && <p className="text-xs text-stone-400">{num(r.penetration)}% da faixa</p>}</td>
                      <td className="text-xs text-stone-600">{[r.reason, ...r.flags].filter(Boolean).join(" · ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {rows.length > 300 && <p className="px-5 py-3 text-xs text-stone-500">Mostrando 300 de {rows.length}. A lista completa está no Excel.</p>}
            </div>
          </Card>
        </div>
      ) : (
        <p className="mb-6 rounded-lg bg-stone-100 px-4 py-3 text-sm text-stone-600">O relatório de aderência mostra salários individuais e exige a permissão de ver remuneração.</p>
      )}

      {canApply && (
        <Card title="Aplicar o plano (Admin)" className="mb-6">
          <div className="mb-4 space-y-1 text-sm text-stone-700">
            <p><strong>{levelChanges.length}</strong> cargo(s) terão o nível alterado ou confirmado; {blocked.length > 0 && <><strong>{blocked.length}</strong> ficam de fora por conflito de banda; </>}{pending} cargo(s) do plano sem correspondência não serão tocados.</p>
            <p>Faixas: uma linha por cargo × unidade na tabela salarial, com referência = piso (posições de rede usam a faixa única do plano). O histórico anterior é preservado.</p>
            <p>Trilhas: uma por área, em <strong>rascunho</strong> (degraus que ainda não existem ficam de fora e são listados). Trilhas vigentes não são alteradas.</p>
            <p className="text-red-800">Nenhum salário de colaborador é alterado. Quem está abaixo do piso continua abaixo até haver decisão e registro de reajuste.</p>
          </div>
          <ActionForm action={applyCareerPlanAction} className="space-y-3">
            <input type="hidden" name="planId" value={b.id} />
            <label className="block max-w-xs text-sm"><span className="label">Vigência das faixas</span><input type="date" name="effectiveFrom" required className="input" /></label>
            <div className="flex flex-wrap gap-4 text-sm">
              <label className="flex items-center gap-2"><input type="checkbox" name="levels" defaultChecked /> Nível e família dos cargos</label>
              <label className="flex items-center gap-2"><input type="checkbox" name="salaries" defaultChecked /> Faixas na tabela salarial</label>
              <label className="flex items-center gap-2"><input type="checkbox" name="paths" defaultChecked /> Trilhas em rascunho</label>
            </div>
            <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="confirm" className="mt-1" /> Conferi as correspondências e a aderência; entendo que a tabela salarial passa a usar estas faixas a partir da vigência.</label>
            <Submit className="btn-gold" pendingText="Aplicando…">Aplicar plano</Submit>
          </ActionForm>
        </Card>
      )}
      {open && (
        <ActionForm action={discardCareerPlanAction} className="flex justify-end">
          <input type="hidden" name="planId" value={b.id} />
          <Submit className="btn-ghost" pendingText="Descartando…">Descartar importação</Submit>
        </ActionForm>
      )}
    </>
  );
}
