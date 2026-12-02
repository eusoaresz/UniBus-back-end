import { Prisma } from "../../../generated/prisma";
import { prisma } from "../../../lib/prisma";
import { HttpError } from "../../shared/errors/http-error";
import { preferenciasDto, preferenciasOpcoesDto, preferenciasSelect } from "./preferencias.dto";
import type { z } from "zod";
import { atualizarPreferenciasSchema } from "./preferencias.schemas";

type DadosAtualizacao = z.infer<typeof atualizarPreferenciasSchema>;

export async function consultar(usuarioId: string) {
  const preferencias = await prisma.preferencias.findUnique({
    where: { usuarioId },
    select: preferenciasSelect,
  });
  return preferenciasDto(preferencias);
}

// Paradas de Pedro Osório que estão em alguma rota ativa: o estudante escolhe onde embarca.
const emPedroOsorio = { ativo: true, cidade: { in: ["Pedro Osório", "Pedro Osorio"] }, rotas: { some: { rota: { ativa: true } } } };

export async function opcoes() {
  const [rotas, cidades, pontosEmbarque] = await Promise.all([
    prisma.rota.findMany({
      where: { ativa: true },
      orderBy: { nome: "asc" },
      select: { id: true, nome: true },
    }),
    prisma.cidade.findMany({
      where: { ativa: true },
      orderBy: { nome: "asc" },
      select: { id: true, nome: true },
    }),
    prisma.pontoParada.findMany({
      where: emPedroOsorio,
      select: { id: true, nome: true, endereco: true,
        rotas: { where: { sentido: "IDA", rota: { ativa: true } }, select: { ordem: true } } },
    }),
  ]);
  // Na ordem em que o ônibus passa na ida (a menor posição entre as rotas ativas).
  const posicao = (ponto: { rotas: { ordem: number }[] }) => Math.min(...ponto.rotas.map((r) => r.ordem));
  const ordenados = pontosEmbarque.sort((a, b) => posicao(a) - posicao(b) || a.nome.localeCompare(b.nome))
    .map(({ rotas: _, ...ponto }) => ponto);
  return preferenciasOpcoesDto(rotas, cidades, ordenados);
}

export async function atualizar(usuarioId: string, dados: DadosAtualizacao) {
  const maxTentativas = 3;
  for (let tentativa = 1; tentativa <= maxTentativas; tentativa++) {
    try {
      return await prisma.$transaction(async (tx) => {
      const rotaIds = dados.rotaIds;
      const cidadeIds = dados.cidadeIds;

      if (rotaIds) {
        const rotas = await tx.rota.findMany({
          where: { id: { in: rotaIds }, ativa: true },
          select: { id: true },
        });
        if (rotas.length !== new Set(rotaIds).size) {
          throw new HttpError(400, "Uma ou mais rotas são inválidas ou inativas");
        }
      }
      if (cidadeIds) {
        const cidades = await tx.cidade.findMany({
          where: { id: { in: cidadeIds }, ativa: true },
          select: { id: true },
        });
        if (cidades.length !== new Set(cidadeIds).size) {
          throw new HttpError(400, "Uma ou mais cidades são inválidas ou inativas");
        }
      }

      if (dados.pontoEmbarqueId) {
        const ponto = await tx.pontoParada.findFirst({ where: { id: dados.pontoEmbarqueId, ...emPedroOsorio }, select: { id: true } });
        if (!ponto) throw new HttpError(400, "Escolha uma parada ativa de Pedro Osório");
      }
      const pontoEmbarque = dados.pontoEmbarqueId === undefined ? {} : { pontoEmbarqueId: dados.pontoEmbarqueId };

      const preferencias = await tx.preferencias.upsert({
        where: { usuarioId },
        create: {
          usuarioId,
          turnos: dados.turnos ?? [],
          ...pontoEmbarque,
          rotas: { create: (rotaIds ?? []).map((rotaId) => ({ rota: { connect: { id: rotaId } } })) },
          cidades: { create: (cidadeIds ?? []).map((cidadeId) => ({ cidade: { connect: { id: cidadeId } } })) },
        },
        update: {
          ...(dados.turnos ? { turnos: dados.turnos } : {}),
          ...pontoEmbarque,
          ...(rotaIds ? { rotas: { deleteMany: {}, create: rotaIds.map((rotaId) => ({ rota: { connect: { id: rotaId } } })) } } : {}),
          ...(cidadeIds ? { cidades: { deleteMany: {}, create: cidadeIds.map((cidadeId) => ({ cidade: { connect: { id: cidadeId } } })) } } : {}),
        },
        select: preferenciasSelect,
      });
      return preferenciasDto(preferencias);
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (erro) {
      const codigo = erro && typeof erro === "object" && "code" in erro ? erro.code : undefined;
      if (codigo !== "P2034") throw erro;
      if (tentativa === maxTentativas) {
      throw new HttpError(409, "As preferências foram alteradas simultaneamente. Tente novamente");
      }
    }
  }
  throw new HttpError(409, "As preferências foram alteradas simultaneamente. Tente novamente");
}