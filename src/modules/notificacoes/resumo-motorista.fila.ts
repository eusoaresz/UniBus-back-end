import { enfileirarWhatsApp } from "./whatsapp";
import type { AlocacaoVeiculo, Prisma } from "../../../generated/prisma";
import { prisma } from "../../../lib/prisma";
import { transporter, mailFrom } from "../../../lib/mailer";
import { executarTransacao } from "../carteira/carteira.financeiro";
import { configuracaoResumo, dentroDoPrazo, formatarResumo, obterResumo, podeReceber } from "./resumo-motorista.service";

const MINUTO = 60000;
export async function agendarResumosMotorista(agora = new Date()) {
  if (!configuracaoResumo()) return;
  let cursor: string | undefined;
  do {
    const trechos = await prisma.trechoViagem.findMany({ where: { iniciadoEm: null, saidaPrevistaEm: { gt: agora },
      status: { in: ["ABERTO", "FECHADO", "CANCELADO"] }, OR: [
        { status: { in: ["ABERTO", "FECHADO"] }, OR: [{ limiteConfirmacaoEm: { lt: agora } }, { inscricoesSuspensas: true }, { status: "FECHADO" }] },
        { resumosMotorista: { some: {} } },
      ] }, orderBy: { id: "asc" }, take: 100, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}), select: { id: true } });
    for (const t of trechos) for (const alocacao of ["VEICULO", "EXTRA"] as const) await executarTransacao(prisma, async tx => {
      const resumo = await obterResumo(tx, t.id, alocacao, agora);
      if (!resumo || !dentroDoPrazo(resumo, agora) || !resumo.dados.confirmacoesEncerradas) return;
      let estado = await tx.resumoMotorista.findUnique({ where: { trechoId_alocacao: { trechoId: t.id, alocacao } } });
      if (!estado) {
        if (resumo.dados.status === "CANCELADO") return;
        estado = await tx.resumoMotorista.create({ data: { trechoId: t.id, alocacao, hashObservado: resumo.hash, alteradoEm: agora } });
      } else if (estado.hashObservado !== resumo.hash) {
        estado = await tx.resumoMotorista.update({ where: { id: estado.id }, data: { hashObservado: resumo.hash,
          alteradoEm: estado.hashObservado === estado.hashAgendado ? agora : estado.alteradoEm } });
      }
      if (estado.hashAgendado === resumo.hash) return;
      if (estado.hashAgendado && resumo.dados.status !== "CANCELADO" && agora.getTime() - estado.alteradoEm.getTime() < 5 * MINUTO) return;
      const sequencia = estado.sequencia + 1;
      const emailHabilitado = process.env.RESUMO_MOTORISTA_EMAIL_ENABLED === "true" && podeReceber(resumo, agora);
      const alertaHabilitado = emailHabilitado || (process.env.WHATSAPP_ENABLED === "true" && podeReceber(resumo, agora, "WHATSAPP"));
      const chave = `resumo-motorista:${estado.id}:${sequencia}`;
      const dados: Prisma.InputJsonObject = { trechoId: t.id, alocacao, hash: resumo.hash };
      const notificacao = await tx.notificacao.create({ data: { usuarioId: resumo.dados.usuarioId, chaveDeduplicacao: chave,
        tipo: "RESUMO_MOTORISTA", tema: "OPERACAO", alertaHabilitado, titulo: resumo.dados.status === "CANCELADO" ? "Viagem cancelada" : "Resumo da sua viagem",
        mensagem: "Consulte a situação atualizada do atendimento no painel do motorista.", dados } });
      if (emailHabilitado) await tx.entregaNotificacao.create({ data: { notificacaoId: notificacao.id, canal: "EMAIL", destino: resumo.dados.email,
        chaveDeduplicacao: `email:${chave}`, agendadaPara: agora } });
      await enfileirarWhatsApp(tx, notificacao.id);
      await tx.resumoMotorista.update({ where: { id: estado.id }, data: { hashAgendado: resumo.hash, sequencia } });
    });
    cursor = trechos.length === 100 ? trechos[trechos.length - 1].id : undefined;
  } while (cursor);
}

type EmailResumo = { to: string; subject: string; text: string; html: string; messageId: string };
export async function enviarEmailResumo(email: EmailResumo) {
  const resultado = await transporter.sendMail({ from: mailFrom, ...email });
  if (!resultado.accepted?.length) throw new Error("SMTP não aceitou o destinatário");
}
export async function processarEmailsMotorista(agora = new Date(), enviar = enviarEmailResumo) {
  if (process.env.RESUMO_MOTORISTA_EMAIL_ENABLED !== "true") return;
  const painel = configuracaoResumo();
  if (!painel) return;
  const inicio = Date.now();
  const instante = () => new Date(agora.getTime() + Date.now() - inicio);
  const elegiveis = { canal: "EMAIL" as const, notificacao: { tipo: "RESUMO_MOTORISTA" }, tentativas: { lt: 5 }, agendadaPara: { lte: agora }, OR: [
    { status: "PENDENTE" as const }, { status: "FALHOU" as const, proximaTentativaEm: { lte: agora } },
    { status: "PROCESSANDO" as const, processandoDesdeEm: { lt: new Date(agora.getTime() - 5 * MINUTO) } },
  ] };
  await prisma.entregaNotificacao.updateMany({ where: { canal: "EMAIL", notificacao: { tipo: "RESUMO_MOTORISTA" },
    status: "PROCESSANDO", tentativas: { gte: 5 }, processandoDesdeEm: { lt: new Date(agora.getTime() - 5 * MINUTO) } },
    data: { status: "FALHOU", processandoDesdeEm: null, proximaTentativaEm: null, ultimoErro: "LIMITE_TENTATIVAS" } });
  const lote = await prisma.entregaNotificacao.findMany({ where: elegiveis, take: 50, orderBy: [{ agendadaPara: "asc" }, { id: "asc" }], select: { id: true } });
  for (const item of lote) {
    const reservadoEm = instante();
    const reserva = await prisma.entregaNotificacao.updateMany({ where: { id: item.id, ...elegiveis },
      data: { status: "PROCESSANDO", processandoDesdeEm: reservadoEm, tentativas: { increment: 1 }, proximaTentativaEm: null } });
    if (!reserva.count) continue;
    const entrega = await prisma.entregaNotificacao.findUniqueOrThrow({ where: { id: item.id }, include: { notificacao: true } });
    const trava = { id: item.id, status: "PROCESSANDO" as const, processandoDesdeEm: reservadoEm, tentativas: entrega.tentativas };
    if (entrega.status !== "PROCESSANDO" || entrega.processandoDesdeEm?.getTime() !== reservadoEm.getTime()) continue;
    try {
      const dados = entrega.notificacao.dados as { trechoId?: string; alocacao?: string; hash?: string } | null;
      const atual = instante();
      const resumo = dados?.trechoId && ["VEICULO", "EXTRA"].includes(dados.alocacao ?? "")
        ? await obterResumo(prisma, dados.trechoId, dados.alocacao as AlocacaoVeiculo, atual) : null;
      if (!resumo || !dentroDoPrazo(resumo, atual) || !resumo.dados.confirmacoesEncerradas || !podeReceber(resumo, atual) || !entrega.notificacao.alertaHabilitado ||
        resumo.hash !== dados?.hash || resumo.dados.usuarioId !== entrega.notificacao.usuarioId || resumo.dados.email !== entrega.destino ||
        atual.getTime() - entrega.notificacao.criadoEm.getTime() > 15 * MINUTO) {
        await prisma.entregaNotificacao.updateMany({ where: trava, data: { status: "CANCELADA", processandoDesdeEm: null, ultimoErro: "RESUMO_DESATUALIZADO_OU_DESABILITADO" } });
        continue;
      }
      const email = formatarResumo(resumo, atual, painel);
      await enviar({ to: entrega.destino, subject: email.assunto, text: email.texto, html: email.html, messageId: `<resumo-${entrega.id}@unibus.invalid>` });
      await prisma.entregaNotificacao.updateMany({ where: trava, data: { status: "ENVIADA", enviadaEm: instante(), processandoDesdeEm: null, ultimoErro: null } });
    } catch {
      await prisma.entregaNotificacao.updateMany({ where: trava, data: { status: "FALHOU", processandoDesdeEm: null, ultimoErro: "FALHA_ENVIO_RESUMO",
        proximaTentativaEm: entrega.tentativas < 5 ? new Date(instante().getTime() + MINUTO * 2 ** (entrega.tentativas - 1)) : null } });
    }
  }
}
