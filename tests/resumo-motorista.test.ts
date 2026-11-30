import { before, beforeEach, after, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { PrismaClient } from "../generated/prisma";
import { adapterMemoria } from "./helpers/postgres-memoria";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import jwt from "jsonwebtoken";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test";
process.env.JWT_SECRET = "segredo-exclusivo-dos-testes-sem-uso-real";
process.env.MAILTRAP_USER = "test"; process.env.MAILTRAP_PASS = "test"; process.env.SMTP_FROM = "test@example.com";
process.env.RESUMO_MOTORISTA_EMAIL_ENABLED = "true";
process.env.MOTORISTA_PAINEL_URL = "https://motorista.example.com/viagens";
const db = new PGlite(), prisma = new PrismaClient({ adapter: adapterMemoria(db) });
const MINUTO = 60000;
let fila: typeof import("../src/modules/notificacoes/resumo-motorista.fila");
let resumoService: typeof import("../src/modules/notificacoes/resumo-motorista.service");
let preferenciasService: typeof import("../src/modules/notificacoes/notificacoes.service");
let server: Server, base: string, operador: string, unidade: string, contador = 0;
let trecho: string, motorista: string, extra: string, pontoOrigem: string, pontoDestino: string, participacao: string, agora: Date;
const emails: { to: string; subject: string; text: string; html: string; messageId: string }[] = [];
const enviar = async (email: (typeof emails)[number]) => { emails.push(email); };
async function pessoa(perfil: "OPERADOR" | "MOTORISTA" | "ESTUDANTE", nome: string = perfil) {
  const n = ++contador;
  return prisma.usuario.create({ data: { nome, perfil, status: "ATIVA", cpf: String(n).padStart(11, "0"), telefone: "53999999999", email: `pessoa${n}@example.com` } });
}
async function criarMotorista() {
  const u = await pessoa("MOTORISTA");
  return prisma.motorista.create({ data: { usuarioId: u.id, numeroCnh: String(contador).padStart(11, "0"), categoriaCnh: "D", validadeCnh: new Date("2035-12-31") } });
}
async function passageiro(nome: string, alocacao: "VEICULO" | "EXTRA", status: "CONFIRMADA" | "EM_ESPERA" = "CONFIRMADA") {
  const u = await pessoa("ESTUDANTE", nome);
  const e = await prisma.estudante.create({ data: { usuarioId: u.id, unidadeEnsinoId: unidade, matricula: String(contador), previsaoConclusao: new Date("2030-12-31"), statusCadastro: "APROVADO" } });
  return prisma.participacaoTrecho.create({ data: { trechoId: trecho, estudanteId: e.id, origemId: pontoOrigem, destinoId: pontoDestino, alocacao: status === "CONFIRMADA" ? alocacao : null, status } });
}
before(async () => {
  for (const pasta of readdirSync("prisma/migrations").filter(p => /^\d/.test(p)).sort()) await db.exec(readFileSync(`prisma/migrations/${pasta}/migration.sql`, "utf8"));
  (globalThis as unknown as { prisma: PrismaClient }).prisma = prisma;
  operador = (await pessoa("OPERADOR")).id;
  const ponto = await prisma.pontoParada.create({ data: { nome: "Universidade", cidade: "Pelotas" } });
  unidade = (await prisma.unidadeEnsino.create({ data: { nome: "Campus", pontoParada: { connect: { id: ponto.id } }, instituicaoEnsino: { create: { nome: "Universidade", tipo: "FACULDADE" } } } })).id;
  fila = await import("../src/modules/notificacoes/resumo-motorista.fila");
  resumoService = await import("../src/modules/notificacoes/resumo-motorista.service");
  preferenciasService = await import("../src/modules/notificacoes/notificacoes.service");
  const app = (await import("../src/app")).default;
  server = app.listen(0, "127.0.0.1"); await new Promise<void>(resolve => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/notificacoes`;
});
beforeEach(async () => {
  process.env.RESUMO_MOTORISTA_EMAIL_ENABLED = "true";
  await prisma.trechoViagem.updateMany({ data: { status: "CONCLUIDO" } });
  await prisma.entregaNotificacao.updateMany({ where: { canal: "EMAIL" }, data: { status: "CANCELADA" } });
  emails.length = 0; agora = new Date();
  const m = await criarMotorista(), x = await criarMotorista(); motorista = m.usuarioId; extra = x.usuarioId;
  const v = await prisma.veiculo.create({ data: { placa: `A${String(++contador).padStart(6, "0")}`, identificacao: "Ônibus 01", capacidade: 3, tipo: "ONIBUS" } });
  const van = await prisma.veiculo.create({ data: { placa: `V${String(++contador).padStart(6, "0")}`, identificacao: "Van 01", capacidade: 2, tipo: "VAN" } });
  const viagem = await prisma.viagem.create({ data: { data: agora, turno: "MANHA", nomeRota: "Centro", criadaPor: { connect: { id: operador } }, rota: { create: { nome: `Rota ${contador}` } } } });
  const t = await prisma.trechoViagem.create({ data: { viagemId: viagem.id, sentido: "IDA", status: "ABERTO", motoristaId: m.id, motoristaExtraId: x.id,
    veiculoId: v.id, veiculoExtraId: van.id, capacidade: 3, capacidadeExtra: 2, saidaPrevistaEm: new Date(agora.getTime() + 50 * MINUTO),
    chegadaPrevistaEm: new Date(agora.getTime() + 100 * MINUTO), limiteConfirmacaoEm: agora, limiteCancelamentoEm: agora } });
  trecho = t.id;
  const origem = await prisma.pontoParada.create({ data: { nome: "Centro", cidade: "Pedro Osório" } });
  const destino = await prisma.pontoParada.create({ data: { nome: "Campus", cidade: "Pelotas" } });
  pontoOrigem = (await prisma.paradaTrecho.create({ data: { trechoId: trecho, pontoParadaId: origem.id, ordem: 1, nome: "Centro", cidade: "Pedro Osório" } })).id;
  pontoDestino = (await prisma.paradaTrecho.create({ data: { trechoId: trecho, pontoParadaId: destino.id, ordem: 2, nome: "Campus", cidade: "Pelotas" } })).id;
  participacao = (await passageiro("Ana Silva", "VEICULO")).id;
  await passageiro("João da Van", "EXTRA"); await passageiro("Pessoa em espera", "VEICULO", "EM_ESPERA");
});
after(async () => { if (server) await new Promise<void>(resolve => server.close(() => resolve())); await prisma.$disconnect(); await db.close(); });

test("resumo inicial separa veículos, grupos e vagas; polling não duplica", async () => {
  await fila.agendarResumosMotorista(agora); await fila.agendarResumosMotorista(agora);
  await fila.processarEmailsMotorista(agora, enviar); await fila.processarEmailsMotorista(agora, enviar);
  assert.equal(emails.length, 2);
  const bus = emails.find(e => e.text.includes("Ônibus 01"))!, van = emails.find(e => e.text.includes("Van 01"))!;
  assert.ok(bus.text.includes("Pedro Osório → Pelotas"));
  assert.ok(bus.text.includes("Capacidade: 3")); assert.ok(bus.text.includes("Vagas disponíveis: 2"));
  assert.ok(bus.text.includes("1. Ana Silva")); assert.ok(!bus.text.includes("João da Van"));
  assert.ok(van.text.includes("João da Van")); assert.ok(van.text.includes("Vagas disponíveis: 1"));
  for (const e of emails) { assert.ok(!e.text.includes("Pessoa em espera")); assert.ok(e.text.includes(`trechoId=${trecho}`)); }
  assert.equal(await prisma.entregaNotificacao.count({ where: { canal: "EMAIL", status: "ENVIADA" } }), 2);
});
test("alterações são agrupadas por cinco minutos e envio velho é cancelado", async () => {
  await fila.agendarResumosMotorista(agora);
  await prisma.participacaoTrecho.update({ where: { id: participacao }, data: { status: "CANCELADA" } });
  const inicio = new Date(agora.getTime() + MINUTO);
  await fila.agendarResumosMotorista(inicio); await fila.processarEmailsMotorista(inicio, enviar);
  assert.equal(emails.length, 1); assert.ok(emails[0].text.includes("Van 01"));
  await fila.agendarResumosMotorista(new Date(inicio.getTime() + 4 * MINUTO));
  assert.equal(await prisma.entregaNotificacao.count({ where: { canal: "EMAIL", status: "PENDENTE" } }), 0);
  const fim = new Date(inicio.getTime() + 5 * MINUTO);
  await fila.agendarResumosMotorista(fim); await fila.processarEmailsMotorista(fim, enviar);
  assert.equal(emails.length, 2); assert.ok(emails[1].text.includes("Confirmados: 0"));
});
test("preferências e chave de ativação impedem envio; desligar canal não muda outros alertas", async () => {
  process.env.RESUMO_MOTORISTA_EMAIL_ENABLED = "false";
  await fila.agendarResumosMotorista(agora); assert.equal(await prisma.resumoMotorista.count({ where: { trechoId: trecho } }), 0);
  process.env.RESUMO_MOTORISTA_EMAIL_ENABLED = "true";
  await fila.agendarResumosMotorista(agora);
  await preferenciasService.atualizarPreferencias(motorista, { resumoMotoristaEmail: false });
  await preferenciasService.atualizarPreferencias(extra, { ativadas: false });
  await fila.processarEmailsMotorista(agora, enviar); assert.equal(emails.length, 0);
  const pref = await preferenciasService.consultarPreferencias(motorista); assert.equal(pref.operacao, true); assert.equal(pref.ativadas, true);
});
test("troca de motorista cancela fila antiga e agenda para o novo após agrupamento", async () => {
  await fila.agendarResumosMotorista(agora);
  const novo = await criarMotorista();
  const anterior = await prisma.usuario.findUniqueOrThrow({ where: { id: motorista } });
  await prisma.trechoViagem.update({ where: { id: trecho }, data: { motoristaId: novo.id } });
  await fila.processarEmailsMotorista(agora, enviar);
  assert.ok(!emails.some(e => e.to === anterior.email));
  const antiga = await prisma.notificacao.findFirstOrThrow({ where: { usuarioId: motorista, tipo: "RESUMO_MOTORISTA" }, include: { entregas: true } });
  assert.equal(antiga.entregas[0].status, "CANCELADA");
  await fila.agendarResumosMotorista(agora);
  const fim = new Date(agora.getTime() + 5 * MINUTO);
  await fila.agendarResumosMotorista(fim); await fila.processarEmailsMotorista(fim, enviar);
  const usuario = await prisma.usuario.findUniqueOrThrow({ where: { id: novo.usuarioId } });
  assert.ok(emails.some(e => e.to === usuario.email && e.text.includes("Ana Silva")));
});
test("cancelamento manda aviso sem lista de alunos e trecho iniciado não envia", async () => {
  await fila.agendarResumosMotorista(agora); await fila.processarEmailsMotorista(agora, enviar); emails.length = 0;
  await prisma.trechoViagem.update({ where: { id: trecho }, data: { status: "CANCELADO", motivoCancelamento: "Sem transporte" } });
  await fila.agendarResumosMotorista(agora); await fila.processarEmailsMotorista(agora, enviar);
  assert.equal(emails.length, 2); for (const e of emails) { assert.ok(e.text.includes("Viagem cancelada")); assert.ok(!e.text.includes("Ana Silva")); }
  await prisma.trechoViagem.update({ where: { id: trecho }, data: { status: "EM_ANDAMENTO", iniciadoEm: agora } });
  await fila.agendarResumosMotorista(agora); await fila.processarEmailsMotorista(agora, enviar); assert.equal(emails.length, 2);
});
test("falha SMTP agenda tentativa, não marca sucesso e preserva privacidade do erro", async () => {
  await fila.agendarResumosMotorista(agora);
  await fila.processarEmailsMotorista(agora, async () => { throw new Error("senha-secreta-do-SMTP"); });
  const falhas = await prisma.entregaNotificacao.findMany({ where: { canal: "EMAIL", status: "FALHOU" } });
  assert.equal(falhas.length, 2); assert.ok(falhas.every(f => f.proximaTentativaEm && f.ultimoErro === "FALHA_ENVIO_RESUMO"));
  await fila.processarEmailsMotorista(new Date(agora.getTime() + 2 * MINUTO), enviar); assert.equal(emails.length, 2);
});
test("prévia exige autenticação e atribuição; não há CPF, saldo ou credenciais", async () => {
  const path = `${base}/resumos-motorista/${trecho}`;
  assert.equal((await fetch(path)).status, 401);
  const request = (id: string, url = path) => fetch(url, { headers: { Authorization: `Bearer ${jwt.sign({ id }, process.env.JWT_SECRET!, { expiresIn: "1h" })}` } });
  assert.equal((await request(extra)).status, 403);
  const r = await request(motorista); assert.equal(r.status, 200);
  const corpo = await r.json() as any; assert.ok(corpo.texto.includes("Ana Silva"));
  for (const segredo of ["cpf", "senhaHash", "saldo", "MAILTRAP"]) assert.ok(!JSON.stringify(corpo).includes(segredo));
  assert.equal((await request(operador, `${path}?alocacao=EXTRA`)).status, 200);
});
test("HTML é escapado e dados fora da janela não geram e-mail", async () => {
  const p = await prisma.participacaoTrecho.findUniqueOrThrow({ where: { id: participacao }, include: { estudante: true } });
  await prisma.usuario.update({ where: { id: p.estudante.usuarioId }, data: { nome: '<script>alert("x")</script>' } });
  const r = (await resumoService.obterResumo(prisma, trecho, "VEICULO"))!;
  assert.ok(resumoService.formatarResumo(r, agora, new URL(process.env.MOTORISTA_PAINEL_URL!)).html.includes("&lt;script&gt;"));
  await prisma.trechoViagem.update({ where: { id: trecho }, data: { saidaPrevistaEm: new Date(agora.getTime() + 120 * MINUTO), chegadaPrevistaEm: new Date(agora.getTime() + 180 * MINUTO) } });
  await fila.agendarResumosMotorista(agora); assert.equal(await prisma.resumoMotorista.count({ where: { trechoId: trecho } }), 0);
});
test("SMTP usa o Mailtrap com texto e HTML; resultado recusado não vira sucesso", async ctx => {
  const { transporter } = await import("../lib/mailer");
  const chamadas: any[] = [];
  ctx.mock.method(transporter, "sendMail", async (args: any) => { chamadas.push(args); return { accepted: [args.to] }; });
  await fila.agendarResumosMotorista(agora); await fila.processarEmailsMotorista(agora);
  assert.equal(chamadas.length, 2); assert.ok(chamadas.every(e => e.text && e.html && e.from && e.messageId));
  ctx.mock.method(transporter, "sendMail", async () => ({ accepted: [] }));
  await assert.rejects(fila.enviarEmailResumo({ to: "teste@example.com", subject: "Teste", text: "Teste", html: "Teste", messageId: "teste" }), /não aceitou/);
});
test("e-mail alterado e resumo vencido invalidam entregas antigas", async () => {
  await fila.agendarResumosMotorista(agora);
  await prisma.usuario.update({ where: { id: motorista }, data: { email: `novo${++contador}@example.com` } });
  await fila.processarEmailsMotorista(new Date(agora.getTime() + 16 * MINUTO), enviar);
  assert.equal(emails.length, 0);
  assert.equal(await prisma.entregaNotificacao.count({ where: { canal: "EMAIL", status: "PENDENTE" } }), 0);
});
