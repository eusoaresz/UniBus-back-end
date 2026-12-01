import type { z } from "zod";
import { Prisma } from "../../../generated/prisma";
import { prisma } from "../../../lib/prisma";
import { HttpError } from "../../shared/errors/http-error";
import { criarViagemRascunhoSchema, editarViagemRascunhoSchema, listarViagensSchema } from "./viagens.schemas";
import { viagemDto, viagemSelect } from "./viagens.dto";

type DadosRascunho = z.infer<typeof criarViagemRascunhoSchema>;

// Confirmação e cancelamento fecham 1 h antes da saída. Na volta da noite, o ônibus começa a rota
// em Pedro Osório 1 h antes de sair de Pelotas, então o prazo fecha 2 h antes da saída.
export const limiteConfirmacao = (saida: Date, turno: string, sentido: string) =>
  new Date(saida.getTime() - (turno === "NOITE" && sentido === "VOLTA" ? 2 : 1) * 3600000);

async function transacao<T>(operacao: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let tentativa = 0; tentativa < 3; tentativa++) {
    try {
      return await prisma.$transaction(operacao, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (erro) {
      const codigo = erro && typeof erro === "object" && "code" in erro ? erro.code : undefined;
      if (codigo === "P2002") throw new HttpError(409, "Já existe viagem para esta data, turno e rota");
      if (codigo === "P2034") {
        if (tentativa < 2) continue;
        throw new HttpError(409, "A viagem foi alterada simultaneamente. Tente novamente");
      }
      throw erro;
    }
  }
  throw new HttpError(409, "Não foi possível concluir a alteração");
}

function normalizar(texto: string) {
  return texto.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();
}

// A ida sai de Pedro Osório (primeira parada) e chega fora dele (última); a volta faz o caminho contrário.
// As paradas do meio são livres. Usada no cadastro da rota e no planejamento/geração das viagens.
export function validarSequenciaRota(pontos: { cidade: string }[], sentido: "IDA" | "VOLTA" = "IDA") {
  const trecho = sentido === "IDA" ? "A ida" : "A volta";
  if (pontos.length < 2) throw new HttpError(409, `${trecho} precisa de ao menos duas paradas ativas`);
  const emPedroOsorio = (ponto: { cidade: string }) => normalizar(ponto.cidade) === "pedro osorio";
  const [inicio, fim] = [pontos[0], pontos[pontos.length - 1]];
  if (sentido === "IDA" ? !emPedroOsorio(inicio) || emPedroOsorio(fim) : emPedroOsorio(inicio) || !emPedroOsorio(fim)) {
    throw new HttpError(409, sentido === "IDA"
      ? "A ida deve começar em Pedro Osório e terminar fora dele"
      : "A volta deve começar fora de Pedro Osório e terminar em Pedro Osório");
  }
}

export async function consultarRota(tx: Prisma.TransactionClient, id: string) {
  const rota = await tx.rota.findUnique({
    where: { id },
    select: { nome: true, ativa: true, paradas: {
      orderBy: { ordem: "asc" }, select: { sentido: true, pontoParada: {
        select: { id: true, nome: true, cidade: true, endereco: true, referencia: true, ativo: true },
      } },
    } },
  });
  if (!rota) throw new HttpError(404, "Rota não encontrada");
  if (!rota.ativa) throw new HttpError(409, "A rota está inativa");
  if (rota.paradas.some((parada) => !parada.pontoParada.ativo)) throw new HttpError(409, "Todas as paradas da rota precisam estar ativas");
  const pontos = rota.paradas.filter((parada) => parada.sentido === "IDA").map((parada) => parada.pontoParada);
  const voltaPropria = rota.paradas.filter((parada) => parada.sentido === "VOLTA").map((parada) => parada.pontoParada);
  validarSequenciaRota(pontos);
  if (voltaPropria.length) validarSequenciaRota(voltaPropria, "VOLTA");
  // Sem paradas próprias de volta, a volta é a ida invertida.
  return { nome: rota.nome, pontos, pontosVolta: voltaPropria.length ? voltaPropria : [...pontos].reverse() };
}

type Pontos = Awaited<ReturnType<typeof consultarRota>>["pontos"];

export function dadosTrechos(dados: DadosRascunho, pontos: Pontos, pontosVolta: Pontos = [...pontos].reverse()) {
  return dados.trechos.map((trecho) => {
    const saida = new Date(trecho.saidaPrevistaEm);
    const limite = limiteConfirmacao(saida, dados.turno, trecho.sentido);
    const ordenados = trecho.sentido === "IDA" ? pontos : pontosVolta;
    return {
      sentido: trecho.sentido,
      saidaPrevistaEm: saida,
      chegadaPrevistaEm: new Date(trecho.chegadaPrevistaEm),
      limiteConfirmacaoEm: limite,
      limiteCancelamentoEm: limite,
      paradas: { create: ordenados.map((ponto, indice) => ({
        pontoParadaId: ponto.id, ordem: indice + 1, nome: ponto.nome,
        cidade: ponto.cidade, endereco: ponto.endereco, referencia: ponto.referencia,
      })) },
    };
  });
}

export function criarRascunho(dados: DadosRascunho, operadorId: string) {
  return transacao(async (tx) => {
    const rota = await consultarRota(tx, dados.rotaId);
    const viagem = await tx.viagem.create({
      data: {
        data: new Date(dados.data), turno: dados.turno, rotaId: dados.rotaId,
        nomeRota: rota.nome, criadaPorId: operadorId,
        trechos: { create: dadosTrechos(dados, rota.pontos, rota.pontosVolta) },
      },
      select: viagemSelect,
    });
    return viagemDto(viagem);
  });
}

export async function consultarViagem(id: string) {
  const viagem = await prisma.viagem.findUnique({ where: { id }, select: viagemSelect });
  if (!viagem) throw new HttpError(404, "Viagem não encontrada");
  return viagemDto(viagem);
}

// Sem filtro de data, a lista começa hoje e segue em ordem (Manhã → Tarde → Noite). Concluídas e
// canceladas são histórico: vêm todas, da mais recente para a mais antiga.
export async function listarViagens({ pagina, limite, data, ...filtros }: z.infer<typeof listarViagensSchema>, agora = new Date()) {
  const historico = filtros.status === "CONCLUIDA" || filtros.status === "CANCELADA";
  const hoje = new Date(`${agora.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" })}T00:00:00.000Z`);
  const ordem = historico ? "desc" as const : "asc" as const;
  const viagens = await prisma.viagem.findMany({
    where: { ...filtros, data: data ? new Date(data) : historico ? undefined : { gte: hoje } },
    skip: (pagina - 1) * limite, take: limite + 1,
    orderBy: [{ data: ordem }, { turno: ordem }, { id: "asc" }], select: viagemSelect,
  });
  return { dados: viagens.slice(0, limite).map(viagemDto), meta: { pagina, limite, temProxima: viagens.length > limite } };
}

export function editarRascunho(id: string, dados: z.infer<typeof editarViagemRascunhoSchema>, operadorId: string) {
  return transacao(async (tx) => {
    const atual = await tx.viagem.findUnique({ where: { id }, select: viagemSelect });
    if (!atual) throw new HttpError(404, "Viagem não encontrada");
    if (atual.status !== "RASCUNHO" || atual.trechos.some((t) => t.status !== "RASCUNHO")) {
      throw new HttpError(409, "Somente rascunhos podem ser editados por esta rota");
    }
    if (atual.trechos.length !== 2) throw new HttpError(409, "A viagem precisa ter os dois trechos cadastrados");
    const participacoes = await tx.participacaoTrecho.count({ where: { trecho: { viagemId: id } } });
    if (participacoes > 0) throw new HttpError(409, "Rascunho com participações exige análise antes de alteração");
    const rota = await consultarRota(tx, dados.rotaId);
    const trechos = dadosTrechos(dados, rota.pontos, rota.pontosVolta);
    for (const trecho of trechos) {
      const anterior = atual.trechos.find((t) => t.sentido === trecho.sentido)!;
      await tx.paradaTrecho.deleteMany({ where: { trechoId: anterior.id } });
      await tx.trechoViagem.update({
        where: { id: anterior.id }, data: {
          ...trecho,
          alteracoes: { create: {
            motivo: dados.motivo, realizadaPorId: operadorId,
            dadosAnteriores: JSON.parse(JSON.stringify({ data: atual.data, turno: atual.turno, rotaId: atual.rotaId, trecho: anterior })),
            dadosNovos: JSON.parse(JSON.stringify({ data: dados.data, turno: dados.turno, rotaId: dados.rotaId, trecho })),
          } },
        },
      });
    }
    return viagemDto(await tx.viagem.update({
      where: { id }, data: { data: new Date(dados.data), turno: dados.turno, rotaId: dados.rotaId, nomeRota: rota.nome, revisaoRotaPendente: false },
      select: viagemSelect,
    }));
  });
}
