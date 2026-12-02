import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import { createHash, randomInt, randomUUID } from "node:crypto";
import type { z } from "zod";
import { prisma } from "../../../lib/prisma";
import { transporter, mailFrom } from "../../../lib/mailer";
import { HttpError } from "../../shared/errors/http-error";
import { JWT_SECRET } from "./auth.config";
import type { loginSchema, redefinirSchema } from "./auth.schemas";

// Mesmo custo de bcrypt para e-mail inexistente, sem gerar um hash a cada pedido.
const hashFicticio = bcrypt.hash("credencial-interna-sem-usuario", 10);
export const mensagemRecuperacao = "Se o e-mail estiver cadastrado, você receberá o código de recuperação.";

export async function login({ email, senha }: z.infer<typeof loginSchema>) {
  const emitidoEm = Date.now();
  const usuario = await prisma.usuario.findUnique({
    where: { email }, select: { id: true, senhaHash: true, status: true, bloqueioDisciplinarAte: true },
  });
  const valida = await bcrypt.compare(senha, usuario?.senhaHash ?? await hashFicticio);
  if (!usuario || !usuario.senhaHash || !valida) throw new HttpError(401, "Email ou senha inválidos");
  if (usuario.status !== "ATIVA" || (usuario.bloqueioDisciplinarAte && usuario.bloqueioDisciplinarAte > new Date())) throw new HttpError(403, "Conta sem permissão para acesso");
  return { token: jwt.sign({ id: usuario.id, emitidoEm }, JWT_SECRET, { algorithm: "HS256", jwtid: randomUUID(), expiresIn: "1h" }) };
}

// Sessão ativa ganha mais 1 h. O token antigo não é revogado: expira sozinho e não derruba requisições em andamento.
// emitidoEm continua sendo o do login, então troca de senha e revogação geral seguem derrubando a sessão renovada.
const SESSAO_MAXIMA_MS = 30 * 24 * 3600 * 1000;

export async function renovar(usuarioId: string, tokenHash: string, emitidoEm: number) {
  if (Date.now() - emitidoEm > SESSAO_MAXIMA_MS) throw new HttpError(401, "Sessão expirada. Entre novamente");
  const token = jwt.sign({ id: usuarioId, emitidoEm }, JWT_SECRET, { algorithm: "HS256", jwtid: randomUUID(), expiresIn: "1h" });
  // As notificações do navegador ficam presas à sessão: passam para o token novo, para o logout continuar desligando-as.
  await prisma.dispositivoUsuario.updateMany({ where: { usuarioId, sessaoHash: tokenHash, plataforma: "WEB" },
    data: { sessaoHash: createHash("sha256").update(token).digest("hex") } });
  return { token };
}

export async function logout(usuarioId: string, tokenHash: string, expiraEm: Date) {
  await prisma.$transaction(async tx => {
    await tx.tokenRevogado.createMany({ data: [{ tokenHash, usuarioId, expiraEm }], skipDuplicates: true });
    await tx.entregaNotificacao.updateMany({ where: { dispositivo: { usuarioId, sessaoHash: tokenHash, plataforma: "WEB" },
      status: { in: ["PENDENTE", "FALHOU", "PROCESSANDO"] } }, data: { status: "CANCELADA" } });
    await tx.dispositivoUsuario.updateMany({ where: { usuarioId, sessaoHash: tokenHash, plataforma: "WEB" },
      data: { ativo: false, sessaoHash: null } });
  });
}

export async function recuperarSenha(email: string) {
  const usuario = await prisma.usuario.findUnique({ where: { email }, select: { id: true } });
  if (!usuario) return;
  const codigo = randomInt(100000, 1000000).toString();
  const tokenHash = await bcrypt.hash(codigo, 10);
  const token = await prisma.$transaction(async (tx) => {
    // Serializa emissões por usuário, inclusive quando dois reenvios chegam juntos.
    await tx.$queryRaw`SELECT "id" FROM "Usuario" WHERE "id" = ${usuario.id}::uuid FOR UPDATE`;
    await tx.tokenAcesso.updateMany({
      where: { usuarioId: usuario.id, tipo: "RECUPERACAO_SENHA", utilizadoEm: null },
      data: { utilizadoEm: new Date() },
    });
    return tx.tokenAcesso.create({ data: {
      usuarioId: usuario.id, tipo: "RECUPERACAO_SENHA", tokenHash,
      expiraEm: new Date(Date.now() + 15 * 60 * 1000),
    } });
  });
  try {
    await transporter.sendMail({ from: mailFrom, to: email, subject: "Código de Recuperação de Senha",
      text: `Seu código de recuperação é: ${codigo}. Ele expira em 15 minutos.` });
  } catch {
    await prisma.tokenAcesso.updateMany({ where: { id: token.id }, data: { utilizadoEm: new Date() } });
    // Resposta pública idêntica: falha SMTP não deve revelar existência da conta.
    console.error("Falha no envio de recuperação de senha");
  }
}

export async function redefinirSenha({ email, codigo, novaSenha }: z.infer<typeof redefinirSchema>) {
  const invalido = () => new HttpError(400, "Código inválido ou expirado");
  const usuario = await prisma.usuario.findUnique({ where: { email }, select: { id: true } });
  if (!usuario) throw invalido();
  const token = await prisma.tokenAcesso.findFirst({
    where: { usuarioId: usuario.id, tipo: "RECUPERACAO_SENHA", utilizadoEm: null, expiraEm: { gt: new Date() } },
    orderBy: { criadoEm: "desc" },
  });
  if (!token || !await bcrypt.compare(codigo, token.tokenHash)) throw invalido();
  const senhaHash = await bcrypt.hash(novaSenha, 10);
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Usuario" WHERE "id" = ${usuario.id}::uuid FOR UPDATE`;
    const consumo = await tx.tokenAcesso.updateMany({
      where: { id: token.id, utilizadoEm: null, expiraEm: { gt: new Date() } },
      data: { utilizadoEm: new Date() },
    });
    if (consumo.count !== 1) throw invalido();
    await tx.usuario.update({ where: { id: usuario.id }, data: { senhaHash, deveAlterarSenha: false, tokensRevogadosAte: new Date() } });
  });
}
