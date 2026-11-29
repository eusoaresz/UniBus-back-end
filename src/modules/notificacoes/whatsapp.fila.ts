import { prisma } from "../../../lib/prisma";
import { executarTransacao } from "../carteira/carteira.financeiro";
import { configuracaoWhatsApp, enviarWhatsApp, numeroWhatsApp } from "./whatsapp";
import { configuracaoResumo, dentroDoPrazo, obterResumo, podeReceber } from "./resumo-motorista.service";

export async function processarWhatsApp(agora = new Date(), enviar = enviarWhatsApp) {
  const config = configuracaoWhatsApp();
  if (!config) return;
  // Resultado incerto não é reenviado: a Meta não fornece idempotência de envio neste fluxo.
  await prisma.entregaNotificacao.updateMany({ where: { canal: "WHATSAPP", status: "PROCESSANDO", processandoDesdeEm: { lt: new Date(agora.getTime() - 60000) } },
    data: { status: "FALHOU", ultimoErro: "RESULTADO_INCERTO_SEM_REENVIO", processandoDesdeEm: null } });
  const lote = await prisma.entregaNotificacao.findMany({ where: { canal: "WHATSAPP", status: "PENDENTE", tentativas: 0, agendadaPara: { lte: agora } },
    take: 20, orderBy: [{ agendadaPara: "asc" }, { id: "asc" }], select: { id: true } });
  const inicio = Date.now();
  for (const item of lote) {
    const atual = new Date(agora.getTime() + Date.now() - inicio);
    const entrega = await executarTransacao(prisma, async tx => {
      const n = await tx.entregaNotificacao.findUniqueOrThrow({ where: { id: item.id }, include: { notificacao: { include: { aviso: true, usuario: { include: { preferenciasNotificacao: true, estudante: true } } } } } });
      if (n.status !== "PENDENTE" || n.tentativas) return null;
      const evento = n.notificacao, u = evento.usuario, p = u.preferenciasNotificacao, a = evento.aviso;
      const permitido = config.permitidos.includes(n.destino) && p?.whatsappAtivado && p.whatsappNumero === n.destino &&
        numeroWhatsApp(u.telefone) === n.destino && p.whatsappAutorizadoEm && evento.criadoEm >= p.whatsappAutorizadoEm &&
        p.whatsappMensagemEm && atual.getTime() - p.whatsappMensagemEm.getTime() < 24 * 3600000 - 30000 &&
        p.ativadas && u.perfil === "MOTORISTA" && u.status === "ATIVA" && (!u.bloqueioDisciplinarAte || u.bloqueioDisciplinarAte <= atual) &&
        u.estudante?.statusCadastro !== "ENCERRADO" && evento.alertaHabilitado && !evento.lidaEm &&
        atual.getTime() - evento.criadoEm.getTime() < 15 * 60000;
      let texto: string | null = null;
      if (permitido && evento.tipo === "AVISO" && p.avisosOperador && a?.ativo && p.whatsappAutorizadoEm && a.publicadoEm >= p.whatsappAutorizadoEm && a.publicadoEm <= atual && (!a.expiraEm || a.expiraEm > atual) && (!a.publicoPerfil || a.publicoPerfil === u.perfil)) {
        texto = `UniBus — ${a.titulo}\n\n${a.mensagem}\n\nEnvie SAIR para desativar estes avisos de teste.`;
      }
      if (permitido && evento.tipo === "RESUMO_MOTORISTA" && p.operacao) {
        const dados = evento.dados as { trechoId?: string; alocacao?: string; hash?: string } | null;
        const resumo = dados?.trechoId && (dados.alocacao === "VEICULO" || dados.alocacao === "EXTRA") ? await obterResumo(tx, dados.trechoId, dados.alocacao, atual) : null;
        const painel = configuracaoResumo();
        if (resumo && painel && resumo.hash === dados?.hash && resumo.dados.usuarioId === u.id && dentroDoPrazo(resumo, atual) && resumo.dados.confirmacoesEncerradas && podeReceber(resumo, atual, "WHATSAPP")) {
          const d = resumo.dados, link = new URL(painel);
          link.searchParams.set("trechoId", d.trechoId); link.searchParams.set("alocacao", d.alocacao);
          const saida = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }).format(new Date(d.saida));
          const paradas = d.paradas.map(p => `${p.nome}: ${p.embarquesPrevistos} embarque(s), ${p.desembarquesPrevistos} desembarque(s)${p.podeDispensar ? " — dispensável neste instante" : ""}`).join("\n");
          const corpo = d.status === "CANCELADO" ? "Atendimento cancelado. Consulte o painel." :
            `Confirmados: ${d.passageiros.length}; embarcados: ${d.passageiros.filter(p => p.embarcado).length}; vagas: ${Math.max(0, d.capacidade - d.passageiros.length)}.\n${paradas}`;
          const rodape = `\nConsulte o painel antes de dispensar paradas; os dados podem mudar.\n${link}\nEnvie SAIR para desativar.`;
          const cabecalho = `UniBus — Resumo\n${d.rota}\n${d.veiculo} (${d.alocacao})\nSaída: ${saida}\n`;
          texto = cabecalho + (cabecalho.length + corpo.length + rodape.length <= 4096 ? corpo : "Resumo extenso: consulte todas as paradas no painel.") + rodape;
        }
      }
      if (!texto || texto.length > 4096) {
        await tx.entregaNotificacao.update({ where: { id: n.id }, data: { status: "CANCELADA", ultimoErro: "ENVIO_NAO_ELEGIVEL" } });
        return null;
      }
      const dia = atual.toISOString().slice(0, 10);
      const limite = await tx.limiteWhatsApp.upsert({ where: { dia }, create: { dia }, update: {} });
      if (limite.quantidade >= 20) {
        await tx.entregaNotificacao.update({ where: { id: n.id }, data: { status: "CANCELADA", ultimoErro: "LIMITE_DIARIO_TESTE" } });
        return null;
      }
      await tx.limiteWhatsApp.update({ where: { dia }, data: { quantidade: { increment: 1 } } });
      await tx.entregaNotificacao.update({ where: { id: n.id }, data: { status: "PROCESSANDO", tentativas: 1, processandoDesdeEm: atual } });
      return { id: n.id, destino: n.destino, texto };
    });
    if (!entrega) continue;
    try {
      const id = await enviar(entrega.destino, entrega.texto, entrega.id);
      await prisma.entregaNotificacao.updateMany({ where: { id: entrega.id, status: "PROCESSANDO" }, data: { status: "ENVIADA", statusProvedor: "sent", identificadorProvedor: id, enviadaEm: new Date(), processandoDesdeEm: null } });
    } catch {
      await prisma.entregaNotificacao.updateMany({ where: { id: entrega.id, status: "PROCESSANDO" }, data: { status: "FALHOU", ultimoErro: "RESULTADO_INCERTO_SEM_REENVIO", processandoDesdeEm: null } });
    }
  }
}
export function iniciarWhatsApp() {
  let executando = false;
  const executar = async () => {
    if (executando) return;
    executando = true;
    try { await processarWhatsApp(); } catch { console.error("Falha no processamento WhatsApp de teste"); }
    finally { executando = false; }
  };
  void executar();
  setInterval(() => void executar(), 30000).unref();
}
