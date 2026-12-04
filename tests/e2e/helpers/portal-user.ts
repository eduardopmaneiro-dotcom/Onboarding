/**
 * Auxiliar do teste de segurança: garante um colaborador com acesso ao portal e senha conhecida
 * (só no banco de teste). Imprime o CPF de login (somente dígitos) na saída.
 */
import { prisma } from "../../../src/lib/prisma";
import { normalizeCpf, revealCpf } from "../../../src/lib/cpf";
import { hashPassword } from "../../../src/lib/password";
import { asUser } from "../../../prisma/demo-recruitment";
import { grantPortal } from "../../../src/modules/portal/service";

async function main() {
  const PASS = process.argv[2] ?? "Riale@2026Seguro";
  let e = await prisma.employee.findFirst({ where: { status: "ATIVO", portalUserId: { not: null } } });
  if (!e) {
    const cand = await prisma.employee.findFirstOrThrow({ where: { status: "ATIVO", cpfEnc: { not: null }, cpfHash: { not: null } }, orderBy: { createdAt: "asc" } });
    // sem e-mail no seed, ou e-mail já usado por outro login: usa um e-mail de teste
    if (!cand.email || (await prisma.user.findUnique({ where: { email: cand.email } }))) await prisma.employee.update({ where: { id: cand.id }, data: { email: `portal.${cand.id}@exemplo.com.br` } });
    await grantPortal(await asUser(prisma, "rh@rialehoteis.com.br"), cand.id);
    e = await prisma.employee.findUniqueOrThrow({ where: { id: cand.id } });
  }
  await prisma.user.update({ where: { id: e.portalUserId! }, data: { passwordHash: await hashPassword(PASS), mustChangePassword: false, active: true, failedLoginCount: 0, lockedUntil: null } });
  console.log(normalizeCpf(revealCpf(e.cpfEnc!)));
  await prisma.$disconnect();
}
main();
