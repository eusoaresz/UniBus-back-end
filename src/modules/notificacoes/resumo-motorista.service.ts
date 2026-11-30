import { createHash } from "node:crypto";
import type { AlocacaoVeiculo, Prisma } from "../../../generated/prisma";
import { HttpError } from "../../shared/errors/http-error";
import { preferenciasPadrao } from "./notificacoes.schemas";

export function configuracaoResumo() {
  if (process.env.RESUMO_MOTORISTA_EMAIL_ENABLED !== "true" && process.env.WHATSAPP_ENABLED !== "true") return null;
  let url: URL;
  try { url = new URL(process.env.MOTORISTA_PAINEL_URL ?? ""); }
  catch { throw new HttpError(503, "Configure a URL do painel do motorista"); }
  if (url.username || url.password || (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) {
    throw new HttpError(503, "URL do painel do motorista inválida");
  }
  return url;
}

export async function obterResumo(tx: Prisma.TransactionClient, trechoId: string, alocacao: AlocacaoVeiculo, agora = new Date()) {
  const t = await tx.trechoViagem.findUnique({ where: { id: trechoId }, select: {
    id: true, status: true, sentido: true, saidaPrevistaEm: true, chegadaPrevistaEm: true, limiteConfirmacaoEm: true, inscricoesSuspensas: true, iniciadoEm: true, motivoCancelamento: true,
    capacidade: true, capacidadeExtra: true, viagem: { select: { nomeRota: true } },
    motorista: { select: { id: true, usuario: { select: { id: true, nome: true, email: true, perfil: true, status: true, bloqueioDisciplinarAte: true, preferenciasNotificacao: true } } } },
    motoristaExtra: { select: { id: true, usuario: { select: { id: true, nome: true, email: true, perfil: true, status: true, bloqueioDisciplinarAte: true, preferenciasNotificacao: true } } } },
    veiculo: { select: { id: true, identificacao: true, capacidade: true } }, veiculoExtra: { select: { id: true, identificacao: true, capacidade: true } },
    paradas: { where: { ativa: true }, orderBy: { ordem: "asc" }, select: { id: true, nome: true, cidade: true, ordem: true } },
    participacoes: { where: { status: "CONFIRMADA", alocacao }, orderBy: [{ ordemFila: "asc" }, { id: "asc" }],
      select: { id: true, origemId: true, destinoId: true, embarques: { where: { status: "REGISTRADO" }, select: { id: true }, take: 1 }, estudante: { select: { usuario: { select: { nome: true } } } } } },
  } });
  if (!t) return null;
  const motorista = alocacao === "VEICULO" ? t.motorista : t.motoristaExtra;
  const veiculo = alocacao === "VEICULO" ? t.veiculo : t.veiculoExtra;
  const capacidade = alocacao === "VEICULO" ? t.capacidade : t.capacidadeExtra;
  if (!motorista || !veiculo || capacidade === null) return null;
  const confirmacoesEncerradas = t.status !== "ABERTO" || t.inscricoesSuspensas || agora > t.limiteConfirmacaoEm;
  const dados = {
    trechoId: t.id, alocacao, motoristaId: motorista.id, usuarioId: motorista.usuario.id, email: motorista.usuario.email,
    status: t.status, sentido: t.sentido, saida: t.saidaPrevistaEm.toISOString(), rota: t.viagem.nomeRota,
    veiculoId: veiculo.id, veiculo: veiculo.identificacao, capacidade, capacidadeVeiculo: veiculo.capacidade,
    chegada: t.chegadaPrevistaEm.toISOString(), limiteConfirmacao: t.limiteConfirmacaoEm.toISOString(), confirmacoesEncerradas,
    cancelamento: t.motivoCancelamento,
    paradas: t.paradas.map((parada, indice) => {
      const embarquesPrevistos = t.participacoes.filter(p => p.origemId === parada.id).length;
      const desembarquesPrevistos = t.participacoes.filter(p => p.destinoId === parada.id).length;
      const extremidade = indice === 0 || indice === t.paradas.length - 1;
      return { ...parada, embarquesPrevistos, desembarquesPrevistos, extremidade,
        podeDispensar: ["ABERTO", "FECHADO", "EM_ANDAMENTO"].includes(t.status) && confirmacoesEncerradas && !extremidade && !embarquesPrevistos && !desembarquesPrevistos };
    }),
    passageiros: t.participacoes.map(p => ({ id: p.id, origemId: p.origemId, destinoId: p.destinoId, embarcado: p.embarques.length > 0, nome: p.estudante.usuario.nome })),
  };
  return { dados, motorista: motorista.usuario, iniciado: Boolean(t.iniciadoEm),
    hash: createHash("sha256").update(JSON.stringify(dados)).digest("hex") };
}
export type Resumo = NonNullable<Awaited<ReturnType<typeof obterResumo>>>;

export function podeReceber(resumo: Resumo, agora: Date, canal: "EMAIL" | "WHATSAPP" = "EMAIL") {
  const u = resumo.motorista, pref = u.preferenciasNotificacao ?? preferenciasPadrao;
  return u.perfil === "MOTORISTA" && u.status === "ATIVA" && (!u.bloqueioDisciplinarAte || u.bloqueioDisciplinarAte <= agora) &&
    pref.ativadas && pref.operacao && (canal === "EMAIL" ? pref.resumoMotoristaEmail : Boolean("whatsappAtivado" in pref && pref.whatsappAtivado));
}
export function dentroDoPrazo(resumo: Resumo, agora: Date) {
  return !resumo.iniciado && ["ABERTO", "FECHADO", "CANCELADO"].includes(resumo.dados.status) && new Date(resumo.dados.saida) > agora;
}
const escapar = (texto: string) => texto.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
export function formatarResumo(resumo: Resumo, agora: Date, painel: URL) {
  const d = resumo.dados;
  const data = new Date(d.saida);
  const dia = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short" }).format(data);
  const hora = (valor: Date) => new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" }).format(valor);
  const link = new URL(painel); link.searchParams.set("trechoId", d.trechoId); link.searchParams.set("alocacao", d.alocacao);
  const cancelada = d.status === "CANCELADO";
  const rota = d.paradas.length ? `${d.paradas[0].cidade} → ${d.paradas[d.paradas.length - 1].cidade}` : d.rota;
  const linhas = [cancelada ? "🚌 UniBus — Viagem cancelada" : "🚌 UniBus — Resumo da viagem", "", rota,
    `Data: ${dia}`, `Saída: ${hora(data)}`, `Chegada prevista: ${hora(new Date(d.chegada))}`, `Sentido: ${d.sentido}`, `Veículo: ${d.veiculo}`, ""];
  if (cancelada) linhas.push(`Cancelamento: ${d.cancelamento ?? "Viagem cancelada pelo operador"}`);
  else {
    linhas.push(`Capacidade: ${d.capacidade} passageiros`, `Confirmados: ${d.passageiros.length}`,
      `Vagas disponíveis: ${Math.max(0, d.capacidade - d.passageiros.length)}`);
    if (d.passageiros.length > d.capacidade || d.capacidade > d.capacidadeVeiculo) linhas.push("Atenção: a alocação precisa ser revisada pelo operador.");
    linhas.push(`Embarcados: ${d.passageiros.filter(p => p.embarcado).length}`, "", "Movimentação prevista por parada:");
    for (const parada of d.paradas) linhas.push(`${parada.nome}: ${parada.embarquesPrevistos} embarque(s), ${parada.desembarquesPrevistos} desembarque(s)${parada.podeDispensar ? " — dispensável neste instante" : ""}`);
    linhas.push("Consulte novamente o painel antes de dispensar uma parada; alterações do operador podem mudar a demanda.");
    linhas.push("", "Passageiros por embarque:");
    for (const parada of d.paradas) {
      const passageiros = d.passageiros.filter(p => p.origemId === parada.id);
      if (!passageiros.length) continue;
      linhas.push("", `📍 ${parada.nome} — ${passageiros.length} passageiro(s)`, ...passageiros.map((p, i) => `${i + 1}. ${p.nome}`));
    }
    if (!d.passageiros.length) linhas.push("Nenhum passageiro confirmado para este veículo.");
    if (d.passageiros.some(p => !d.paradas.some(parada => parada.id === p.origemId))) linhas.push("Há embarques que precisam de revisão no painel.");
  }
  linhas.push("", `Atualizado em ${new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short" }).format(agora)} às ${hora(agora)}.`,
    "", "Consulte a lista atualizada no painel (login obrigatório):", link.toString());
  const texto = linhas.join("\n");
  const assunto = `UniBus — ${cancelada ? "Cancelamento" : "Resumo"} — ${rota} — ${dia} às ${hora(data)}`.replace(/[\r\n]/g, " ");
  return { assunto, texto, html: `<div style="font-family:Arial,sans-serif;white-space:pre-wrap">${escapar(texto)}</div>` };
}

export async function consultarResumo(tx: Prisma.TransactionClient, trechoId: string, alocacao: AlocacaoVeiculo, ator: { id: string; perfil: string }, agora = new Date()) {
  const resumo = await obterResumo(tx, trechoId, alocacao, agora);
  if (!resumo) throw new HttpError(404, "Atendimento com motorista e veículo não encontrado");
  if (ator.perfil !== "OPERADOR" && (ator.perfil !== "MOTORISTA" || resumo.dados.usuarioId !== ator.id)) throw new HttpError(403, "Sem permissão para consultar este resumo");
  const painel = configuracaoResumo();
  if (!painel) throw new HttpError(503, "Resumo ainda não habilitado");
  const { assunto, texto } = formatarResumo(resumo, agora, painel);
  return { assunto, texto };
}
