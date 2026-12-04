/**
 * Exemplar SINTÉTICO do Plano de Carreira, no mesmo formato HTML dos documentos do RH
 * (seções 4, 7 e 8; blocos .fam/.deg; selos). Nenhum dado real.
 */
export type FakeStep = { band: string; label: string; pill: "p-aqui" | "p-vago" | "p-fora" | "p-rede" | "p-fut"; pillText?: string; range?: [number, number]; time?: string; edu?: string; lang?: string };
export type FakeDoc = { unit: string; area: string; category: string; bands: Record<string, [number, number]>; own: FakeStep[]; others?: Array<{ area: string; steps: FakeStep[] }> };

const n = (v: number) => v.toLocaleString("pt-BR");
const PILL_TEXT: Record<FakeStep["pill"], string> = { "p-aqui": "nesta unidade", "p-vago": "vaga aberta aqui", "p-fora": "em outra unidade", "p-rede": "posição de rede", "p-fut": "ainda não existe" };

function deg(s: FakeStep) {
  return `<div class="deg"><div class="top"><span class="bn">${s.band}</span> <span class="cg">${s.label}</span> <span class="pill ${s.pill}">${s.pillText ?? PILL_TEXT[s.pill]}</span> ${s.range ? `<span class="fx">R$ ${n(s.range[0])} a R$ ${n(s.range[1])}</span>` : ""} </div>
<p><b>O que muda:</b> Responsabilidade do degrau ${s.band}.</p>
<p><b>O que você precisa dominar:</b> Rotina do cargo ${s.label} sem supervisão.</p>
<p class="req"><b>Formação:</b> ${s.edu ?? "Ensino médio completo"} &nbsp;·&nbsp; <b>Tempo mínimo:</b> ${s.time ?? "—"} &nbsp;·&nbsp; <b>Idioma:</b> ${s.lang ?? "Não exigido"}</p>
</div>`;
}
const fam = (area: string, steps: FakeStep[]) => `<div class="fam"><h3>${area}</h3><p class="intro">Área ${area}.</p>\n${steps.map(deg).join("\n")}\n</div>`;

export function fakePlanHtml(d: FakeDoc): string {
  const rows = Object.entries(d.bands).map(([b, [a, z]]) => `<tr><td><b>${b}</b></td><td>Nome ${b}</td><td>Descrição</td><td class="num">${n(a)} a ${n(z)}</td></tr>`).join("\n");
  return `<!doctype html><html><head><meta charset="utf-8"><title>Plano</title></head><body><div class="page">
<h1>Plano de Carreira</h1>
<p class="sub">${d.area} — Hotel ${d.unit}</p>
<h2><span class="n">1.</span> Os caminhos de crescimento</h2><p>Texto.</p>
<h2><span class="n">4.</span> As bandas e as faixas no ${d.unit}</h2>
<table><thead><tr><th>Banda</th><th>Nome</th><th>O que</th><th class="num">Faixa</th></tr></thead><tbody>
${rows}
</tbody></table>
<p>O ${d.unit} é <b>categoria ${d.category}</b>. A classificação é revista uma vez por ano.</p>
<h2><span class="n">5.</span> A estrutura</h2><p>Texto.</p>
<h2><span class="n">6.</span> Os caminhos a partir do seu cargo</h2>
<div class="fam"><h3>${d.area}</h3><div class="deg"><div class="top"><span class="bn">N1</span> <span class="cg">Mapa sem faixa</span> </div><p><b>Subir na sua área:</b> texto</p></div></div>
<h2><span class="n">7.</span> A sua trilha em detalhe</h2>
${fam(d.area, d.own)}
<h2><span class="n">8.</span> Os degraus de outras áreas</h2>
${(d.others ?? []).map((o) => fam(o.area, o.steps)).join("\n")}
<h2><span class="n">9.</span> Quando o próximo degrau não existe</h2><p>Texto.</p>
</div></body></html>`;
}

export const BANDS_A: Record<string, [number, number]> = { N0: [1000, 1200], N1: [2000, 2400], N2: [2300, 2800], N3: [2700, 3400], N4: [3100, 3900], N5: [3500, 4700], N6: [4600, 6900], N7: [7600, 12100] };
export const BANDS_B: Record<string, [number, number]> = { N0: [900, 1100], N1: [1800, 2200], N2: [2100, 2500], N3: [2400, 3100], N4: [2800, 3500], N5: [3150, 4200], N6: [4150, 6200], N7: [6800, 10900] };
