import { can, requirePermission } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { todayKey } from "@/lib/datetime";
import { buildExecutive, SECTIONS, type SectionKey } from "@/modules/analytics/executive";
import { Badge, Card, PageHeader, TableWrap } from "@/components/ui";

export const metadata = { title: "Relatório executivo" };
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const show = (v: string | number | null) => (v === null ? "—" : typeof v === "number" ? v.toLocaleString("pt-BR", { maximumFractionDigits: 2 }) : v);

export default async function ExecutivePage({ searchParams }: { searchParams: Promise<{ gran?: string; ref?: string; unidade?: string; secao?: string | string[]; gerar?: string }> }) {
  const user = await requirePermission("relatorios.executivo");
  const sp = await searchParams;
  const secoes = ([] as string[]).concat(sp.secao ?? []);
  const units = await prisma.unit.findMany({ where: { active: true, ...(user.role === "RH" && user.unitId ? { id: user.unitId } : {}) }, orderBy: { name: "asc" }, select: { id: true, name: true } });
  const r = sp.gerar ? await buildExecutive(user, { gran: sp.gran, ref: sp.ref, unidade: sp.unidade, secoes }) : null;
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries({ gran: sp.gran, ref: sp.ref, unidade: sp.unidade })) if (v) qs.set(k, v);
  for (const s of secoes) qs.append("secao", s);
  const exp = can(user, "relatorios.exportar");
  return (
    <>
      <PageHeader title="Relatório executivo" subtitle="Consolidado de recrutamento, SLA, produtividade, turnover, remuneração, benefícios, pesquisa salarial e carreira — mesmos cálculos das telas de cada módulo." breadcrumb={{ href: "/relatorios", label: "Relatórios" }}
        actions={r && exp ? <><a href={`/api/v1/reports/executivo?${qs}&formato=xlsx`} className="btn-ghost">Baixar Excel</a><a href={`/api/v1/reports/executivo?${qs}&formato=pdf`} className="btn-primary">Baixar PDF</a></> : undefined} />
      <form className="mb-6 rounded-xl border border-stone-200 bg-white p-4">
        <input type="hidden" name="gerar" value="1" />
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-xs text-stone-500">Período<select name="gran" defaultValue={sp.gran ?? "ano"} className="input"><option value="mes">Mês</option><option value="trimestre">Trimestre</option><option value="ano">Ano</option></select></label>
          <label className="text-xs text-stone-500">Referência<input type="date" name="ref" defaultValue={sp.ref ?? todayKey()} className="input" /></label>
          <label className="text-xs text-stone-500">Unidade<select name="unidade" defaultValue={sp.unidade ?? ""} className="input">{!(user.role === "RH" && user.unitId) && <option value="">Todas</option>}{units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></label>
          <button className="btn-primary">Gerar</button>
        </div>
        <div className="mt-3 flex flex-wrap gap-3 text-sm">
          {(Object.keys(SECTIONS) as SectionKey[]).map((k) => {
            const ok = can(user, SECTIONS[k].perm);
            return <label key={k} className={`flex items-center gap-1 ${ok ? "" : "text-stone-300"}`}><input type="checkbox" name="secao" value={k} defaultChecked={ok && (secoes.length === 0 || secoes.includes(k))} disabled={!ok} /> {SECTIONS[k].label}</label>;
          })}
        </div>
      </form>
      {!r ? <p className="text-sm text-stone-500">Escolha o período e as seções e clique em Gerar.</p> : (
        <div className="space-y-6">
          <p className="text-sm text-stone-500">{r.period.label}{r.unitFilter ? ` · ${units.find((u) => u.id === r.unitFilter)?.name}` : " · todas as unidades"}</p>
          {r.sections.map((s) => (
            <Card key={s.key} title={s.label}>
              {"omitted" in s ? <Badge>{s.omitted}</Badge> : s.blocks.map((b) => (
                <div key={b.title} className="mb-5 last:mb-0">
                  <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-gold-600">{b.title}</p>
                  {b.rows.length === 0 ? <p className="text-sm text-stone-400">Sem dados no período.</p> : (
                    <TableWrap><table className="table"><thead><tr>{b.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
                      <tbody>{b.rows.map((row, i) => <tr key={i}>{row.map((v, j) => <td key={j} className={j ? "text-right tabular-nums" : ""}>{show(v)}</td>)}</tr>)}</tbody></table></TableWrap>
                  )}
                  {b.note && <p className="mt-1 text-xs text-amber-700">{b.note}</p>}
                </div>
              ))}
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
