import { before, after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import jwt from "jsonwebtoken";
import { PGlite } from "@electric-sql/pglite";
import { PrismaClient, Prisma } from "../generated/prisma";
import { adapterMemoria } from "./helpers/postgres-memoria";

async function catalogoApi(method: string, path: string, body?: unknown, ator: string | null = operadorId) {
  const res = await fetch(base.replace(/\/operacao$/, "") + path, { method,
    headers: { "Content-Type": "application/json", ...(ator ? { Authorization: `Bearer ${jwt.sign({ id: ator }, process.env.JWT_SECRET!, { expiresIn: "1h" })}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json() as any };
}

process.env.JWT_SECRET = "segredo-exclusivo-dos-testes-sem-uso-real";
process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test";
process.env.NODE_ENV = "test";
process.env.MAILTRAP_USER = "test"; process.env.MAILTRAP_PASS = "test";
process.env.SMTP_FROM = "test@example.com";
const db = new PGlite();
const prisma = new PrismaClient({ adapter: adapterMemoria(db) });
const instante = Date.UTC(2027, 0, 10, 12);
let server: Server;
let base: string;
let operadorId: string;
let semestreId: string;
let unidadeId: string;
let pontos: string[];
let contador = 1000;
let recursos: typeof import("../src/modules/operacao/recursos.service");
let inscricoes: typeof import("../src/modules/operacao/participacoes.service");
let execucao: typeof import("../src/modules/operacao/execucao.service");
let disciplina: typeof import("../src/modules/operacao/disciplina.service");
let vans: typeof import("../src/modules/operacao/van.service");

async function usuario(perfil: "ESTUDANTE" | "MOTORISTA" | "OPERADOR") {
  contador++;
  return prisma.usuario.create({ data: { nome: `Pessoa ${contador}`, cpf: String(contador).padStart(11, "0"),
    email: `${contador}@example.com`, telefone: "53999999999", perfil, status: "ATIVA" } });
}
async function aluno(saldo = "100.00") {
  const u = await usuario("ESTUDANTE");
  return prisma.estudante.create({ data: { usuarioId: u.id, unidadeEnsinoId: unidadeId, matricula: `M${contador}`,
    previsaoConclusao: new Date("2030-12-31"), statusCadastro: "APROVADO", carteira: { create: { saldo } } }, include: { carteira: true } });
}
async function motorista() {
  const u = await usuario("MOTORISTA");
  return prisma.motorista.create({ data: { usuarioId: u.id, numeroCnh: String(contador).padStart(11, "0"),
    categoriaCnh: "D", validadeCnh: new Date("2035-12-31") } });
}
async function veiculo(capacidade: number, tipo: "ONIBUS" | "VAN" = "ONIBUS") {
  contador++;
  return prisma.veiculo.create({ data: { placa: `T${String(contador).padStart(6, "0")}`, identificacao: `Veiculo ${contador}`, tipo, capacidade } });
}
async function viagem(minutos = 180, capacidade = 1) {
  const m = await motorista(), v = await veiculo(capacidade);
  const rota = await prisma.rota.create({ data: { nome: `Rota ${++contador}`, paradas: { create: pontos.map((pontoParadaId, i) => ({ pontoParadaId, ordem: i + 1 })) } } });
  const inicio = new Date(Date.now() + minutos * 60000);
  const result = await prisma.viagem.create({ data: { data: new Date("2027-01-10"), turno: "TARDE", nomeRota: rota.nome,
    rotaId: rota.id, criadaPorId: operadorId, trechos: { create: (["IDA", "VOLTA"] as const).map((sentido, index) => {
      const saida = new Date(inicio.getTime() + index * 180 * 60000);
      const lista = index ? [...pontos].reverse() : pontos;
      return { sentido, saidaPrevistaEm: saida, chegadaPrevistaEm: new Date(saida.getTime() + 3600000),
        limiteConfirmacaoEm: new Date(saida.getTime() - 3600000), limiteCancelamentoEm: new Date(saida.getTime() - 3600000),
        paradas: { create: lista.map((pontoParadaId, i) => ({ pontoParadaId, ordem: i + 1, nome: `Parada ${i}`, cidade: "Pelotas" })) } };
    }) } }, include: { trechos: { orderBy: { saidaPrevistaEm: "asc" }, include: { paradas: { orderBy: { ordem: "asc" } } } } } });
  for (const t of result.trechos) await recursos.alocar(t.id, { motoristaId: m.id, veiculoId: v.id,
    motoristaExtraId: null, veiculoExtraId: null, motivo: "Alocacao de teste" }, operadorId);
  return { ...result, motorista: m, veiculo: v };
}
async function publicar(minutos = 180, capacidade = 1) {
  const v = await viagem(minutos, capacidade); await recursos.publicar(v.id, operadorId); return v;
}
function entrada(t: Awaited<ReturnType<typeof viagem>>["trechos"][number]) {
  return { origemId: t.paradas[0].id, destinoId: t.paradas[2].id };
}
async function request(method: string, path: string, usuarioId: string, body?: unknown) {
  return fetch(base + path, { method, headers: { "Content-Type": "application/json",
    Authorization: `Bearer ${jwt.sign({ id: usuarioId }, process.env.JWT_SECRET!, { expiresIn: "1h" })}` },
    body: body === undefined ? undefined : JSON.stringify(body) });
}

before(async () => {
  for (const pasta of readdirSync("prisma/migrations").filter((p) => /^\d/.test(p)).sort()) {
    await db.exec(readFileSync(`prisma/migrations/${pasta}/migration.sql`, "utf8"));
  }
  (globalThis as unknown as { prisma: PrismaClient }).prisma = prisma;
  recursos = await import("../src/modules/operacao/recursos.service");
  inscricoes = await import("../src/modules/operacao/participacoes.service");
  execucao = await import("../src/modules/operacao/execucao.service");
  disciplina = await import("../src/modules/operacao/disciplina.service");
  vans = await import("../src/modules/operacao/van.service");
  operadorId = (await usuario("OPERADOR")).id;
  pontos = [];
  for (const [nome, cidade] of [["Prefeitura", "Pedro Osório"], ["Praça", "Pedro Osório"], ["Campus", "Pelotas"]]) {
    pontos.push((await prisma.pontoParada.create({ data: { nome, cidade } })).id);
  }
  unidadeId = (await prisma.unidadeEnsino.create({ data: { nome: "Campus", pontoParada: { connect: { id: pontos[2] } },
    instituicaoEnsino: { create: { nome: "Instituicao", tipo: "FACULDADE" } } } })).id;
  semestreId = (await disciplina.criarSemestre({ nome: "Semestre de teste", inicio: "2027-01-01T00:00:00Z", fim: "2027-07-01T00:00:00Z" }, operadorId)).id;
  const app = (await import("../src/app")).default;
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/operacao`;
});
beforeEach((t) => { if ("mock" in t) t.mock.timers.enable({ apis: ["Date"], now: instante }); });
after(async () => { if (server) await new Promise<void>((r) => server.close(() => r())); await prisma.$disconnect(); await db.close(); });

test("publicacao exige recursos, semestre e publica ambos sem cobrar", async () => {
  const v = await viagem();
  await prisma.trechoViagem.update({ where: { id: v.trechos[0].id }, data: { motoristaId: null } });
  await assert.rejects(recursos.publicar(v.id, operadorId), /Aloque/);
  assert.equal((await prisma.viagem.findUniqueOrThrow({ where: { id: v.id } })).status, "RASCUNHO");
  await recursos.alocar(v.trechos[0].id, { motoristaId: v.motorista.id, veiculoId: v.veiculo.id, motoristaExtraId: null, veiculoExtraId: null, motivo: "Correcao" }, operadorId);
  await recursos.publicar(v.id, operadorId);
  assert.equal(await prisma.trechoViagem.count({ where: { viagemId: v.id, status: "ABERTO" } }), 2);
  await assert.rejects(disciplina.criarSemestre({ nome: "Sobreposto", inicio: "2027-02-01T00:00:00Z", fim: "2027-03-01T00:00:00Z" }, operadorId), /sobrepor/);
});

test("confirmacao debita uma vez; espera nao cobra; cancelamento estorna e promove fila", async () => {
  const v = await publicar(), t = v.trechos[0], a = await aluno(), b = await aluno();
  const p = await inscricoes.inscrever(t.id, a.usuarioId, entrada(t));
  assert.equal(p.status, "CONFIRMADA");
  await inscricoes.inscrever(t.id, a.usuarioId, entrada(t));
  assert.equal((await prisma.carteira.findUniqueOrThrow({ where: { estudanteId: a.id } })).saldo.toFixed(2), "98.00");
  const q = await inscricoes.inscrever(t.id, b.usuarioId, entrada(t));
  assert.equal(q.status, "EM_ESPERA");
  assert.equal((await prisma.carteira.findUniqueOrThrow({ where: { estudanteId: b.id } })).saldo.toFixed(2), "100.00");
  await inscricoes.cancelarPropria(p.id, a.usuarioId); await inscricoes.cancelarPropria(p.id, a.usuarioId);
  assert.equal((await prisma.carteira.findUniqueOrThrow({ where: { estudanteId: a.id } })).saldo.toFixed(2), "100.00");
  assert.equal((await prisma.participacaoTrecho.findUniqueOrThrow({ where: { id: q.id } })).status, "CONFIRMADA");
  const nova = await inscricoes.inscrever(t.id, a.usuarioId, entrada(t));
  assert.equal(nova.status, "EM_ESPERA"); assert.ok(nova.ordemFila > q.ordemFila);
});

test("limite exato -20 permitido e sem saldo conserva fila sem cobrar", async () => {
  const v = await publicar(180, 3), t = v.trechos[0], a = await aluno("-18.00"), b = await aluno("-19.00"), c = await aluno();
  assert.equal((await inscricoes.inscrever(t.id, a.usuarioId, entrada(t))).status, "CONFIRMADA");
  assert.equal((await prisma.carteira.findUniqueOrThrow({ where: { estudanteId: a.id } })).saldo.toFixed(2), "-20.00");
  assert.equal((await inscricoes.inscrever(t.id, b.usuarioId, entrada(t))).status, "EM_ESPERA");
  assert.equal((await inscricoes.inscrever(t.id, c.usuarioId, entrada(t))).status, "CONFIRMADA");
});

test("ultima vaga em chamadas simultaneas nao excede capacidade", async () => {
  const v = await publicar(), a = await aluno(), b = await aluno(), t = v.trechos[0];
  await Promise.all([inscricoes.inscrever(t.id, a.usuarioId, entrada(t)), inscricoes.inscrever(t.id, b.usuarioId, entrada(t))]);
  assert.equal(await prisma.participacaoTrecho.count({ where: { trechoId: t.id, status: "CONFIRMADA" } }), 1);
  assert.equal(await prisma.participacaoTrecho.count({ where: { trechoId: t.id, status: "EM_ESPERA" } }), 1);
});

test("ida e volta juntas fazem rollback se uma nao tiver vaga", async () => {
  const v = await publicar(), a = await aluno(), b = await aluno();
  await inscricoes.inscrever(v.trechos[1].id, a.usuarioId, entrada(v.trechos[1]));
  await assert.rejects(inscricoes.inscreverDupla(b.usuarioId, { trechos: v.trechos.map((t) => ({ trechoId: t.id, ...entrada(t) })) }), /juntas/);
  assert.equal(await prisma.participacaoTrecho.count({ where: { estudanteId: b.id } }), 0);
  assert.equal((await prisma.carteira.findUniqueOrThrow({ where: { estudanteId: b.id } })).saldo.toFixed(2), "100.00");
});

test("apos corte somente operador confirma; janela tardia tem 30min limitada ao inicio", async (ctx) => {
  const v = await publicar(), t = v.trechos[0], a = await aluno(), b = await aluno();
  const p = await inscricoes.inscrever(t.id, a.usuarioId, entrada(t));
  const q = await inscricoes.inscrever(t.id, b.usuarioId, entrada(t));
  ctx.mock.timers.setTime(t.saidaPrevistaEm.getTime() - 40 * 60000);
  await assert.rejects(inscricoes.cancelarPropria(p.id, a.usuarioId), /Prazo/);
  await assert.rejects(inscricoes.inscrever(t.id, b.usuarioId, entrada(t)), /Prazo/);
  await execucao.cancelarTrecho(v.trechos[1].id, operadorId, "Cancelamento de teste");
  const extraM = await motorista(), extraV = await veiculo(1, "VAN");
  await recursos.alocar(t.id, { motoristaId: v.motorista.id, veiculoId: v.veiculo.id, motoristaExtraId: extraM.id, veiculoExtraId: extraV.id, motivo: "Van extra" }, operadorId);
  const confirmado = await inscricoes.confirmarOperador(t.id, b.id, operadorId, "Inclusao tardia autorizada");
  assert.equal(confirmado.limiteEstornoEm?.getTime(), Date.now() + 30 * 60000);
  await inscricoes.cancelarPropria(q.id, b.usuarioId);
  assert.equal((await prisma.carteira.findUniqueOrThrow({ where: { estudanteId: b.id } })).saldo.toFixed(2), "100.00");
});

test("QR e embarque respeitam motorista e nao cobram outra vez; conclusao conta falta uma vez", async () => {
  const v = await publicar(180, 2), t = v.trechos[0], a = await aluno(), b = await aluno();
  const p = await inscricoes.inscrever(t.id, a.usuarioId, entrada(t));
  const q = await inscricoes.inscrever(t.id, b.usuarioId, entrada(t));
  const qr = await execucao.gerarQr(p.id, a.usuarioId);
  await execucao.iniciar(t.id, operadorId);
  await execucao.iniciar(t.id, operadorId);
  assert.equal(await prisma.notificacao.count({ where: { usuarioId: a.usuarioId, titulo: "Viagem iniciada" } }), 1);
  const estranho = await motorista();
  await assert.rejects(execucao.embarcar(t.id, { qr: qr.qr }, { id: estranho.usuarioId, perfil: "MOTORISTA" }), /atribu/);
  await execucao.embarcar(t.id, { qr: qr.qr }, { id: v.motorista.usuarioId, perfil: "MOTORISTA" });
  await execucao.embarcar(t.id, { participacaoId: p.id }, { id: v.motorista.usuarioId, perfil: "MOTORISTA" });
  assert.equal(await prisma.embarque.count({ where: { participacaoId: p.id } }), 1);
  assert.equal((await prisma.carteira.findUniqueOrThrow({ where: { estudanteId: a.id } })).saldo.toFixed(2), "98.00");
  await execucao.concluir(t.id, operadorId); await execucao.concluir(t.id, operadorId);
  assert.equal(await prisma.falta.count({ where: { participacaoId: q.id } }), 1);
  assert.equal(await prisma.falta.count({ where: { participacaoId: p.id } }), 0);
  assert.equal((await prisma.carteira.findUniqueOrThrow({ where: { estudanteId: b.id } })).saldo.toFixed(2), "98.00");
});

test("encerramento cancela presenca futura, devolve a passagem e avisa o estudante", async () => {
  const { alterarEncerramento } = await import("../src/modules/estudantes/estudantes-encerramento.service");
  const v = await publicar(), t = v.trechos[0], a = await aluno();
  const p = await inscricoes.inscrever(t.id, a.usuarioId, entrada(t));
  assert.equal(p.status, "CONFIRMADA");
  await alterarEncerramento(a.id, operadorId, "Formatura");
  assert.equal((await prisma.participacaoTrecho.findUniqueOrThrow({ where: { id: p.id } })).status, "CANCELADA");
  assert.equal((await prisma.carteira.findUniqueOrThrow({ where: { estudanteId: a.id } })).saldo.toFixed(2), "100.00");
  const avisos = await prisma.notificacao.findMany({ where: { usuarioId: a.usuarioId, titulo: { startsWith: "Cadastro" } } });
  assert.deepEqual(avisos.map((n) => n.titulo), ["Cadastro encerrado"]);
  assert.match(avisos[0].mensagem, /Motivo: Formatura$/);
  await alterarEncerramento(a.id, operadorId, "Retorno ao curso", true);
  assert.equal(await prisma.notificacao.count({ where: { usuarioId: a.usuarioId, titulo: "Cadastro reaberto" } }), 1);
});

test("cancelamento invalida QR antigo e reconfirmacao gera novo ciclo", async () => {
  const v = await publicar(), t = v.trechos[0], a = await aluno();
  const p = await inscricoes.inscrever(t.id, a.usuarioId, entrada(t));
  const qr = await execucao.gerarQr(p.id, a.usuarioId);
  await inscricoes.cancelarPropria(p.id, a.usuarioId);
  const novo = await inscricoes.inscrever(t.id, a.usuarioId, entrada(t));
  assert.equal(novo.cicloConfirmacao, 2);
  await execucao.iniciar(t.id, operadorId);
  await assert.rejects(execucao.embarcar(t.id, { qr: qr.qr }, { id: operadorId, perfil: "OPERADOR" }), /anterior/);
});

test("cancelamento da viagem estorna uma vez ambos os trechos", async () => {
  const v = await publicar(), a = await aluno();
  await inscricoes.inscreverDupla(a.usuarioId, { trechos: v.trechos.map((t) => ({ trechoId: t.id, ...entrada(t) })) });
  await execucao.cancelarViagem(v.id, operadorId, "Cancelamento da viagem");
  await execucao.cancelarViagem(v.id, operadorId, "Cancelamento da viagem");
  assert.equal((await prisma.carteira.findUniqueOrThrow({ where: { estudanteId: a.id } })).saldo.toFixed(2), "100.00");
  assert.equal(await prisma.movimentacaoCarteira.count({ where: { carteiraId: a.carteira!.id, tipo: "ESTORNO" } }), 2);
});

test("recursos respeitam intervalo entre viagens e capacidade nao pode expulsar confirmados", async () => {
  const v = await publicar(180, 2), a = await aluno(), b = await aluno(), t = v.trechos[0];
  await inscricoes.inscrever(t.id, a.usuarioId, entrada(t)); await inscricoes.inscrever(t.id, b.usuarioId, entrada(t));
  const pequeno = await veiculo(1);
  await assert.rejects(recursos.alocar(t.id, { motoristaId: v.motorista.id, veiculoId: pequeno.id,
    motoristaExtraId: null, veiculoExtraId: null, motivo: "Troca menor" }, operadorId), /insuficiente/);
  const outra = await viagem(190);
  await assert.rejects(recursos.alocar(outra.trechos[0].id, { motoristaId: v.motorista.id, veiculoId: v.veiculo.id,
    motoristaExtraId: null, veiculoExtraId: null, motivo: "Conflito" }, operadorId), /Conflito/);
});

test("van exige avaliacao na ultima hora, aceite do motorista e respeita prazo", async (ctx) => {
  const v = await publicar(), a = await aluno(), b = await aluno(), t = v.trechos[0];
  await inscricoes.inscrever(t.id, a.usuarioId, entrada(t)); await inscricoes.inscrever(t.id, b.usuarioId, entrada(t));
  const m = await motorista(), van = await veiculo(2, "VAN");
  await assert.rejects(vans.solicitarVan(t.id, m.id, van.id, 20, operadorId), /hora/);
  ctx.mock.timers.setTime(t.saidaPrevistaEm.getTime() - 50 * 60000);
  const c = await vans.solicitarVan(t.id, m.id, van.id, 20, operadorId);
  await assert.rejects(vans.responderVan(c.id, a.usuarioId, true), /encontrada/);
  await vans.responderVan(c.id, m.usuarioId, true); await vans.responderVan(c.id, m.usuarioId, true);
  assert.equal((await prisma.trechoViagem.findUniqueOrThrow({ where: { id: t.id } })).capacidadeExtra, 2);
  assert.equal((await prisma.participacaoTrecho.findUniqueOrThrow({ where: { trechoId_estudanteId: { trechoId: t.id, estudanteId: b.id } } })).status, "EM_ESPERA");
  await inscricoes.confirmarOperador(t.id, b.id, operadorId, "Vaga extra confirmada");
  assert.equal((await prisma.carteira.findUniqueOrThrow({ where: { estudanteId: b.id } })).saldo.toFixed(2), "98.00");
});

test("tarefas avaliam van e expiram espera sem cobrar", async (ctx) => {
  const v = await publicar(), a = await aluno(), b = await aluno(), t = v.trechos[0];
  await inscricoes.inscrever(t.id, a.usuarioId, entrada(t)); const q = await inscricoes.inscrever(t.id, b.usuarioId, entrada(t));
  ctx.mock.timers.setTime(t.saidaPrevistaEm.getTime() - 50 * 60000);
  await vans.processarPrazos(); await vans.processarPrazos();
  assert.equal(await prisma.notificacao.count({ where: { usuarioId: operadorId, chaveDeduplicacao: { startsWith: `avaliar-van:${t.id}:` } } }), 1);
  const m = await motorista(), van = await veiculo(1, "VAN");
  const c = await vans.solicitarVan(t.id, m.id, van.id, 20, operadorId);
  ctx.mock.timers.setTime(t.saidaPrevistaEm.getTime() - 29 * 60000);
  await vans.processarPrazos();
  assert.equal((await prisma.convocacaoVan.findUniqueOrThrow({ where: { id: c.id } })).status, "EXPIRADA");
  await assert.rejects(vans.responderVan(c.id, m.usuarioId, true), /expirada/);
  ctx.mock.timers.setTime(t.saidaPrevistaEm.getTime()); await vans.processarPrazos();
  assert.equal((await prisma.participacaoTrecho.findUniqueOrThrow({ where: { id: q.id } })).status, "EXPIRADA");
  assert.equal((await prisma.carteira.findUniqueOrThrow({ where: { estudanteId: b.id } })).saldo.toFixed(2), "100.00");
});

test("disciplina 3/4/8/12 preserva cobranca, bloqueia acesso e estorna futuras", async () => {
  const a = await aluno(), v = await publicar(), t = v.trechos[0];
  const futura = await inscricoes.inscrever(t.id, a.usuarioId, entrada(t));
  for (let i = 1; i <= 12; i++) {
    const historica = await viagem();
    const h = historica.trechos[0];
    await prisma.trechoViagem.update({ where: { id: h.id }, data: { status: "CONCLUIDO" } });
    const participante = await prisma.participacaoTrecho.create({ data: {
      estudanteId: a.id, trechoId: h.id, origemId: h.paradas[0].id,
      destinoId: h.paradas[2].id, status: "CONFIRMADA",
    } });
    await prisma.falta.create({ data: { participacaoId: participante.id, estudanteId: a.id, semestreId } });
    await prisma.$transaction((tx) => disciplina.avaliarDisciplinaTx(tx, a.id, semestreId, operadorId));
    if (i === 3) assert.equal(await prisma.advertencia.count({ where: { estudanteId: a.id } }), 0);
    if (i === 4) assert.equal((await request("GET", "/participacoes/minhas", a.usuarioId)).status, 200);
    if (i === 8) {
      assert.equal(await inscricoes.elegivel(prisma, a.id, new Date()), null);
      assert.equal((await prisma.participacaoTrecho.findUniqueOrThrow({ where: { id: futura.id } })).status, "CONFIRMADA");
      assert.equal((await request("GET", "/participacoes/minhas", a.usuarioId)).status, 200);
    }
  }
  assert.equal(await prisma.advertencia.count({ where: { estudanteId: a.id } }), 3);
  assert.equal((await request("GET", "/participacoes/minhas", a.usuarioId)).status, 403);
  assert.equal((await prisma.participacaoTrecho.findUniqueOrThrow({ where: { id: futura.id } })).status, "CANCELADA");
  assert.equal((await prisma.carteira.findUniqueOrThrow({ where: { estudanteId: a.id } })).saldo.toFixed(2), "100.00");
  const falta = await prisma.falta.findFirstOrThrow({ where: { estudanteId: a.id } });
  await disciplina.justificarFalta(falta.id, a.usuarioId, "Justificativa de teste");
  await disciplina.analisarFalta(falta.id, operadorId, true, "Justificativa aceita");
  const ficha = (await (await request("GET", `/estudantes/${a.id}/disciplina`, operadorId)).json()) as any;
  assert.ok(ficha.faltas.find((f: any) => f.id === falta.id).participacao.trecho.viagem.nomeRota);
  assert.equal(await prisma.falta.count({ where: { estudanteId: a.id, justificada: false } }), 11);
  assert.equal((await request("GET", "/participacoes/minhas", a.usuarioId)).status, 403);
  await disciplina.liberarDisciplina(a.id, semestreId, operadorId, "Revisao presencial");
  assert.equal((await request("GET", "/participacoes/minhas", a.usuarioId)).status, 200);
  await prisma.usuario.update({ where: { id: a.usuarioId }, data: { status: "BLOQUEADA" } });
  await disciplina.liberarDisciplina(a.id, semestreId, operadorId, "Revisao disciplinar adicional");
  assert.equal((await request("GET", "/participacoes/minhas", a.usuarioId)).status, 403);
});

test("adiamento nao reabre confirmacao/cancelamento sem autorizacao expressa", async (ctx) => {
  const v = await publicar(), a = await aluno(), b = await aluno(), t = v.trechos[0];
  const p = await inscricoes.inscrever(t.id, a.usuarioId, entrada(t));
  ctx.mock.timers.setTime(t.saidaPrevistaEm.getTime() - 30 * 60000);
  const dados = { saidaPrevistaEm: new Date(t.saidaPrevistaEm.getTime() + 120 * 60000).toISOString(),
    chegadaPrevistaEm: new Date(t.chegadaPrevistaEm.getTime() + 120 * 60000).toISOString(), motivo: "Adiamento de teste", reabrir: false };
  await execucao.alterarHorario(t.id, dados, operadorId);
  await assert.rejects(inscricoes.inscrever(t.id, b.usuarioId, entrada(t)), /Prazo/);
  await assert.rejects(inscricoes.cancelarPropria(p.id, a.usuarioId), /Prazo/);
  await execucao.alterarHorario(t.id, { ...dados, reabrir: true }, operadorId);
  await inscricoes.cancelarPropria(p.id, a.usuarioId);
  assert.equal((await inscricoes.inscrever(t.id, b.usuarioId, entrada(t))).status, "CONFIRMADA");
});

test("saldo regularizado antes do corte permite promocao automatica sem nova inscricao", async () => {
  const v = await publicar(), a = await aluno("-19.00"), t = v.trechos[0];
  const p = await inscricoes.inscrever(t.id, a.usuarioId, entrada(t));
  assert.equal(p.status, "EM_ESPERA");
  await prisma.carteira.update({ where: { estudanteId: a.id }, data: { saldo: "0.00" } });
  await vans.processarPrazos();
  assert.equal((await prisma.participacaoTrecho.findUniqueOrThrow({ where: { id: p.id } })).status, "CONFIRMADA");
  assert.equal((await prisma.carteira.findUniqueOrThrow({ where: { estudanteId: a.id } })).saldo.toFixed(2), "-2.00");
});

test("justificativa e participacao nao sao acessiveis por outro estudante", async () => {
  const v = await publicar(), a = await aluno(), b = await aluno(), t = v.trechos[0];
  const p = await inscricoes.inscrever(t.id, a.usuarioId, entrada(t));
  await assert.rejects(inscricoes.cancelarPropria(p.id, b.usuarioId), /encontrada/);
  await assert.rejects(execucao.gerarQr(p.id, b.usuarioId), /QR Code/);
  const falta = await prisma.falta.create({ data: { participacaoId: p.id, estudanteId: a.id, semestreId } });
  await assert.rejects(disciplina.justificarFalta(falta.id, b.usuarioId, "Justificativa indevida"), /encontrada/);
});

test("fim do semestre encerra impedimento disciplinar sem apagar historico", async (ctx) => {
  const a = await aluno();
  const semestre = await prisma.semestreLetivo.findUniqueOrThrow({ where: { id: semestreId } });
  await prisma.advertencia.create({ data: { estudanteId: a.id, semestreId, numero: 3 } });
  await prisma.usuario.update({ where: { id: a.usuarioId }, data: { bloqueioDisciplinarAte: semestre.fim } });
  assert.equal((await request("GET", "/participacoes/minhas", a.usuarioId)).status, 403);
  ctx.mock.timers.setTime(semestre.fim.getTime() + 1000);
  assert.equal((await request("GET", "/participacoes/minhas", a.usuarioId)).status, 200);
  assert.ok(await inscricoes.elegivel(prisma, a.id, new Date()));
  assert.equal(await prisma.advertencia.count({ where: { estudanteId: a.id } }), 1);
});

test("API impede aluno publicar e motorista consultar passageiros de outro atendimento", async () => {
  const v = await publicar(), a = await aluno(), m = await motorista();
  assert.equal((await request("POST", `/viagens/${v.id}/publicar`, a.usuarioId)).status, 403);
  assert.equal((await request("GET", `/trechos/${v.trechos[0].id}/passageiros`, m.usuarioId)).status, 403);
  assert.equal((await request("GET", "/trechos", a.usuarioId)).status, 200);
  assert.equal((await request("GET", `/participacoes/00000000-0000-4000-8000-000000000001/qr`, a.usuarioId)).status, 404);
});

test("REVISAO: publicacao rejeita capacidade extra desatualizada", async () => {
  const v=await viagem(180,1), t=v.trechos[0];
  const m=await motorista(), extra=await veiculo(10,"VAN");
  await recursos.alocar(t.id,{motoristaId:v.motorista.id,veiculoId:v.veiculo.id,motoristaExtraId:m.id,veiculoExtraId:extra.id,motivo:"Revisao de capacidade"},operadorId);
  await prisma.veiculo.update({where:{id:extra.id},data:{capacidade:2}});
  await assert.rejects(recursos.publicar(v.id,operadorId), /capacidade|Capacidade/);
});

test("REVISAO: antecipar saida reduz limite do estorno tardio", async (ctx) => {
  const v=await publicar(180,1), t=v.trechos[0], a=await aluno("-20.00");
  const p=await inscricoes.inscrever(t.id,a.usuarioId,entrada(t));
  assert.equal(p.status,"EM_ESPERA");
  ctx.mock.timers.setTime(t.saidaPrevistaEm.getTime()-40*60000);
  await prisma.carteira.update({where:{estudanteId:a.id},data:{saldo:"100.00"}});
  await inscricoes.confirmarOperador(t.id,a.id,operadorId,"Confirmacao tardia para revisao");
  const novaSaida=new Date(Date.now()+10*60000);
  await execucao.alterarHorario(t.id,{saidaPrevistaEm:novaSaida.toISOString(),chegadaPrevistaEm:new Date(novaSaida.getTime()+3600000).toISOString(),reabrir:false,motivo:"Antecipacao para revisao"},operadorId);
  const atual=await prisma.participacaoTrecho.findUniqueOrThrow({where:{id:p.id}});
  assert.ok(atual.limiteEstornoEm && atual.limiteEstornoEm <= novaSaida,"Janela tardia ficou depois da nova saida");
});

test("REVISAO: cancelar depois da saida antecipada nao estorna", async (ctx) => {
  const v=await publicar(180,1), t=v.trechos[0], a=await aluno("-20.00");
  const p=await inscricoes.inscrever(t.id,a.usuarioId,entrada(t));
  ctx.mock.timers.setTime(t.saidaPrevistaEm.getTime()-40*60000);
  await prisma.carteira.update({where:{estudanteId:a.id},data:{saldo:"100.00"}});
  await inscricoes.confirmarOperador(t.id,a.id,operadorId,"Confirmacao tardia para revisao");
  const novaSaida=new Date(Date.now()+10*60000);
  await execucao.alterarHorario(t.id,{saidaPrevistaEm:novaSaida.toISOString(),chegadaPrevistaEm:new Date(novaSaida.getTime()+3600000).toISOString(),reabrir:false,motivo:"Antecipacao para revisao"},operadorId);
  ctx.mock.timers.setTime(novaSaida.getTime()+60000);
  await assert.rejects(inscricoes.cancelarPropria(p.id,a.usuarioId));
});

test("inclusao excepcional respeita fila, permanece esperando e nao duplica cobranca", async(ctx)=>{
  const v=await publicar(),t=v.trechos[0],anterior=await aluno("-20.00"),novo=await aluno();
  const primeiro=await inscricoes.inscrever(t.id,anterior.usuarioId,entrada(t));
  ctx.mock.timers.setTime(t.saidaPrevistaEm.getTime()-40*60000);
  await prisma.carteira.update({where:{estudanteId:anterior.id},data:{saldo:"100.00"}});
  const dados={estudanteId:novo.id,...entrada(t),motivo:"Inclusao presencial excepcional"};
  const response=await request("POST",'/trechos/'+t.id+'/inclusoes-excepcionais',operadorId,dados);
  assert.equal(response.status,200);const inserido=await response.json() as any;
  assert.equal(inserido.status,"EM_ESPERA");
  assert.equal((await prisma.participacaoTrecho.findUniqueOrThrow({where:{id:primeiro.id}})).status,"CONFIRMADA");
  assert.equal((await prisma.carteira.findUniqueOrThrow({where:{estudanteId:novo.id}})).saldo.toFixed(2),"100.00");
  const maior=await veiculo(2);
  await recursos.alocar(t.id,{motoristaId:v.motorista.id,veiculoId:maior.id,motoristaExtraId:null,veiculoExtraId:null,motivo:"Aumento da capacidade"},operadorId);
  const confirmado=await inscricoes.incluirOperador(t.id,operadorId,dados);
  assert.equal(confirmado.status,"CONFIRMADA");assert.equal(confirmado.ordemFila.toString(),inserido.ordemFila);
  await inscricoes.incluirOperador(t.id,operadorId,dados);
  assert.equal((await prisma.carteira.findUniqueOrThrow({where:{estudanteId:novo.id}})).saldo.toFixed(2),"98.00");
  const registro=await prisma.alteracaoParticipacao.findFirst({where:{participacaoId:confirmado.id,acao:"ENTRADA_FILA"}});
  assert.equal(registro?.realizadaPorId,operadorId);assert.equal(registro?.motivo,dados.motivo);
});

test("inclusao excepcional valida autor, motivo, pontos, saldo e inicio", async(ctx)=>{
  const v=await publicar(),t=v.trechos[0],a=await aluno("-20.00");
  ctx.mock.timers.setTime(t.saidaPrevistaEm.getTime()-40*60000);
  const dados={estudanteId:a.id,...entrada(t),motivo:"Inclusao autorizada"};
  const path='/trechos/'+t.id+'/inclusoes-excepcionais';
  assert.equal((await request("POST",path,a.usuarioId,dados)).status,403);
  assert.equal((await request("POST",path,operadorId,{...dados,motivo:""})).status,400);
  await assert.rejects(inscricoes.incluirOperador(t.id,operadorId,{...dados,destinoId:dados.origemId}),/Origem/);
  assert.equal(await prisma.participacaoTrecho.count({where:{estudanteId:a.id}}),0);
  const p=await inscricoes.incluirOperador(t.id,operadorId,dados);assert.equal(p.status,"EM_ESPERA");
  assert.equal((await prisma.carteira.findUniqueOrThrow({where:{estudanteId:a.id}})).saldo.toFixed(2),"-20.00");
  await execucao.iniciar(t.id,operadorId);
  await assert.rejects(inscricoes.incluirOperador(t.id,operadorId,dados),/indisponível/);
});

test("inicio exige rever capacidade reduzida e realocar todos antes de prosseguir", async()=>{
  const v=await publicar(180,2),t=v.trechos[0],a=await aluno(),b=await aluno();
  await inscricoes.inscrever(t.id,a.usuarioId,entrada(t));await inscricoes.inscrever(t.id,b.usuarioId,entrada(t));
  await prisma.veiculo.update({where:{id:v.veiculo.id},data:{capacidade:1}});
  await assert.rejects(execucao.iniciar(t.id,operadorId),/Capacidade/);
  await assert.rejects(recursos.alocar(t.id,{motoristaId:v.motorista.id,veiculoId:v.veiculo.id,motoristaExtraId:null,veiculoExtraId:null,motivo:"Revisao sem vagas"},operadorId),/insuficiente/);
  const m=await motorista(),extra=await veiculo(1,"VAN");
  await recursos.alocar(t.id,{motoristaId:v.motorista.id,veiculoId:v.veiculo.id,motoristaExtraId:m.id,veiculoExtraId:extra.id,motivo:"Realocacao com apoio"},operadorId);
  await execucao.iniciar(t.id,operadorId);
  assert.equal(await prisma.participacaoTrecho.count({where:{trechoId:t.id,status:"CONFIRMADA"}}),2);
});

test("adiar nao amplia estorno tardio e inicio real encerra a janela",async(ctx)=>{
  const v=await publicar(),t=v.trechos[0],a=await aluno("-20.00");
  const p=await inscricoes.inscrever(t.id,a.usuarioId,entrada(t));ctx.mock.timers.setTime(t.saidaPrevistaEm.getTime()-40*60000);
  await prisma.carteira.update({where:{estudanteId:a.id},data:{saldo:"100.00"}});
  const c=await inscricoes.confirmarOperador(t.id,a.id,operadorId,"Confirmacao excepcional");
  await execucao.alterarHorario(t.id,{saidaPrevistaEm:new Date(t.saidaPrevistaEm.getTime()+10*60000).toISOString(),chegadaPrevistaEm:new Date(t.chegadaPrevistaEm.getTime()+10*60000).toISOString(),reabrir:false,motivo:"Adiamento"},operadorId);
  assert.equal((await prisma.participacaoTrecho.findUniqueOrThrow({where:{id:p.id}})).limiteEstornoEm?.getTime(),c.limiteEstornoEm?.getTime());
  await execucao.iniciar(t.id,operadorId);
  assert.equal((await prisma.participacaoTrecho.findUniqueOrThrow({where:{id:p.id}})).limiteEstornoEm?.getTime(),Date.now());
  await assert.rejects(inscricoes.cancelarPropria(p.id,a.usuarioId),/permite/);
});

async function rotaAlternativa(manterCampus = false) {
  const ponto = await prisma.pontoParada.create({ data: { nome: "Novo campus", cidade: "Pelotas" } });
  const ids = [...pontos.slice(0, 2), ...(manterCampus ? [pontos[2]] : []), ponto.id];
  const rota = await prisma.rota.create({ data: { nome: 'Alternativa '+(++contador), paradas: { create: ids.map((pontoParadaId, i) => ({ pontoParadaId, ordem: i+1 })) } } });
  return { rota, ponto };
}

test("troca de rota exige solucao de ambas as pernas e reverte estorno se alguma falhar", async()=>{
  const v=await publicar(),a=await aluno();
  const ps=await inscricoes.inscreverDupla(a.usuarioId,{trechos:v.trechos.map(t=>({trechoId:t.id,...entrada(t)}))});
  const {rota}=await rotaAlternativa();
  const apiRota=await import("../src/modules/operacao/rota.service");
  await assert.rejects(apiRota.alterarRotaPublicada(v.id,operadorId,{rotaId:rota.id,motivo:"Mudanca de itinerario",resolucoes:[{participacaoId:ps[0].id,acao:"CANCELAR",motivo:"Sem parada adequada"}]}),/Resolva/);
  assert.equal((await prisma.viagem.findUniqueOrThrow({where:{id:v.id}})).rotaId,v.rotaId);
  assert.equal(await prisma.participacaoTrecho.count({where:{estudanteId:a.id,status:"CONFIRMADA"}}),2);
  assert.equal((await prisma.carteira.findUniqueOrThrow({where:{estudanteId:a.id}})).saldo.toFixed(2),"96.00");
  assert.equal(await prisma.movimentacaoCarteira.count({where:{carteiraId:a.carteira!.id,tipo:"ESTORNO"}}),0);
  assert.equal(await prisma.paradaTrecho.count({where:{trechoId:{in:v.trechos.map(t=>t.id)},ativa:false}}),0);
});

test("troca conjunta cancela com estorno, realoca volta, preserva historico e rejeita paradas antigas", async()=>{
  const v=await publicar(),a=await aluno();
  const ps=await inscricoes.inscreverDupla(a.usuarioId,{trechos:v.trechos.map(t=>({trechoId:t.id,...entrada(t)}))});
  const {rota,ponto}=await rotaAlternativa();
  const dados={rotaId:rota.id,motivo:"Novo itinerario acordado",resolucoes:[
    {participacaoId:ps[0].id,acao:"CANCELAR",motivo:"Sem embarque adequado na ida"},
    {participacaoId:ps[1].id,acao:"REALOCAR",origemPontoId:ponto.id,destinoPontoId:pontos[0]},
  ]};
  const url='/viagens/'+v.id+'/rota';
  assert.equal((await request("PATCH",url,a.usuarioId,dados)).status,403);
  const res=await request("PATCH",url,operadorId,dados);assert.equal(res.status,200,await res.text());
  const ida=await prisma.participacaoTrecho.findUniqueOrThrow({where:{id:ps[0].id},include:{origem:true}});
  const volta=await prisma.participacaoTrecho.findUniqueOrThrow({where:{id:ps[1].id},include:{origem:true,destino:true}});
  assert.equal(ida.status,"CANCELADA");assert.equal(ida.origemId,ps[0].origemId);assert.equal(ida.origem.ativa,false);
  assert.equal(volta.status,"CONFIRMADA");assert.equal(volta.origem.pontoParadaId,ponto.id);assert.equal(volta.origem.ativa,true);
  assert.equal((await prisma.carteira.findUniqueOrThrow({where:{estudanteId:a.id}})).saldo.toFixed(2),"98.00");
  const idaPontos=await prisma.paradaTrecho.findMany({where:{trechoId:v.trechos[0].id,ativa:true},orderBy:{ordem:"asc"}});
  const voltaPontos=await prisma.paradaTrecho.findMany({where:{trechoId:v.trechos[1].id,ativa:true},orderBy:{ordem:"asc"}});
  assert.deepEqual(voltaPontos.map(p=>p.pontoParadaId),idaPontos.map(p=>p.pontoParadaId).reverse());
  const detalhe=await (await request("GET",'/trechos/'+v.trechos[0].id,a.usuarioId)).json() as any;
  assert.equal(detalhe.paradas.length,3);assert.deepEqual(detalhe.paradas.map((p:any)=>p.pontoParadaId),idaPontos.map(p=>p.pontoParadaId));
  const b=await aluno();await assert.rejects(inscricoes.inscrever(v.trechos[0].id,b.usuarioId,entrada(v.trechos[0])),/Origem/);
  assert.equal((await request("PATCH",url,operadorId,dados)).status,409);
  assert.equal(await prisma.movimentacaoCarteira.count({where:{carteiraId:a.carteira!.id,tipo:"ESTORNO"}}),1);
});

test("troca preserva pontos ainda validos e bloqueia trecho iniciado ou resolucao alheia", async()=>{
  const v=await publicar(),a=await aluno();const t=v.trechos[0];
  const p=await inscricoes.inscrever(t.id,a.usuarioId,entrada(t));const {rota}=await rotaAlternativa(true);
  const apiRota=await import("../src/modules/operacao/rota.service");
  await assert.rejects(apiRota.alterarRotaPublicada(v.id,operadorId,{rotaId:rota.id,motivo:"Nova rota",resolucoes:[{participacaoId:"00000000-0000-4000-8000-000000000099",acao:"CANCELAR",motivo:"Alheia"}]}),/participação ativa/);
  await apiRota.alterarRotaPublicada(v.id,operadorId,{rotaId:rota.id,motivo:"Novo percurso",resolucoes:[]});
  const atual=await prisma.participacaoTrecho.findUniqueOrThrow({where:{id:p.id},include:{origem:true,destino:true}});
  assert.equal(atual.origem.pontoParadaId,pontos[0]);assert.equal(atual.destino.pontoParadaId,pontos[2]);assert.notEqual(atual.origemId,p.origemId);
  assert.equal((await prisma.carteira.findUniqueOrThrow({where:{estudanteId:a.id}})).saldo.toFixed(2),"98.00");
  await execucao.iniciar(t.id,operadorId);
  await assert.rejects(apiRota.alterarRotaPublicada(v.id,operadorId,{rotaId:v.rotaId,motivo:"Voltar rota",resolucoes:[]}),/não iniciadas/);
});

test("mesma rota é reaplicada quando as paradas mudaram depois da publicação", async()=>{
  const v=await publicar(),a=await aluno();const t=v.trechos[0];
  const p=await inscricoes.inscrever(t.id,a.usuarioId,entrada(t));
  const apiRota=await import("../src/modules/operacao/rota.service");
  const dados={rotaId:v.rotaId!,motivo:"Paradas atualizadas",resolucoes:[]};
  // A viagem de teste nasce com nomes de parada diferentes dos pontos, então a primeira reaplicação sincroniza.
  await apiRota.alterarRotaPublicada(v.id,operadorId,dados);
  await assert.rejects(apiRota.alterarRotaPublicada(v.id,operadorId,dados),/já usa as paradas atuais/);
  const novo=await prisma.pontoParada.create({data:{nome:"Parada nova",cidade:"Pelotas"}});
  const ultima=await prisma.rotaParada.aggregate({where:{rotaId:v.rotaId!,sentido:"IDA"},_max:{ordem:true}});
  await prisma.rotaParada.create({data:{rotaId:v.rotaId!,pontoParadaId:novo.id,sentido:"IDA",ordem:ultima._max.ordem!+1}});
  await apiRota.alterarRotaPublicada(v.id,operadorId,dados);
  const ida=await prisma.paradaTrecho.findMany({where:{trechoId:t.id,ativa:true},orderBy:{ordem:"asc"}});
  assert.equal(ida.at(-1)!.pontoParadaId,novo.id);
  const atual=await prisma.participacaoTrecho.findUniqueOrThrow({where:{id:p.id},include:{origem:true}});
  assert.equal(atual.status,"CONFIRMADA");assert.equal(atual.origem.ativa,true);
  await assert.rejects(apiRota.alterarRotaPublicada(v.id,operadorId,dados),/já usa as paradas atuais/);
  // Só o endereço mudou: também conta como paradas desatualizadas.
  await prisma.pontoParada.update({where:{id:pontos[0]},data:{endereco:"Rua Nova, 10"}});
  try {
    await apiRota.alterarRotaPublicada(v.id,operadorId,dados);
    const primeira=await prisma.paradaTrecho.findFirstOrThrow({where:{trechoId:t.id,ativa:true,pontoParadaId:pontos[0]}});
    assert.equal(primeira.endereco,"Rua Nova, 10");
  } finally { await prisma.pontoParada.update({where:{id:pontos[0]},data:{endereco:null}}); }
});

test("catálogos validam sequência, unicidade e permissões com histórico", async () => {
  const dados = { nome: `Catálogo ${++contador}`, pontoIds: pontos };
  const r = await catalogoApi("POST", "/rotas", dados);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(r.body.paradas.map((p: any) => p.pontoParadaId), pontos);
  assert.equal((await catalogoApi("POST", "/rotas", dados)).status, 409);
  // A ida precisa sair de Pedro Osório e terminar fora dele; a ordem das paradas de Pedro Osório é livre.
  assert.equal((await catalogoApi("POST", "/rotas", { ...dados, nome: "Inválida", pontoIds: [pontos[2], pontos[0], pontos[1]] })).status, 409);
  assert.equal((await catalogoApi("POST", "/rotas", { ...dados, nome: "Inválida", pontoIds: [pontos[0], pontos[2], pontos[1]] })).status, 409);
  // Volta própria: começa fora de Pedro Osório e termina nele; ao contrário é recusada.
  const comVolta = await catalogoApi("POST", "/rotas", { ...dados, nome: `Com volta ${++contador}`, pontoIdsVolta: [pontos[2], pontos[0]] });
  assert.equal(comVolta.status, 201, JSON.stringify(comVolta.body));
  assert.deepEqual(comVolta.body.paradas.filter((p: any) => p.sentido === "VOLTA").map((p: any) => p.pontoParadaId), [pontos[2], pontos[0]]);
  assert.equal((await catalogoApi("POST", "/rotas", { ...dados, nome: "Volta inválida", pontoIdsVolta: [pontos[0], pontos[2]] })).status, 409);
  const semVolta = await catalogoApi("PATCH", `/rotas/${comVolta.body.id}`, { pontoIdsVolta: null, motivo: "Volta igual à ida" });
  assert.equal(semVolta.status, 200, JSON.stringify(semVolta.body));
  assert.equal(semVolta.body.paradas.filter((p: any) => p.sentido === "VOLTA").length, 0);
  assert.equal((await catalogoApi("POST", "/rotas", { ...dados, pontoIds: [pontos[0], pontos[0], pontos[2]] })).status, 400);
  assert.equal((await catalogoApi("PATCH", `/rotas/${r.body.id}`, { descricao: "Sem motivo" })).status, 400);
  const c = await catalogoApi("POST", "/cidades", { nome: `Cidade ${++contador}` });
  assert.equal(c.status, 201);
  const estudante = await aluno(); const m = await motorista();
  for (const [path, id] of [["rotas", r.body.id], ["cidades", c.body.id]]) {
    for (const [method, suffix, body] of [["GET", "", undefined], ["POST", "", {}], ["GET", `/${id}`, undefined],
      ["PATCH", `/${id}`, { nome: "Outro", motivo: "Correção" }], ["GET", `/${id}/historico`, undefined],
      ["PATCH", `/${id}/status`, { ativo: false, motivo: "Desativação" }]] as const) {
      assert.equal((await catalogoApi(method, `/${path}${suffix}`, body, null)).status, 401);
      for (const ator of [estudante.usuarioId, m.usuarioId]) assert.equal((await catalogoApi(method, `/${path}${suffix}`, body, ator)).status, 403);
    }
    assert.equal((await catalogoApi("DELETE", `/${path}/${id}`)).status, 404);
    assert.equal((await catalogoApi("GET", `/${path}?limite=101`)).status, 400);
    const h = await catalogoApi("GET", `/${path}/${id}/historico`);
    assert.equal(h.body.dados[0].realizadaPor.id, operadorId);
  }
});

test("editar rota preserva publicadas e exige revisão explícita dos rascunhos", async () => {
  const v = await viagem(); const publicada = await publicar();
  await prisma.viagem.update({ where: { id: publicada.id }, data: { rotaId: v.rotaId, turno: "NOITE", nomeRota: v.nomeRota } });
  const novo = await prisma.pontoParada.create({ data: { nome: "Novo campus", cidade: "Pelotas" } });
  const a = await aluno(); const p = await inscricoes.inscrever(publicada.trechos[0].id, a.usuarioId, entrada(publicada.trechos[0]));
  const snapshots = await prisma.paradaTrecho.findMany({ where: { trecho: { viagemId: publicada.id } }, orderBy: { id: "asc" } });
  const r = await catalogoApi("PATCH", `/rotas/${v.rotaId}`, { pontoIds: [pontos[0], pontos[1], novo.id], motivo: "Alteração do itinerário" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await prisma.viagem.findUniqueOrThrow({ where: { id: v.id } })).revisaoRotaPendente, true);
  assert.equal((await prisma.viagem.findUniqueOrThrow({ where: { id: publicada.id } })).revisaoRotaPendente, false);
  assert.deepEqual(await prisma.paradaTrecho.findMany({ where: { trecho: { viagemId: publicada.id } }, orderBy: { id: "asc" } }), snapshots);
  assert.equal((await prisma.participacaoTrecho.findUniqueOrThrow({ where: { id: p.id } })).status, "CONFIRMADA");
  assert.equal((await prisma.carteira.findUniqueOrThrow({ where: { estudanteId: a.id } })).saldo.toFixed(2), "98.00");
  await assert.rejects(recursos.publicar(v.id, operadorId), /Revise e salve/);
  const revisao = await catalogoApi("PUT", `/viagens/${v.id}`, { data: "2027-01-10", turno: "TARDE", rotaId: v.rotaId,
    motivo: "Revisão após alteração de rota", trechos: v.trechos.map(t => ({ sentido: t.sentido, saidaPrevistaEm: t.saidaPrevistaEm.toISOString(), chegadaPrevistaEm: t.chegadaPrevistaEm.toISOString() })) });
  assert.equal(revisao.status, 200, JSON.stringify(revisao.body));
  assert.equal(revisao.body.revisaoRotaPendente, false);
  assert.deepEqual(revisao.body.trechos.find((t: any) => t.sentido === "VOLTA").paradas.map((p: any) => p.pontoParadaId), [novo.id, pontos[1], pontos[0]]);
  await recursos.publicar(v.id, operadorId);
});

test("desativar rota preserva viagem publicada e bloqueia novas seleções", async () => {
  const v = await publicar(); const a = await aluno();
  const p = await inscricoes.inscrever(v.trechos[0].id, a.usuarioId, entrada(v.trechos[0]));
  assert.equal((await catalogoApi("PATCH", "/preferencias/me", { rotaIds: [v.rotaId] }, a.usuarioId)).status, 200);
  assert.equal((await catalogoApi("PATCH", `/rotas/${v.rotaId}/status`, { ativo: false, motivo: "Rota retirada do catálogo" })).status, 200);
  assert.equal((await catalogoApi("PATCH", "/preferencias/me", { rotaIds: [v.rotaId] }, a.usuarioId)).status, 400);
  assert.equal(await prisma.preferenciaRota.count({ where: { rotaId: v.rotaId } }), 1);
  const { consultarRota } = await import("../src/modules/viagens/viagens.service");
  await assert.rejects(prisma.$transaction(tx => consultarRota(tx, v.rotaId)), /inativa/);
  await execucao.iniciar(v.trechos[0].id, operadorId);
  await execucao.concluir(v.trechos[0].id, operadorId);
  assert.equal((await prisma.trechoViagem.findUniqueOrThrow({ where: { id: v.trechos[0].id } })).status, "CONCLUIDO");
  assert.equal((await prisma.participacaoTrecho.findUniqueOrThrow({ where: { id: p.id } })).status, "CONFIRMADA");
  assert.equal((await prisma.carteira.findUniqueOrThrow({ where: { estudanteId: a.id } })).saldo.toFixed(2), "98.00");
});

test("cidade inativa preserva estudante, preferências e saldo sem permitir nova seleção", async () => {
  const c = await catalogoApi("POST", "/cidades", { nome: `Cidade preservada ${++contador}` });
  const a = await aluno();
  await prisma.estudante.update({ where: { id: a.id }, data: { cidadeOrigemId: c.body.id } });
  assert.equal((await catalogoApi("PATCH", "/preferencias/me", { cidadeIds: [c.body.id] }, a.usuarioId)).status, 200);
  assert.equal((await catalogoApi("PATCH", `/cidades/${c.body.id}/status`, { ativo: false, motivo: "Retirada do catálogo" })).status, 200);
  assert.equal((await catalogoApi("PATCH", "/preferencias/me", { cidadeIds: [c.body.id] }, a.usuarioId)).status, 400);
  assert.equal((await catalogoApi("PATCH", `/usuarios/${a.usuarioId}/dados`, { estudante: { cidadeOrigemId: c.body.id }, motivo: "Nova seleção" })).status, 400);
  const atual = await prisma.estudante.findUniqueOrThrow({ where: { id: a.id }, include: { carteira: true, usuario: true } });
  assert.equal(atual.cidadeOrigemId, c.body.id); assert.equal(atual.statusCadastro, "APROVADO"); assert.equal(atual.usuario.status, "ATIVA");
  assert.equal(atual.carteira!.saldo.toFixed(2), "100.00");
  assert.equal(await prisma.preferenciaCidade.count({ where: { cidadeId: c.body.id } }), 1);
  const lista = await catalogoApi("GET", `/cidades?ativo=false&nome=${encodeURIComponent(c.body.nome)}`);
  assert.equal(lista.body.dados[0].id, c.body.id);
  const opcoes = await catalogoApi("GET", "/preferencias/opcoes", undefined, a.usuarioId);
  assert.equal(JSON.stringify(opcoes.body).includes(c.body.id), false);
});

test("conflito de nome desfaz troca de pontos, sinalização dos rascunhos e auditoria", async () => {
  const v = await viagem(); const outra = await viagem();
  const novo = await prisma.pontoParada.create({ data: { nome: "Destino de teste", cidade: "Pelotas" } });
  const antes = await prisma.alteracaoCatalogo.count();
  const r = await catalogoApi("PATCH", `/rotas/${v.rotaId}`, { nome: outra.nomeRota, pontoIds: [pontos[0], pontos[1], novo.id], motivo: "Tentativa conflitante" });
  assert.equal(r.status, 409);
  assert.equal(await prisma.alteracaoCatalogo.count(), antes);
  const atual = await prisma.rota.findUniqueOrThrow({ where: { id: v.rotaId }, include: { paradas: { orderBy: { ordem: "asc" } } } });
  assert.deepEqual(atual.paradas.map(p => p.pontoParadaId), pontos);
  assert.equal((await prisma.viagem.findUniqueOrThrow({ where: { id: v.id } })).revisaoRotaPendente, false);
});

test("edição cadastral de ponto exige revisão de rascunho sem reescrever suas paradas", async () => {
  const v = await viagem();
  const ponto = await prisma.pontoParada.create({ data: { nome: "Campus próprio", cidade: "Pelotas", endereco: "Rua antiga" } });
  await prisma.paradaTrecho.update({ where: { id: v.trechos[0].paradas[2].id }, data: { pontoParadaId: ponto.id, endereco: "Rua antiga" } });
  const r = await catalogoApi("PATCH", `/pontos-parada/${ponto.id}`, { endereco: "Rua nova", motivo: "Correção do endereço" });
  assert.equal(r.status, 200);
  assert.equal((await prisma.viagem.findUniqueOrThrow({ where: { id: v.id } })).revisaoRotaPendente, true);
  assert.equal((await prisma.paradaTrecho.findUniqueOrThrow({ where: { id: v.trechos[0].paradas[2].id } })).endereco, "Rua antiga");
  await assert.rejects(recursos.publicar(v.id, operadorId), /Revise e salve/);
});

test("encerramento estorna futuras, respeita fila e repetição não duplica o estorno", async () => {
  const v = await publicar(); const a = await aluno(); const b = await aluno();
  const ida = await inscricoes.inscrever(v.trechos[0].id, a.usuarioId, entrada(v.trechos[0]));
  const volta = await inscricoes.inscrever(v.trechos[1].id, a.usuarioId, entrada(v.trechos[1]));
  const espera = await inscricoes.inscrever(v.trechos[0].id, b.usuarioId, entrada(v.trechos[0]));
  const fim = await catalogoApi("POST", `/estudantes/${a.id}/encerrar`, { motivo: "Conclusão do curso" });
  assert.equal(fim.status, 200, JSON.stringify(fim.body)); assert.equal(fim.body.statusCadastro, "ENCERRADO");
  assert.equal(fim.body.carteira.saldo, "100.00");
  for (const p of [ida, volta]) assert.equal((await prisma.participacaoTrecho.findUniqueOrThrow({ where: { id: p.id } })).status, "CANCELADA");
  assert.equal((await prisma.participacaoTrecho.findUniqueOrThrow({ where: { id: espera.id } })).status, "CONFIRMADA");
  const estornos = await prisma.movimentacaoCarteira.count({ where: { carteiraId: a.carteira!.id, tipo: "ESTORNO" } });
  assert.equal(estornos, 2);
  assert.equal((await catalogoApi("POST", `/estudantes/${a.id}/encerrar`, { motivo: "Conclusão do curso" })).status, 200);
  assert.equal(await prisma.movimentacaoCarteira.count({ where: { carteiraId: a.carteira!.id, tipo: "ESTORNO" } }), estornos);
  assert.equal((await prisma.usuario.findUniqueOrThrow({ where: { id: a.usuarioId } })).status, "ATIVA");
});

test("encerramento exige resolver recarga pendente e participação em andamento sem efeitos parciais", async () => {
  const v = await publicar(); const a = await aluno();
  const p = await inscricoes.inscrever(v.trechos[0].id, a.usuarioId, entrada(v.trechos[0]));
  const recarga = await prisma.recarga.create({ data: { carteiraId: a.carteira!.id, valor: "10.00", formaPagamento: "PIX", chaveIdempotencia: `pendente:${a.id}` } });
  const encerrar = () => catalogoApi("POST", `/estudantes/${a.id}/encerrar`, { motivo: "Saída do programa" });
  assert.equal((await encerrar()).status, 409);
  assert.equal((await prisma.estudante.findUniqueOrThrow({ where: { id: a.id } })).statusCadastro, "APROVADO");
  assert.equal((await prisma.carteira.findUniqueOrThrow({ where: { id: a.carteira!.id } })).saldo.toFixed(2), "98.00");
  await prisma.recarga.update({ where: { id: recarga.id }, data: { status: "REJEITADA" } });
  await execucao.iniciar(v.trechos[0].id, operadorId);
  assert.equal((await encerrar()).status, 409);
  assert.equal((await prisma.participacaoTrecho.findUniqueOrThrow({ where: { id: p.id } })).status, "CONFIRMADA");
  await execucao.concluir(v.trechos[0].id, operadorId);
  assert.equal((await encerrar()).status, 200);
  assert.equal((await prisma.carteira.findUniqueOrThrow({ where: { id: a.carteira!.id } })).saldo.toFixed(2), "98.00");
});

test("encerrado mantém login e consultas, mas não modifica dados nem solicita recarga", async () => {
  const a = await aluno("-10.00");
  const bcrypt = (await import("bcrypt")).default;
  await prisma.usuario.update({ where: { id: a.usuarioId }, data: { senhaHash: await bcrypt.hash("SenhaForte123!", 4) } });
  assert.equal((await catalogoApi("POST", `/estudantes/${a.id}/encerrar`, { motivo: "Saída do programa" })).status, 200);
  const u = await prisma.usuario.findUniqueOrThrow({ where: { id: a.usuarioId } });
  assert.equal((await catalogoApi("POST", "/auth/login", { email: u.email, senha: "SenhaForte123!" }, null)).status, 200);
  for (const path of ["/usuarios/me", "/estudantes/me", "/carteira", "/carteira/extrato", "/operacao/participacoes/minhas"]) {
    assert.equal((await catalogoApi("GET", path, undefined, a.usuarioId)).status, 200, path);
  }
  for (const [method, path, body] of [["PATCH", "/usuarios/me", { nome: "Não alterar" }], ["PATCH", "/preferencias/me", { turnos: ["NOITE"] }],
    ["POST", "/carteira/recargas", { valor: "10.00", chaveIdempotencia: "00000000-0000-4000-8000-000000000111" }],
    ["POST", "/estudantes/me/comprovantes", {}]] as const) assert.equal((await catalogoApi(method, path, body, a.usuarioId)).status, 403);
  assert.equal((await prisma.carteira.findUniqueOrThrow({ where: { estudanteId: a.id } })).saldo.toFixed(2), "-10.00");
  const carteiraService = await import("../src/modules/carteira/carteira.service");
  await assert.rejects(carteiraService.solicitarRecarga(a.carteira!.id, a.usuarioId, { valor: "10.00", chaveIdempotencia: "00000000-0000-4000-8000-000000000112" }), /sem permissão/);
});

test("reabertura exige unidade ativa e preserva bloqueios disciplinares e cancelamentos", async () => {
  const v = await publicar(); const a = await aluno();
  const p = await inscricoes.inscrever(v.trechos[0].id, a.usuarioId, entrada(v.trechos[0]));
  await catalogoApi("POST", `/estudantes/${a.id}/encerrar`, { motivo: "Saída" });
  await prisma.unidadeEnsino.update({ where: { id: unidadeId }, data: { ativa: false } });
  try { assert.equal((await catalogoApi("POST", `/estudantes/${a.id}/reabrir`, { motivo: "Retorno" })).status, 409); }
  finally { await prisma.unidadeEnsino.update({ where: { id: unidadeId }, data: { ativa: true } }); }
  const ate = new Date(Date.now() + 86400000);
  await prisma.usuario.update({ where: { id: a.usuarioId }, data: { bloqueioDisciplinarAte: ate } });
  await prisma.advertencia.create({ data: { estudanteId: a.id, semestreId, numero: 2 } });
  assert.equal((await catalogoApi("POST", `/estudantes/${a.id}/reabrir`, { motivo: "Retorno" })).status, 200);
  assert.equal((await prisma.usuario.findUniqueOrThrow({ where: { id: a.usuarioId } })).bloqueioDisciplinarAte!.toISOString(), ate.toISOString());
  assert.equal(await prisma.advertencia.count({ where: { estudanteId: a.id, liberadaEm: null } }), 1);
  assert.equal((await prisma.participacaoTrecho.findUniqueOrThrow({ where: { id: p.id } })).status, "CANCELADA");
  assert.equal((await prisma.carteira.findUniqueOrThrow({ where: { estudanteId: a.id } })).saldo.toFixed(2), "100.00");
  assert.equal((await catalogoApi("POST", `/estudantes/${a.id}/reabrir`, { motivo: "Retorno" })).status, 409);
});

test("encerramento e reabertura são exclusivos do operador e exigem motivo", async () => {
  const a = await aluno(); const m = await motorista();
  for (const acao of ["encerrar", "reabrir"]) {
    for (const ator of [a.usuarioId, m.usuarioId]) assert.equal((await catalogoApi("POST", `/estudantes/${a.id}/${acao}`, { motivo: "Solicitação" }, ator)).status, 403);
    assert.equal((await catalogoApi("POST", `/estudantes/${a.id}/${acao}`, {})).status, 400);
  }
});

test("status de conta e alterações acadêmicas registram motivo e histórico", async () => {
  const a = await aluno();
  assert.equal((await catalogoApi("PATCH", `/usuarios/${a.usuarioId}/status`, { status: "INATIVA" })).status, 400);
  assert.equal((await catalogoApi("PATCH", `/usuarios/${a.usuarioId}/status`, { status: "INATIVA", motivo: "Desativação administrativa" })).status, 200);
  assert.equal(await prisma.alteracaoPerfil.count({ where: { usuarioId: a.usuarioId, motivo: "Desativação administrativa" } }), 1);
  await prisma.estudante.update({ where: { id: a.id }, data: { statusCadastro: "SUSPENSO" } });
  assert.equal((await catalogoApi("PATCH", `/estudantes/${a.id}`, { previsaoConclusao: "2032-12-31", motivo: "Correção da previsão" })).status, 200);
  const registro = await prisma.alteracaoPerfil.findFirstOrThrow({ where: { usuarioId: a.usuarioId, motivo: "Correção da previsão" } });
  assert.equal((registro.dadosNovos as any).previsaoConclusao, "2032-12-31T00:00:00.000Z");
  assert.equal((await catalogoApi("POST", `/estudantes/${a.id}/reativar`, { motivo: "Regularização" })).status, 200);
  assert.equal(await prisma.alteracaoPerfil.count({ where: { usuarioId: a.usuarioId, motivo: "Regularização" } }), 1);
});

test("avisos preservam histórico de criação, edição e arquivamento", async () => {
  const r = await catalogoApi("POST", "/avisos", { titulo: "Aviso de teste", mensagem: "Texto inicial" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal((await catalogoApi("PATCH", `/avisos/${r.body.id}`, { mensagem: "Outro texto" })).status, 400);
  assert.equal((await catalogoApi("PATCH", `/avisos/${r.body.id}`, { mensagem: "Outro texto", motivo: "Correção de conteúdo" })).status, 200);
  assert.equal((await catalogoApi("PATCH", `/avisos/${r.body.id}/status`, { ativo: false, motivo: "Arquivamento" })).status, 200);
  const registros = await prisma.alteracaoAviso.findMany({ where: { avisoId: r.body.id } });
  assert.equal(registros.length, 3);
  const edicao = registros.find(r => r.motivo === "Correção de conteúdo")!;
  assert.equal((edicao.dadosAnteriores as any).mensagem, "Texto inicial");
  assert.equal((edicao.dadosNovos as any).mensagem, "Outro texto");
});

test("falha na auditoria do encerramento desfaz cancelamento, estorno e situação", async () => {
  const v = await publicar(); const a = await aluno();
  const p = await inscricoes.inscrever(v.trechos[0].id, a.usuarioId, entrada(v.trechos[0]));
  await db.exec(`CREATE FUNCTION falhar_encerramento_teste() RETURNS trigger AS $$ BEGIN IF NEW.motivo = 'Falha de encerramento' THEN RAISE EXCEPTION 'falha de teste'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql;
    CREATE TRIGGER falhar_encerramento_teste BEFORE INSERT ON "AlteracaoPerfil" FOR EACH ROW EXECUTE FUNCTION falhar_encerramento_teste();`);
  try {
    assert.equal((await catalogoApi("POST", `/estudantes/${a.id}/encerrar`, { motivo: "Falha de encerramento" })).status, 500);
    assert.equal((await prisma.estudante.findUniqueOrThrow({ where: { id: a.id } })).statusCadastro, "APROVADO");
    assert.equal((await prisma.participacaoTrecho.findUniqueOrThrow({ where: { id: p.id } })).status, "CONFIRMADA");
    assert.equal((await prisma.carteira.findUniqueOrThrow({ where: { estudanteId: a.id } })).saldo.toFixed(2), "98.00");
    assert.equal(await prisma.movimentacaoCarteira.count({ where: { carteiraId: a.carteira!.id, tipo: "ESTORNO" } }), 0);
  } finally { await db.exec('DROP TRIGGER falhar_encerramento_teste ON "AlteracaoPerfil"; DROP FUNCTION falhar_encerramento_teste();'); }
});

test("encerrar estudante em espera retira da fila sem movimentar saldo", async () => {
  const v = await publicar(); const ocupante = await aluno(); const a = await aluno();
  await inscricoes.inscrever(v.trechos[0].id, ocupante.usuarioId, entrada(v.trechos[0]));
  const p = await inscricoes.inscrever(v.trechos[0].id, a.usuarioId, entrada(v.trechos[0]));
  assert.equal(p.status, "EM_ESPERA");
  assert.equal((await catalogoApi("POST", `/estudantes/${a.id}/encerrar`, { motivo: "Saída do programa" })).status, 200);
  assert.equal((await prisma.participacaoTrecho.findUniqueOrThrow({ where: { id: p.id } })).status, "CANCELADA");
  assert.equal(await prisma.movimentacaoCarteira.count({ where: { carteiraId: a.carteira!.id } }), 0);
});

test("fluxo HTTP completo do operador integra cadastros, Pix, viagem, embarque e encerramento", async () => {
  async function ok(method: string, path: string, dados?: unknown, ator = operadorId) {
    const r = await catalogoApi(method, path, dados, ator);
    assert.ok(r.status >= 200 && r.status < 300, `${method} ${path}: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  }
  const marca = ++contador;
  const c = await ok("POST", "/cidades", { nome: `Cidade integrada ${marca}` });
  const i = await ok("POST", "/instituicoes", { nome: `Instituição integrada ${marca}`, tipo: "FACULDADE" });
  const lista = [];
  for (const [nome, cidade] of [["Prefeitura", "Pedro Osório"], ["Praça", "Pedro Osório"], ["Campus integrado", "Pelotas"]]) {
    lista.push(await ok("POST", "/pontos-parada", { nome, cidade }));
  }
  const unidade = await ok("POST", "/unidades-ensino", { nome: "Campus integrado", instituicaoEnsinoId: i.id, pontoParadaId: lista[2].id });
  const rota = await ok("POST", "/rotas", { nome: `Rota integrada ${marca}`, pontoIds: lista.map(p => p.id) });
  const m = await ok("POST", "/motoristas", { nome: "Motorista integrado", cpf: "11144477735", email: `motorista-integrado-${marca}@example.com`, telefone: "53999999999", senha: "SenhaForte123!", numeroCnh: String(++contador).padStart(11, "0"), categoriaCnh: "D", validadeCnh: "2035-12-31" });
  const onibus = await ok("POST", "/veiculos", { identificacao: "Ônibus integrado", placa: "XYZ1234", tipo: "ONIBUS", capacidade: 2 });
  const a = await ok("POST", "/estudantes", { nome: "Aluno integrado", cpf: "52998224725", email: `aluno-integrado-${marca}@example.com`, telefone: "53999999999", senha: "SenhaForte123!", matricula: "001", unidadeEnsinoId: unidade.id, cidadeOrigemId: c.id, previsaoConclusao: "2030-12-31" });
  await ok("PATCH", `/usuarios/${a.usuario.id}/status`, { status: "ATIVA", motivo: "Ativação presencial" });
  const pix = await ok("POST", "/carteira/recargas", { valor: "10.00", chaveIdempotencia: "00000000-0000-4000-8000-000000000201" }, a.usuario.id);
  assert.equal((await ok("GET", "/carteira", undefined, a.usuario.id)).saldo, "0.00");
  await ok("POST", `/operador/recargas/${pix.id}/aprovar`, { chaveIdempotencia: "00000000-0000-4000-8000-000000000202" });
  assert.equal((await ok("GET", "/carteira", undefined, a.usuario.id)).saldo, "10.00");
  const v = await ok("POST", "/viagens", { data: "2027-01-10", turno: "TARDE", rotaId: rota.id, trechos: [
    { sentido: "IDA", saidaPrevistaEm: "2027-01-10T15:00:00Z", chegadaPrevistaEm: "2027-01-10T16:00:00Z" },
    { sentido: "VOLTA", saidaPrevistaEm: "2027-01-10T19:00:00Z", chegadaPrevistaEm: "2027-01-10T20:00:00Z" },
  ] });
  for (const t of v.trechos) await ok("PATCH", `/operacao/trechos/${t.id}/recursos`, { motoristaId: m.id, veiculoId: onibus.id, motoristaExtraId: null, veiculoExtraId: null, motivo: "Alocação inicial" });
  await ok("POST", `/operacao/viagens/${v.id}/publicar`);
  const participacoes = [];
  for (const t of v.trechos) participacoes.push(await ok("POST", `/operacao/trechos/${t.id}/inscricoes`, { origemId: t.paradas[0].id, destinoId: t.paradas[2].id }, a.usuario.id));
  assert.equal((await ok("GET", "/carteira", undefined, a.usuario.id)).saldo, "6.00");
  const ida = v.trechos.find((t: any) => t.sentido === "IDA");
  const participacaoIda = participacoes.find(p => p.trechoId === ida.id);
  await ok("POST", `/operacao/trechos/${ida.id}/iniciar`);
  await ok("POST", `/operacao/trechos/${ida.id}/embarques`, { participacaoId: participacaoIda.id }, m.usuarioId);
  await ok("POST", `/operacao/trechos/${ida.id}/concluir`);
  await ok("POST", `/estudantes/${a.id}/encerrar`, { motivo: "Saída após o primeiro trecho" });
  assert.equal((await ok("GET", "/carteira", undefined, a.usuario.id)).saldo, "8.00");
  const extrato = await ok("GET", "/carteira/extrato", undefined, a.usuario.id);
  assert.equal(extrato.dados.filter((l: any) => l.tipo === "COBRANCA_CONFIRMACAO").length, 2);
  assert.equal(extrato.dados.filter((l: any) => l.tipo === "ESTORNO").length, 1);
  await ok("POST", `/estudantes/${a.id}/reabrir`, { motivo: "Retorno ao programa" });
  assert.equal((await ok("GET", "/estudantes/me", undefined, a.usuario.id)).statusCadastro, "APROVADO");
  assert.equal((await ok("GET", "/carteira", undefined, a.usuario.id)).saldo, "8.00");
});

test("consulta de trechos informa suspensao e rota sem expor rascunhos", async () => {
  const v = await publicar(), a = await aluno(), t = v.trechos[0];
  await prisma.trechoViagem.update({ where: { id: t.id }, data: { inscricoesSuspensas: true } });
  await prisma.trechoViagem.update({ where: { id: v.trechos[1].id }, data: { status: "RASCUNHO" } });
  const resposta = await request("GET", `/trechos?rotaId=${v.rotaId}`, a.usuarioId);
  assert.equal(resposta.status, 200);
  const lista = await resposta.json() as any[];
  assert.ok(Array.isArray(lista));
  assert.deepEqual(lista.map(item => item.id), [t.id]);
  assert.equal(lista[0].inscricoesSuspensas, true);
  assert.equal(lista[0].viagem.rotaId, v.rotaId);
  const detalhe = await (await request("GET", `/trechos/${t.id}`, a.usuarioId)).json() as any;
  assert.equal(detalhe.inscricoesSuspensas, lista[0].inscricoesSuspensas);
  assert.equal(detalhe.viagem.rotaId, lista[0].viagem.rotaId);
  assert.equal((await request("GET", `/trechos/${v.trechos[1].id}`, a.usuarioId)).status, 404);
});

test("lista resumida traz só as pontas e as paradas do estudante", async () => {
  const v = await publicar(), a = await aluno(), t = v.trechos[0];
  // Ida com 5 paradas: pontos[0..2] (pontos[2] é a da faculdade do aluno) e mais duas no fim.
  for (const [i, nome] of ["Extra A", "Extra B"].entries()) {
    const ponto = await prisma.pontoParada.create({ data: { nome, cidade: "Pelotas" } });
    await prisma.paradaTrecho.create({ data: { trechoId: t.id, versao: 1, pontoParadaId: ponto.id, ordem: 4 + i, nome, cidade: "Pelotas" } });
  }
  const ordens = async (query: string) => {
    const lista = await (await request("GET", `/trechos?rotaId=${v.rotaId}&sentido=IDA${query}`, a.usuarioId)).json() as any[];
    return lista[0].paradas.map((p: any) => p.ordem);
  };
  assert.deepEqual(await ordens(""), [1, 2, 3, 4, 5]);
  assert.deepEqual(await ordens("&resumo=1"), [1, 3, 5]);
  await prisma.preferencias.create({ data: { usuarioId: a.usuarioId, pontoEmbarqueId: pontos[1] } });
  assert.deepEqual(await ordens("&resumo=1"), [1, 2, 3, 5]);
  assert.equal((await request("GET", `/trechos?resumo=sim`, a.usuarioId)).status, 400);
});

test("calendario filtra pelo dia local da saida e combina turno rota sentido e paginacao", async () => {
  const v = await publicar(), a = await aluno();
  await prisma.trechoViagem.update({ where: { id: v.trechos[0].id }, data: {
    saidaPrevistaEm: new Date("2027-01-11T02:59:59Z"), chegadaPrevistaEm: new Date("2027-01-11T03:00:00Z"),
  } });
  await prisma.trechoViagem.update({ where: { id: v.trechos[1].id }, data: {
    saidaPrevistaEm: new Date("2027-01-11T03:00:00Z"), chegadaPrevistaEm: new Date("2027-01-11T04:00:00Z"),
  } });
  const listar = async (query: string) => {
    const resposta = await request("GET", `/trechos?rotaId=${v.rotaId}&${query}`, a.usuarioId);
    assert.equal(resposta.status, 200);
    return await resposta.json() as any[];
  };
  assert.deepEqual((await listar("data=2027-01-10")).map(t => t.id), [v.trechos[0].id]);
  assert.deepEqual((await listar("data=2027-01-11&turno=TARDE&sentido=VOLTA")).map(t => t.id), [v.trechos[1].id]);
  assert.deepEqual(await listar("data=2027-01-11&turno=MANHA"), []);
  assert.deepEqual(await listar("data=2027-01-11&sentido=IDA"), []);
  assert.deepEqual((await listar("limite=1&pagina=2")).map(t => t.id), [v.trechos[1].id]);
  assert.deepEqual(await listar("limite=1&pagina=3"), []);
  // desde: a partir do dia local (02:59:59Z ainda é dia 10 em Brasília); combina com data.
  assert.deepEqual((await listar("desde=2027-01-10")).map(t => t.id), [v.trechos[0].id, v.trechos[1].id]);
  assert.deepEqual((await listar("desde=2027-01-11")).map(t => t.id), [v.trechos[1].id]);
  assert.deepEqual(await listar("desde=2027-01-12&data=2027-01-11"), []);
  for (const query of ["data=2027-02-30", "desde=2027-13-01", "turno=INVALIDO", "rotaId=invalido", "sentido=INVALIDO", "limite=101"]) {
    assert.equal((await request("GET", `/trechos?${query}`, a.usuarioId)).status, 400);
  }
});

test("API informa janela de cancelamento tardio somente na participacao propria", async (ctx) => {
  const v = await publicar(), a = await aluno("-19.00"), b = await aluno(), t = v.trechos[0];
  const p = await inscricoes.inscrever(t.id, a.usuarioId, entrada(t));
  ctx.mock.timers.setTime(t.limiteConfirmacaoEm.getTime() + 1000);
  await prisma.carteira.update({ where: { estudanteId: a.id }, data: { saldo: "10.00" } });
  await inscricoes.confirmarOperador(t.id, a.id, operadorId, "Confirmacao excepcional para teste");
  const detalhe = await (await request("GET", `/trechos/${t.id}`, a.usuarioId)).json() as any;
  assert.equal(detalhe.minhaParticipacao.id, p.id);
  assert.equal(detalhe.minhaParticipacao.confirmacaoTardia, true);
  assert.equal(detalhe.minhaParticipacao.limiteEstornoEm, new Date(Date.now() + 30 * 60000).toISOString());
  const minhas = await (await request("GET", "/participacoes/minhas", a.usuarioId)).json() as any[];
  assert.equal(minhas.find(item => item.id === p.id).confirmacaoTardia, true);
  const outro = await (await request("GET", `/trechos/${t.id}`, b.usuarioId)).json() as any;
  assert.equal(outro.minhaParticipacao, null);
  assert.equal((await request("POST", `/participacoes/${p.id}/cancelar`, a.usuarioId)).status, 200);
});

test("motorista consulta somente seus atendimentos com filtros e veiculo da propria alocacao", async () => {
  const v = await publicar(180, 1), extra = await motorista(), van = await veiculo(1, "VAN"), outro = await motorista();
  await recursos.alocar(v.trechos[0].id, { motoristaId: v.motorista.id, veiculoId: v.veiculo.id,
    motoristaExtraId: extra.id, veiculoExtraId: van.id, motivo: "Reforco de transporte" }, operadorId);
  const listar = async (usuarioId: string, query = "") => {
    const resposta = await request("GET", `/trechos/me?rotaId=${v.rotaId}${query}`, usuarioId);
    assert.equal(resposta.status, 200);
    return await resposta.json() as any[];
  };
  const normal = await listar(v.motorista.usuarioId);
  assert.equal(normal.length, 2);
  assert.equal(normal[0].alocacao, "VEICULO");
  assert.equal(normal[0].veiculo.id, v.veiculo.id);
  assert.equal(normal[0].viagem.rotaId, v.rotaId);
  assert.equal("motoristaId" in normal[0], false);
  assert.equal("veiculoExtra" in normal[0], false);
  const reforco = await listar(extra.usuarioId);
  assert.equal(reforco.length, 1);
  assert.equal(reforco[0].alocacao, "EXTRA");
  assert.equal(reforco[0].veiculo.id, van.id);
  assert.deepEqual(await listar(outro.usuarioId), []);
  assert.equal((await listar(v.motorista.usuarioId, "&data=2027-01-10&turno=TARDE&sentido=IDA")).length, 1);
  assert.deepEqual(await listar(v.motorista.usuarioId, "&data=2027-01-11"), []);
  assert.deepEqual(await listar(v.motorista.usuarioId, "&turno=MANHA"), []);
  assert.equal((await listar(v.motorista.usuarioId, "&limite=1&pagina=2"))[0].id, v.trechos[1].id);
  assert.equal((await listar(v.motorista.usuarioId, "&desde=2000-01-01")).length, 2);
  assert.deepEqual(await listar(v.motorista.usuarioId, "&desde=2099-01-01"), []);
  const a = await aluno();
  assert.equal((await request("GET", "/trechos/me", a.usuarioId)).status, 403);
  assert.equal((await request("GET", "/trechos/me", operadorId)).status, 403);
  assert.equal((await request("GET", "/trechos/me?data=2027-02-30", v.motorista.usuarioId)).status, 400);
  await prisma.trechoViagem.update({ where: { id: v.trechos[0].id }, data: { status: "RASCUNHO" } });
  assert.deepEqual(await listar(extra.usuarioId), []);
});

test("resumo separa onibus e extra, ignora espera e cancelados e atualiza embarques sem nova cobranca", async () => {
  const v = await publicar(180, 1), t = v.trechos[0], extra = await motorista(), van = await veiculo(1, "VAN");
  await recursos.alocar(t.id, { motoristaId: v.motorista.id, veiculoId: v.veiculo.id,
    motoristaExtraId: extra.id, veiculoExtraId: van.id, motivo: "Reforco de transporte" }, operadorId);
  const a = await aluno(), b = await aluno(), c = await aluno(), d = await aluno("-19.00");
  const p = await inscricoes.inscrever(t.id, a.usuarioId, entrada(t));
  const q = await inscricoes.inscrever(t.id, b.usuarioId, { origemId: t.paradas[1].id, destinoId: t.paradas[2].id });
  assert.equal((await inscricoes.inscrever(t.id, c.usuarioId, entrada(t))).status, "EM_ESPERA");
  const cancelada = await inscricoes.inscrever(t.id, d.usuarioId, entrada(t));
  await inscricoes.cancelarPropria(cancelada.id, d.usuarioId);
  const resumo = async (usuarioId: string) => {
    const resposta = await request("GET", `/trechos/${t.id}/resumo`, usuarioId);
    assert.equal(resposta.status, 200);
    return await resposta.json() as any;
  };
  const normal = await resumo(v.motorista.usuarioId), reforco = await resumo(extra.usuarioId), geral = await resumo(operadorId);
  assert.deepEqual(normal.totais, { confirmados: 1, embarcados: 0, semEmbarque: 1 });
  assert.equal(normal.alocacao, "VEICULO");
  assert.equal(normal.capacidade, 1); assert.equal(normal.vagas, 0);
  assert.equal(reforco.capacidade, 1); assert.equal(reforco.vagas, 0);
  assert.equal(geral.capacidade, 2); assert.equal(geral.vagas, 0);
  assert.equal(reforco.alocacao, "EXTRA");
  assert.equal(geral.alocacao, null);
  assert.equal(geral.totais.confirmados, 2);
  assert.equal(normal.paradas[0].embarquesPrevistos, 1);
  assert.equal(normal.paradas[1].semMovimentacao, true);
  assert.equal(reforco.paradas[1].embarquesPrevistos, 1);
  assert.equal(reforco.paradas[1].semMovimentacao, false);
  assert.equal(geral.paradas[2].desembarquesPrevistos, 2);
  assert.deepEqual(normal.paradas.map((parada: any) => parada.id), t.paradas.map(parada => parada.id));
  assert.equal(JSON.stringify(geral).includes("estudante"), false);
  const saldoAntes = (await prisma.carteira.findUniqueOrThrow({ where: { estudanteId: a.id } })).saldo.toFixed(2);
  await execucao.iniciar(t.id, operadorId);
  assert.equal((await request("POST", `/trechos/${t.id}/embarques`, v.motorista.usuarioId, { participacaoId: q.id })).status, 403);
  assert.equal((await request("POST", `/trechos/${t.id}/embarques`, v.motorista.usuarioId, { participacaoId: p.id })).status, 200);
  assert.equal((await request("POST", `/trechos/${t.id}/embarques`, v.motorista.usuarioId, { participacaoId: p.id })).status, 200);
  assert.deepEqual((await resumo(v.motorista.usuarioId)).totais, { confirmados: 1, embarcados: 1, semEmbarque: 0 });
  assert.equal((await resumo(v.motorista.usuarioId)).paradas[0].embarcadosNaOrigem, 1);
  assert.equal((await resumo(extra.usuarioId)).totais.semEmbarque, 1);
  assert.equal((await prisma.carteira.findUniqueOrThrow({ where: { estudanteId: a.id } })).saldo.toFixed(2), saldoAntes);
  const embarquesDoEstudante = async () => ((await (await request("GET", `/trechos/${t.id}`, a.usuarioId)).json()) as any)
    .minhaParticipacao.embarques.length;
  assert.equal(await embarquesDoEstudante(), 1);
  const minhas = (await (await request("GET", "/participacoes/minhas", a.usuarioId)).json()) as any[];
  assert.equal(minhas.find(x => x.id === p.id).embarques.length, 1);
  // Desfazer: operador ou o motorista do veículo, com motivo; outro motorista e estudante não. Pode registrar de novo depois.
  const registrado = await prisma.embarque.findFirstOrThrow({ where: { participacaoId: p.id, status: "REGISTRADO" } });
  const url = `/embarques/${registrado.id}/estornar`;
  assert.equal((await request("POST", url, extra.usuarioId, { motivo: "Marcado por engano" })).status, 403);
  assert.equal((await request("POST", url, a.usuarioId, { motivo: "Marcado por engano" })).status, 403);
  assert.equal((await request("POST", url, v.motorista.usuarioId, {})).status, 400);
  assert.equal((await request("POST", url, v.motorista.usuarioId, { motivo: "Marcado por engano" })).status, 200);
  assert.equal((await request("POST", url, operadorId, { motivo: "De novo" })).status, 409);
  assert.deepEqual((await resumo(v.motorista.usuarioId)).totais, { confirmados: 1, embarcados: 0, semEmbarque: 1 });
  assert.equal(await embarquesDoEstudante(), 0);
  const novo = await request("POST", `/trechos/${t.id}/embarques`, v.motorista.usuarioId, { participacaoId: p.id });
  assert.equal(novo.status, 200);
  assert.equal(((await novo.json()) as any).status, "REGISTRADO");
  assert.deepEqual((await resumo(v.motorista.usuarioId)).totais, { confirmados: 1, embarcados: 1, semEmbarque: 0 });
});

test("resumo protege atribuicao atual e inicio e conclusao manuais continuam exclusivos do operador", async () => {
  const v = await publicar(), t = v.trechos[0], a = await aluno(), substituto = await motorista();
  assert.equal((await catalogoApi("GET", `/operacao/trechos/${t.id}/resumo`, undefined, null)).status, 401);
  assert.equal((await request("GET", `/trechos/${t.id}/resumo`, a.usuarioId)).status, 403);
  assert.equal((await request("GET", `/trechos/${t.id}/resumo`, substituto.usuarioId)).status, 403);
  assert.equal((await request("POST", `/trechos/${t.id}/iniciar`, v.motorista.usuarioId)).status, 403);
  assert.equal((await request("POST", `/trechos/${t.id}/concluir`, v.motorista.usuarioId)).status, 403);
  assert.equal((await request("GET", "/trechos/invalido/resumo", v.motorista.usuarioId)).status, 400);
  assert.equal((await request("GET", "/trechos/00000000-0000-4000-8000-000000000001/resumo", operadorId)).status, 404);
  await recursos.alocar(t.id, { motoristaId: substituto.id, veiculoId: v.veiculo.id,
    motoristaExtraId: null, veiculoExtraId: null, motivo: "Substituicao do motorista" }, operadorId);
  assert.equal((await request("GET", `/trechos/${t.id}/resumo`, v.motorista.usuarioId)).status, 403);
  assert.equal((await request("GET", `/trechos/${t.id}/resumo`, substituto.usuarioId)).status, 200);
  await prisma.trechoViagem.update({ where: { id: t.id }, data: { status: "RASCUNHO" } });
  assert.equal((await request("GET", `/trechos/${t.id}/resumo`, substituto.usuarioId)).status, 404);
});

test("fluxo HTTP da van libera atendimento apos aceite e reflete confirmacao e cancelamento do operador", async (ctx) => {
  const v = await publicar(180, 1), t = v.trechos[0], extra = await motorista(), van = await veiculo(1, "VAN");
  const a = await aluno(), b = await aluno();
  await inscricoes.inscrever(t.id, a.usuarioId, entrada(t));
  assert.equal((await inscricoes.inscrever(t.id, b.usuarioId, entrada(t))).status, "EM_ESPERA");
  ctx.mock.timers.setTime(t.limiteConfirmacaoEm.getTime() + 60000);
  const convocacao = await request("POST", `/trechos/${t.id}/convocacoes`, operadorId, {
    motoristaId: extra.id, veiculoId: van.id, prazoMinutos: 10,
  });
  assert.equal(convocacao.status, 201);
  const c = await convocacao.json() as any;
  assert.equal((await request("GET", `/trechos/${t.id}/resumo`, extra.usuarioId)).status, 403);
  const convites = await (await request("GET", "/convocacoes/minhas", extra.usuarioId)).json() as any[];
  assert.ok(convites.some(item => item.id === c.id));
  assert.equal((await request("POST", `/convocacoes/${c.id}/responder`, v.motorista.usuarioId, { aceitar: true })).status, 404);
  for (let tentativa = 0; tentativa < 2; tentativa++) {
    assert.equal((await request("POST", `/convocacoes/${c.id}/responder`, extra.usuarioId, { aceitar: true })).status, 200);
  }
  const consultar = async () => {
    const resposta = await request("GET", `/trechos/${t.id}/resumo`, extra.usuarioId);
    assert.equal(resposta.status, 200);
    return await resposta.json() as any;
  };
  assert.equal((await consultar()).totais.confirmados, 0);
  assert.equal((await request("POST", `/trechos/${t.id}/confirmacoes`, operadorId, {
    estudanteId: b.id, motivo: "Confirmacao apos aceite da van",
  })).status, 200);
  assert.equal((await consultar()).totais.confirmados, 1);
  assert.equal((await request("POST", `/trechos/${t.id}/cancelar`, operadorId, { motivo: "Cancelamento do transporte" })).status, 200);
  const cancelado = await consultar();
  assert.equal(cancelado.status, "CANCELADO");
  assert.deepEqual(cancelado.totais, { confirmados: 0, embarcados: 0, semEmbarque: 0 });
  assert.ok(cancelado.paradas.every((parada: any) => parada.semMovimentacao));
  assert.equal((await prisma.carteira.findUniqueOrThrow({ where: { estudanteId: b.id } })).saldo.toFixed(2), "100.00");
});

test("dispensa apenas parada intermediaria vazia apos corte e nunca trecho encerrado", async (ctx) => {
  const v = await publicar(), t = v.trechos[0];
  const consultar = async () => {
    const resposta = await request("GET", `/trechos/${t.id}/resumo`, v.motorista.usuarioId);
    assert.equal(resposta.status, 200);
    return await resposta.json() as any;
  };
  ctx.mock.timers.setTime(t.limiteConfirmacaoEm.getTime());
  assert.equal((await consultar()).confirmacoesEncerradas, false);
  assert.ok((await consultar()).paradas.every((p: any) => !p.podeDispensar));
  ctx.mock.timers.setTime(t.limiteConfirmacaoEm.getTime() + 1);
  const fechado = await consultar();
  assert.equal(fechado.confirmacoesEncerradas, true);
  assert.deepEqual(fechado.paradas.map((p: any) => p.podeDispensar), [false, true, false]);
  const a = await aluno();
  await prisma.participacaoTrecho.create({ data: { trechoId: t.id, estudanteId: a.id,
    origemId: t.paradas[1].id, destinoId: t.paradas[2].id, status: "CONFIRMADA", alocacao: "VEICULO" } });
  assert.equal((await consultar()).paradas[1].podeDispensar, false);
  for (const status of ["CANCELADO", "CONCLUIDO"] as const) {
    await prisma.trechoViagem.update({ where: { id: t.id }, data: { status } });
    assert.ok((await consultar()).paradas.every((p: any) => !p.podeDispensar));
  }
});

test("resumo da volta usa paradas ativas na ordem publicada mesmo sem passageiros", async () => {
  const v = await publicar(), t = v.trechos[1];
  await prisma.paradaTrecho.create({ data: { trechoId: t.id, pontoParadaId: pontos[0],
    versao: 2, ativa: false, ordem: 10, nome: "Parada antiga", cidade: "Pelotas" } });
  const resposta = await request("GET", `/trechos/${t.id}/resumo`, v.motorista.usuarioId);
  assert.equal(resposta.status, 200);
  const resumo = await resposta.json() as any;
  assert.equal(resumo.sentido, "VOLTA");
  assert.deepEqual(resumo.totais, { confirmados: 0, embarcados: 0, semEmbarque: 0 });
  assert.deepEqual(resumo.paradas.map((parada: any) => parada.id), t.paradas.map(parada => parada.id));
  assert.ok(resumo.paradas.every((parada: any) => parada.semMovimentacao));
});

test("escalas geram e publicam as viagens dos proximos dias sem repetir nem travar nas que falham", async () => {
  const { gerarViagensDasEscalas } = await import("../src/modules/operacao/geracao.service");
  const rota = await prisma.rota.create({ data: { nome: `Rota escala ${++contador}`, paradas: { create: pontos.map((pontoParadaId, i) => ({ pontoParadaId, ordem: i + 1 })) } } });
  const m = await motorista(), v = await veiculo(40);
  const vencido = await motorista();
  await prisma.motorista.update({ where: { id: vencido.id }, data: { validadeCnh: new Date("2026-12-31") } });
  const horarios = { saidaIdaMinuto: 360, saidaVoltaMinuto: 720, chegadaPedroMinuto: 780 };
  const segunda = await prisma.escalaSemanal.create({ data: { diaSemana: "SEGUNDA", turno: "MANHA", rotaId: rota.id, motoristaId: m.id, veiculoId: v.id, ...horarios } });
  await prisma.escalaSemanal.create({ data: { diaSemana: "SEXTA", turno: "MANHA", rotaId: rota.id, motoristaId: vencido.id, veiculoId: v.id, ...horarios } });
  // Os testes deste arquivo fixam "agora" em domingo, 10/01/2027 (09:00 em Pedro Osório).

  const primeira = await gerarViagensDasEscalas();
  assert.equal(primeira.criadas, 5); // segundas de 11/01 a 08/02
  assert.equal(primeira.falhas.length, 4); // sextas de 15/01 a 05/02, com CNH vencida
  assert.match(primeira.falhas[0], /CNH vencida/);
  const viagens = await prisma.viagem.findMany({ where: { rotaId: rota.id }, include: { trechos: { orderBy: { saidaPrevistaEm: "asc" } } }, orderBy: { data: "asc" } });
  assert.equal(viagens.length, 5); // falhas não deixam rascunho para trás
  assert.ok(viagens.every((viagem) => viagem.status === "PROGRAMADA" && viagem.escalaSemanalId === segunda.id));
  const [ida, volta] = viagens[0].trechos;
  assert.equal(ida.status, "ABERTO"); assert.equal(volta.status, "ABERTO");
  assert.equal(ida.motoristaId, m.id); assert.equal(ida.capacidade, 40);
  assert.equal(ida.saidaPrevistaEm.toISOString(), "2027-01-11T09:00:00.000Z");
  assert.equal(ida.chegadaPrevistaEm.toISOString(), "2027-01-11T10:00:00.000Z");
  assert.equal(volta.saidaPrevistaEm.toISOString(), "2027-01-11T15:00:00.000Z");

  await prisma.viagem.update({ where: { id: viagens[0].id }, data: { status: "CANCELADA" } });
  assert.equal((await gerarViagensDasEscalas()).criadas, 0);
  assert.equal(await prisma.viagem.count({ where: { rotaId: rota.id } }), 5);

  // Editar a escala leva o motorista novo às viagens futuras dela, menos a cancelada e a alocada à mão.
  const manual = await motorista(), novo = await motorista();
  await recursos.alocar(viagens[1].trechos[0].id, { motoristaId: manual.id, veiculoId: v.id, motoristaExtraId: null, veiculoExtraId: null, motivo: "Troca pontual" }, operadorId);
  const editarEscala = async (body: unknown) => {
    const r = await fetch(`${base.replace("/operacao", "/escalas")}/${segunda.id}`, { method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${jwt.sign({ id: operadorId }, process.env.JWT_SECRET!, { expiresIn: "1h" })}` },
      body: JSON.stringify(body) });
    assert.equal(r.status, 200, await r.clone().text());
    return await r.json() as any;
  };
  const editada = await editarEscala({ motoristaId: novo.id });
  assert.equal(editada.motorista.id, novo.id);
  assert.equal(editada.viagensAtualizadas, 7); // 4 viagens x 2 trechos, menos o trecho alocado à mão
  assert.deepEqual(editada.falhas, []);
  const depois = await prisma.trechoViagem.findMany({ where: { viagem: { rotaId: rota.id } }, include: { viagem: true } });
  assert.equal(depois.filter((t) => t.motoristaId === novo.id).length, 7);
  assert.equal(depois.find((t) => t.id === viagens[1].trechos[0].id)!.motoristaId, manual.id);
  assert.ok(depois.filter((t) => t.viagem.id === viagens[0].id).every((t) => t.motoristaId === m.id));
  // Sem trocar motorista nem veículo, nada muda nas viagens.
  assert.equal((await editarEscala({ saidaIdaMinuto: 360 })).viagensAtualizadas, 0);
});

test("execucao automatica inicia na saida e conclui 1h apos a chegada, apurando faltas so com embarques", async () => {
  const hora = 3600000;
  const v = await publicar(180, 2), [ida, volta] = v.trechos, a = await aluno(), b = await aluno();
  const p = await inscricoes.inscrever(ida.id, a.usuarioId, entrada(ida));
  const q = await inscricoes.inscrever(volta.id, b.usuarioId, entrada(volta));
  const status = async (id: string) => (await prisma.trechoViagem.findUniqueOrThrow({ where: { id } })).status;
  const resumo = async (id: string) => {
    const resposta = await request("GET", `/trechos/${id}/resumo`, v.motorista.usuarioId);
    assert.equal(resposta.status, 200);
    return await resposta.json() as any;
  };

  await execucao.processarExecucaoAutomatica(new Date(instante + 2 * hora));
  assert.equal(await status(ida.id), "ABERTO");

  await execucao.processarExecucaoAutomatica(new Date(instante + 3 * hora)); // saída da ida
  assert.equal(await status(ida.id), "EM_ANDAMENTO");
  assert.equal(await status(volta.id), "ABERTO");
  const emAndamento = await resumo(ida.id);
  assert.equal(emAndamento.status, "EM_ANDAMENTO");
  assert.equal(emAndamento.confirmacoesEncerradas, true);
  assert.equal(emAndamento.paradas[1].podeDispensar, true);
  await execucao.embarcar(ida.id, { participacaoId: p.id }, { id: v.motorista.usuarioId, perfil: "MOTORISTA" });

  await execucao.processarExecucaoAutomatica(new Date(instante + 4.5 * hora)); // chegada + 30 min
  assert.equal(await status(ida.id), "EM_ANDAMENTO");
  await execucao.processarExecucaoAutomatica(new Date(instante + 5 * hora)); // chegada + 1 h
  assert.equal(await status(ida.id), "CONCLUIDO");
  const concluido = await resumo(ida.id);
  assert.deepEqual(concluido.totais, { confirmados: 1, embarcados: 1, semEmbarque: 0 });
  assert.ok(concluido.paradas.every((parada: any) => !parada.podeDispensar));
  assert.equal((await request("POST", `/trechos/${ida.id}/embarques`, v.motorista.usuarioId, { participacaoId: p.id })).status, 409);
  const atendimentos = await (await request("GET", `/trechos/me?rotaId=${v.rotaId}`, v.motorista.usuarioId)).json() as any[];
  const atendimento = atendimentos.find(item => item.id === ida.id);
  assert.equal(atendimento.status, "CONCLUIDO");
  assert.ok(atendimento.iniciadoEm && atendimento.concluidoEm);
  assert.equal(await prisma.falta.count({ where: { participacaoId: p.id } }), 0);

  // Volta: ninguém registrou embarque, então conclui sem lançar falta para quem confirmou.
  await execucao.processarExecucaoAutomatica(new Date(instante + 8 * hora));
  assert.equal(await status(volta.id), "CONCLUIDO");
  assert.equal((await resumo(volta.id)).totais.semEmbarque, 1);
  assert.equal(await prisma.falta.count({ where: { participacaoId: q.id } }), 0);
  assert.equal((await prisma.viagem.findUniqueOrThrow({ where: { id: v.id } })).status, "CONCLUIDA");
});

test("prazo de confirmacao fecha 1h antes, e 2h antes na volta da noite", async () => {
  const { limiteConfirmacao } = await import("../src/modules/viagens/viagens.service");
  const saida = new Date("2027-01-11T02:00:00Z"); // 23:00 em Pedro Osório
  assert.equal(limiteConfirmacao(saida, "NOITE", "VOLTA").toISOString(), "2027-01-11T00:00:00.000Z"); // 21:00
  assert.equal(limiteConfirmacao(saida, "NOITE", "IDA").toISOString(), "2027-01-11T01:00:00.000Z");
  assert.equal(limiteConfirmacao(saida, "MANHA", "VOLTA").toISOString(), "2027-01-11T01:00:00.000Z");
});
