// Confirmar e cancelar presença rodam numa transação serializável; com a API longe do banco, cada consulta
// custa ~0,2 s. Este teste trava o número de consultas para que leituras repetidas não voltem.
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { PrismaClient } from "../generated/prisma";
import { adapterMemoria } from "./helpers/postgres-memoria";

process.env.JWT_SECRET = "segredo-exclusivo-dos-testes-sem-uso-real";
process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test";
process.env.NODE_ENV = "test";
process.env.MAILTRAP_USER = "test"; process.env.MAILTRAP_PASS = "test"; process.env.SMTP_FROM = "test@example.com";

const db = new PGlite();
let consultas = 0;
const contar = <T extends { query: (...a: any[]) => any }>(alvo: T) => {
  const original = alvo.query.bind(alvo);
  alvo.query = ((...a: any[]) => { consultas++; return original(...a); }) as T["query"];
  return alvo;
};
contar(db);
const transacaoOriginal = db.transaction.bind(db);
db.transaction = ((fn: any) => transacaoOriginal((tx: any) => fn(contar(tx)))) as typeof db.transaction;
const prisma = new PrismaClient({ adapter: adapterMemoria(db) });

before(async () => {
  for (const pasta of readdirSync("prisma/migrations").filter((p) => /^\d/.test(p)).sort()) {
    await db.exec(readFileSync(`prisma/migrations/${pasta}/migration.sql`, "utf8"));
  }
  (globalThis as unknown as { prisma: PrismaClient }).prisma = prisma;
});
after(async () => { await prisma.$disconnect(); await db.close(); });

test("confirmar e cancelar presença não repetem leituras dentro da transação", async () => {
  const recursos = await import("../src/modules/operacao/recursos.service");
  const disciplina = await import("../src/modules/operacao/disciplina.service");
  const inscricoes = await import("../src/modules/operacao/participacoes.service");
  let n = 0;
  const usuario = (perfil: "ESTUDANTE" | "MOTORISTA" | "OPERADOR") => prisma.usuario.create({ data: { nome: `P${++n}`,
    cpf: String(n).padStart(11, "0"), email: `${n}@example.com`, telefone: "53999999999", perfil, status: "ATIVA" } });
  const op = await usuario("OPERADOR");
  const pontos: string[] = [];
  for (const [nome, cidade] of [["Prefeitura", "Pedro Osório"], ["Praça", "Pedro Osório"], ["Campus", "Pelotas"]]) {
    pontos.push((await prisma.pontoParada.create({ data: { nome, cidade } })).id);
  }
  const unidade = await prisma.unidadeEnsino.create({ data: { nome: "Campus", pontoParada: { connect: { id: pontos[2] } },
    instituicaoEnsino: { create: { nome: "Inst", tipo: "FACULDADE" } } } });
  await disciplina.criarSemestre({ nome: "Sem", inicio: new Date(Date.now() - 86400000).toISOString(),
    fim: new Date(Date.now() + 30 * 86400000).toISOString() }, op.id);
  const mu = await usuario("MOTORISTA");
  const m = await prisma.motorista.create({ data: { usuarioId: mu.id, numeroCnh: "12345678901", categoriaCnh: "D", validadeCnh: new Date("2035-12-31") } });
  const v = await prisma.veiculo.create({ data: { placa: "ABC1D23", identificacao: "Bus", tipo: "ONIBUS", capacidade: 40 } });
  const rota = await prisma.rota.create({ data: { nome: "R", paradas: { create: pontos.map((pontoParadaId, i) => ({ pontoParadaId, ordem: i + 1 })) } } });
  const inicio = new Date(Date.now() + 5 * 3600000);
  const viagem = await prisma.viagem.create({ data: { data: new Date(inicio.toISOString().slice(0, 10)), turno: "TARDE", nomeRota: "R",
    rotaId: rota.id, criadaPorId: op.id, trechos: { create: (["IDA", "VOLTA"] as const).map((sentido, i) => {
      const saida = new Date(inicio.getTime() + i * 3 * 3600000);
      return { sentido, saidaPrevistaEm: saida, chegadaPrevistaEm: new Date(saida.getTime() + 3600000),
        limiteConfirmacaoEm: new Date(saida.getTime() - 3600000), limiteCancelamentoEm: new Date(saida.getTime() - 3600000),
        paradas: { create: (i ? [...pontos].reverse() : pontos).map((pontoParadaId, o) => ({ pontoParadaId, ordem: o + 1, nome: `P${o}`, cidade: "X" })) } };
    }) } }, include: { trechos: { orderBy: { saidaPrevistaEm: "asc" }, include: { paradas: { orderBy: { ordem: "asc" } } } } } });
  for (const t of viagem.trechos) await recursos.alocar(t.id, { motoristaId: m.id, veiculoId: v.id, motoristaExtraId: null, veiculoExtraId: null, motivo: "Teste" }, op.id);
  await recursos.publicar(viagem.id, op.id);
  const aluno = await usuario("ESTUDANTE");
  const estudante = await prisma.estudante.create({ data: { usuarioId: aluno.id, unidadeEnsinoId: unidade.id, matricula: "M1",
    previsaoConclusao: new Date("2030-12-31"), statusCadastro: "APROVADO", carteira: { create: { saldo: "50.00" } } } });
  const t = viagem.trechos[0];
  const saldo = async () => (await prisma.carteira.findUniqueOrThrow({ where: { estudanteId: estudante.id } })).saldo.toFixed(2);

  consultas = 0;
  const p = await inscricoes.inscrever(t.id, aluno.id, { origemId: t.paradas[0].id, destinoId: t.paradas[2].id });
  const confirmar = consultas;
  assert.equal(p.status, "CONFIRMADA");
  assert.equal(await saldo(), "48.00");

  consultas = 0;
  const cancelada = await inscricoes.cancelarPropria(p.id, aluno.id);
  const cancelar = consultas;
  assert.equal(cancelada.status, "CANCELADA");
  assert.equal(await saldo(), "50.00");

  // Antes desta otimização: 36 e 22 (contando BEGIN/COMMIT).
  assert.ok(confirmar <= 27, `confirmar fez ${confirmar} consultas`);
  assert.ok(cancelar <= 16, `cancelar fez ${cancelar} consultas`);
});
