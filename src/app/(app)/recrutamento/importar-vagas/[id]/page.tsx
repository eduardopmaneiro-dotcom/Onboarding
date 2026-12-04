import Link from "next/link";
import { requirePermission } from "@/lib/session";
import { fmtDate, fmtDateTime } from "@/lib/datetime";
import { getAtsBatch, type RowAction } from "@/modules/integrations/solides/ats-import";
import { ATS_STATUS, plain } from "@/modules/integrations/solides/ats-rules";
import { ActionForm, Submit } from "@/components/forms";
import { Badge, Card, PageHeader } from "@/components/ui";
import { commitAtsAction, discardAtsAction, saveAtsDecisionsAction } from "../actions";

export const metadata = { title: "Revisar importação de vagas" };

const CONTRACT_LABEL: Record<string, string> = { CLT: "CLT", PJ: "PJ", ESTAGIO: "Estágio", APRENDIZ: "Jovem aprendiz", TEMPORARIO: "Temporário" };

const ACTION: Record<RowAction, { l: string; t: "green" | "gold" | "red" | "gray" | "blue" }> = {
  CRIAR: { l: "Será criada", t: "green" }, VINCULAR: { l: "Será vinculada", t: "blue" }, ATUALIZAR: { l: "Será atualizada", t: "blue" },
  SEM_MUDANCA: { l: "Já importada", t: "gray" }, PENDENTE: { l: "Pendente", t: "gold" }, ERRO: { l: "Erro na planilha", t: "red" }, IGNORAR: { l: "Ignorada", t: "gray" },
};

export default async function AtsBatchPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ f?: string }> }) {
  const user = await requirePermission("importacao.executar");
  const { id } = await params;
  const { f } = await searchParams;
  const { batch: b, rows, decisions: d, plans, structure: st } = await getAtsBatch(user, id);
  const open = b.status === "CARREGADO";
  const count = (a: RowAction) => plans.filter((p) => p.action === a).length;
  const unitName = (uid: string) => st.units.find((u) => u.id === uid)?.name ?? "—";
  const n = (pred: (r: (typeof rows)[number]) => boolean) => rows.filter(pred).length;
  const unitKeys = [...new Set(rows.map((r) => plain(r.unit)))];
  const deptKeys = Object.keys(d.departments).sort();
  const titles = [...new Set(rows.map((r) => r.title))].sort((a, c) => Number(!!d.positions[a]) - Number(!!d.positions[c]) || a.localeCompare(c));
  const contractKeys = [...new Set(rows.map((r) => plain(r.contractText)))];
  const shown = plans.filter((p) => (!f ? true : p.action === f));
  const summary = b.summary as Record<string, number> | null;

  return (
    <>
      <PageHeader title={b.fileName} breadcrumb={{ href: "/recrutamento/importar-vagas", label: "Importar vagas da Sólides" }}
        subtitle={`${rows.length} vagas · carregada em ${fmtDateTime(b.createdAt)}`} />
      {b.status === "IMPORTADO" && summary && (
        <p className="mb-4 rounded-lg bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          Importação concluída em {fmtDateTime(b.committedAt)}: <strong>{summary.CRIAR}</strong> vaga(s) criada(s) ({summary.abertas} aberta(s)), <strong>{summary.VINCULAR}</strong> vinculada(s), <strong>{summary.ATUALIZAR}</strong> atualizada(s).
          {summary.PENDENTE + summary.ERRO + summary.IGNORAR > 0 && ` ${summary.PENDENTE + summary.ERRO + summary.IGNORAR} ficaram de fora — reimporte a planilha depois de resolver as pendências; o que já entrou não é duplicado.`}
        </p>
      )}
      {b.status === "DESCARTADO" && <p className="mb-4 rounded-lg bg-stone-100 px-4 py-3 text-sm text-stone-600">Importação descartada.</p>}

      {open && (
        <>
          <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-7">
            <Link href="?" className="card p-3 hover:border-gold-400"><p className="text-xs text-stone-500">Todas</p><p className="font-serif text-2xl text-riale-900">{plans.length}</p></Link>
            {(Object.keys(ACTION) as RowAction[]).filter((a) => count(a)).map((a) => (
              <Link key={a} href={`?f=${a}`} className={`card p-3 hover:border-gold-400 ${f === a ? "border-gold-400" : ""}`}><p className="text-xs text-stone-500">{ACTION[a].l}</p><p className="font-serif text-2xl text-riale-900">{count(a)}</p></Link>
            ))}
          </div>

          <ActionForm action={saveAtsDecisionsAction} className="space-y-6">
            <input type="hidden" name="batchId" value={b.id} />
            <div className="grid gap-6 lg:grid-cols-2">
              <Card title="Unidades">
                <div className="space-y-3">
                  {unitKeys.map((k) => (
                    <label key={k || "vazio"} className="block text-sm"><span className="label">{k ? `“${rows.find((r) => plain(r.unit) === k)!.unit}”` : "(em branco)"} · {n((r) => plain(r.unit) === k)} vaga(s)</span>
                      <select name={`unit::${k}`} defaultValue={d.units[k] ?? ""} className={`input ${!d.units[k] ? "border-gold-400" : ""}`}>
                        <option value="">— pendente —</option>{st.units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                      </select>
                    </label>
                  ))}
                </div>
              </Card>
              <Card title="Tipo de contrato">
                <div className="space-y-3">
                  {contractKeys.map((k) => (
                    <label key={k || "vazio"} className="block text-sm"><span className="label">{k ? `“${rows.find((r) => plain(r.contractText) === k)!.contractText}”` : "(em branco)"} · {n((r) => plain(r.contractText) === k)} vaga(s)</span>
                      <select name={`contract::${k}`} defaultValue={d.contracts[k] ?? ""} className={`input ${!d.contracts[k] ? "border-gold-400" : ""}`}>
                        <option value="">— pendente —</option>{Object.entries(CONTRACT_LABEL).map(([c, l]) => <option key={c} value={c}>{l}</option>)}
                      </select>
                    </label>
                  ))}
                </div>
              </Card>
            </div>

            <Card title={`Departamentos (${deptKeys.length})`}>
              <p className="mb-3 text-xs text-stone-500">Equivalências diretas são sugeridas (ex.: “Restaurante” → A&amp;B — Salão). Áreas que não existem na estrutura (Eventos, Marketing, Gerência…) ficam pendentes para você escolher.</p>
              <div className="-mx-5 -mb-5 overflow-x-auto">
                <table className="table">
                  <thead><tr><th>Unidade</th><th>Na Sólides</th><th className="text-center">Vagas</th><th>Departamento na plataforma</th></tr></thead>
                  <tbody>
                    {deptKeys.map((k) => {
                      const [uid, text] = [k.slice(0, k.indexOf("|")), k.slice(k.indexOf("|") + 1)];
                      const sample = rows.find((r) => d.units[plain(r.unit)] === uid && plain(r.department) === text);
                      return (
                        <tr key={k}>
                          <td className="text-sm">{unitName(uid)}</td>
                          <td className="font-medium">{text ? `“${sample?.department ?? text}”` : <em className="text-stone-400">(em branco)</em>}</td>
                          <td className="text-center text-xs">{n((r) => d.units[plain(r.unit)] === uid && plain(r.department) === text)}</td>
                          <td>
                            <select name={`dept::${k}`} defaultValue={d.departments[k] ?? ""} className={`input py-1.5 ${!d.departments[k] ? "border-gold-400" : ""}`}>
                              <option value="">— pendente —</option>{st.departments.filter((x) => x.unitId === uid).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                            </select>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card>

            <Card title={`Cargos (${titles.length} títulos)`}>
              <p className="mb-3 text-xs text-stone-500">O título da Sólides costuma trazer detalhes (“Garçom - Restaurante Peregrino”, “… - Riale Flamengo”). A sugestão usa o cargo do catálogo; o título original fica guardado na vaga e vira apelido do cargo. Títulos que casam com mais de um cargo (duplicidade no catálogo) ficam pendentes.</p>
              <div className="-mx-5 -mb-5 overflow-x-auto">
                <table className="table">
                  <thead><tr><th>Na Sólides</th><th className="text-center">Vagas</th><th>Cargo do catálogo</th></tr></thead>
                  <tbody>
                    {titles.map((t) => (
                      <tr key={t}>
                        <td className="font-medium">“{t}”</td>
                        <td className="text-center text-xs">{n((r) => r.title === t)}</td>
                        <td>
                          <select name={`pos::${t}`} defaultValue={d.positions[t] ?? ""} className={`input py-1.5 ${!d.positions[t] ? "border-gold-400" : ""}`}>
                            <option value="">— pendente —</option><option value="NEW">+ Criar cargo novo (nível a definir)…</option>
                            {st.positions.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
                          </select>
                          {d.positions[t] === "NEW" && <input name={`title::${t}`} defaultValue={d.newTitles[t] ?? t.split(/\s+[-–]\s+/)[0]} className="input mt-1 py-1.5" placeholder="Nome do novo cargo" />}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>

            <Card title={`Prévia — ${shown.length} vaga(s)${f ? ` (${ACTION[f as RowAction]?.l ?? f})` : ""}`}>
              <div className="-mx-5 -mb-5 overflow-x-auto">
                <table className="table">
                  <thead><tr><th>Sólides</th><th>Vaga</th><th>Status</th><th>Resultado</th><th>Decisão</th></tr></thead>
                  <tbody>
                    {shown.map((p) => {
                      const s = ATS_STATUS[plain(p.row.statusText)];
                      const choice = d.rows[p.row.code] ?? "auto";
                      return (
                        <tr key={p.row.line}>
                          <td className="text-xs">{p.row.url ? <a href={p.row.url} target="_blank" rel="noreferrer" className="font-medium text-riale-900 hover:underline">{p.row.code}</a> : p.row.code}<p className="text-stone-400">linha {p.row.line}</p></td>
                          <td className="text-sm"><p className="font-medium text-riale-900">{p.row.title}</p><p className="text-xs text-stone-500">{[p.row.unit || "unidade em branco", p.row.department || "depto. em branco", `${p.row.headcount ?? "?"} posição(ões)`, p.row.openedAt ? fmtDate(new Date(`${p.row.openedAt}T12:00:00`)) : null].filter(Boolean).join(" · ")}</p></td>
                          <td className="text-xs">{p.row.statusText}{s && <p className="text-stone-400">→ {s.label}</p>}</td>
                          <td className="max-w-sm text-xs">
                            <Badge tone={ACTION[p.action].t}>{ACTION[p.action].l}</Badge>
                            {p.linkedJob && <p className="mt-1">Vaga {p.linkedJob.code}</p>}
                            {p.changes.length > 0 && <p className="mt-1 text-stone-500">{p.changes.join(" · ")}</p>}
                            {p.reasons.map((r) => <p key={r} className="mt-1 text-stone-500">{r}</p>)}
                          </td>
                          <td>
                            {["CRIAR", "PENDENTE", "VINCULAR", "IGNORAR"].includes(p.action) && (
                              <select name={`row::${p.row.code}`} defaultValue={choice} className="input py-1 text-xs">
                                <option value="auto">Automático</option>
                                {p.duplicates.map((j) => <option key={j.id} value={`vincular:${j.id}`}>Vincular a {j.code}</option>)}
                                {p.duplicates.length > 0 && <option value="criar">Criar mesmo assim</option>}
                                <option value="ignorar">Não importar</option>
                              </select>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card>

            <div className="sticky bottom-0 flex flex-wrap items-center gap-3 border-t border-stone-200 bg-white/95 py-3">
              <Submit className="btn-primary">Salvar correspondências e recalcular</Submit>
              <span className="text-xs text-stone-500">Salve antes de importar — a importação usa as escolhas salvas.</span>
            </div>
          </ActionForm>

          <div className="mt-6 grid gap-6 lg:grid-cols-2">
            <Card title="2. Importar">
              <p className="mb-3 text-sm text-stone-600">Serão gravadas <strong>{count("CRIAR")}</strong> vaga(s) nova(s), <strong>{count("VINCULAR")}</strong> vínculo(s) com vagas já cadastradas e <strong>{count("ATUALIZAR")}</strong> atualização(ões). {count("PENDENTE") + count("ERRO")} linha(s) pendente(s) ou com erro ficam de fora até serem resolvidas.</p>
              <p className="mb-3 text-xs text-stone-500">A Sólides não informa o motivo da vaga nem a escala: nas vagas abertas, complete esses campos na tela da vaga. Vagas concluídas entram como histórico, sem data de fechamento (a planilha não traz).</p>
              <ActionForm action={commitAtsAction}>
                <input type="hidden" name="batchId" value={b.id} />
                <Submit className="btn-gold" pendingText="Importando…">Importar vagas</Submit>
              </ActionForm>
            </Card>
            <Card title="Descartar">
              <p className="mb-3 text-sm text-stone-600">Descarta este carregamento sem gravar nada.</p>
              <ActionForm action={discardAtsAction}>
                <input type="hidden" name="batchId" value={b.id} />
                <Submit className="btn-ghost" pendingText="Descartando…">Descartar importação</Submit>
              </ActionForm>
            </Card>
          </div>
        </>
      )}
    </>
  );
}
