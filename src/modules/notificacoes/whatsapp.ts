import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { Prisma } from "../../../generated/prisma";
import { prisma } from "../../../lib/prisma";
import { executarTransacao } from "../carteira/carteira.financeiro";
import { HttpError } from "../../shared/errors/http-error";

const telefone = z.string().regex(/^[1-9]\d{9,14}$/);
export function numeroWhatsApp(valor: string) {
  const numero = valor.replace(/\D/g, "");
  return telefone.safeParse(numero.length === 10 || numero.length === 11 ? `55${numero}` : numero).data ?? null;
}
export function configuracaoWhatsApp() {
  if (process.env.WHATSAPP_ENABLED !== "true") return null;
  const e = process.env;
  if (e.WHATSAPP_AMBIENTE !== "teste" || e.WHATSAPP_NUMERO_TESTE_CONFIRMADO !== "true")
    throw new HttpError(503, "WhatsApp exige número de teste conferido no painel Meta");
  const remetente = e.WHATSAPP_NUMERO_ID ?? "", conta = e.WHATSAPP_CONTA_ID ?? "";
  const versao = e.WHATSAPP_VERSAO ?? "";
  const permitidos = (e.WHATSAPP_DESTINATARIOS ?? "").split(",").map(v => v.trim()).filter(Boolean);
  if (!/^\d+$/.test(remetente) || !/^\d+$/.test(conta) || !/^v\d+\.0$/.test(versao) ||
    !e.WHATSAPP_TOKEN || !e.WHATSAPP_SEGREDO || !e.WHATSAPP_VERIFICACAO ||
    !permitidos.length || permitidos.length > 5 || permitidos.some(n => !telefone.safeParse(n).success))
    throw new HttpError(503, "Configuração WhatsApp de teste incompleta");
  return { remetente, conta, versao, permitidos, token: e.WHATSAPP_TOKEN, segredo: e.WHATSAPP_SEGREDO, verificacao: e.WHATSAPP_VERIFICACAO };
}
export function desafioWhatsApp(query: unknown) {
  const c = configuracaoWhatsApp();
  if (!c) throw new HttpError(503, "WhatsApp desativado");
  const q = z.object({ "hub.mode": z.literal("subscribe"), "hub.verify_token": z.string(), "hub.challenge": z.string().max(512) }).parse(query);
  if (q["hub.verify_token"] !== c.verificacao) throw new HttpError(403, "Verificação inválida");
  return q["hub.challenge"];
}
export async function inscreverWhatsApp(usuarioId: string, aceitar: boolean) {
  if (!aceitar) {
    await executarTransacao(prisma, async tx => {
      await tx.preferenciasNotificacao.updateMany({ where: { usuarioId }, data: { whatsappAtivado: false, whatsappMensagemEm: null } });
      await tx.entregaNotificacao.updateMany({ where: { canal: "WHATSAPP", notificacao: { usuarioId }, status: "PENDENTE" }, data: { status: "CANCELADA" } });
    });
    return { ativado: false };
  }
  const c = configuracaoWhatsApp();
  if (!c) throw new HttpError(503, "WhatsApp desativado");
  return executarTransacao(prisma, async tx => {
    const u = await tx.usuario.findUniqueOrThrow({ where: { id: usuarioId } });
    const numero = numeroWhatsApp(u.telefone);
    if (u.perfil !== "MOTORISTA") throw new HttpError(403, "Teste disponível somente para motoristas");
    if (!numero || !c.permitidos.includes(numero)) throw new HttpError(403, "Telefone não autorizado para teste");
    const anterior = await tx.preferenciasNotificacao.findUnique({ where: { usuarioId } });
    if (!anterior?.whatsappAtivado || anterior.whatsappNumero !== numero) {
      await tx.preferenciasNotificacao.upsert({ where: { usuarioId }, create: { usuarioId, whatsappAtivado: true, whatsappNumero: numero, whatsappAutorizadoEm: new Date() },
        update: { whatsappAtivado: true, whatsappNumero: numero, whatsappAutorizadoEm: new Date(), whatsappMensagemEm: null } });
    }
    return { ativado: true, instrucao: "Envie uma mensagem do seu WhatsApp ao número de teste para abrir a janela de envio. Envie SAIR para desativar." };
  });
}
export async function enfileirarWhatsApp(tx: Prisma.TransactionClient, notificacaoId: string) {
  let c: ReturnType<typeof configuracaoWhatsApp>;
  try { c = configuracaoWhatsApp(); } catch { return; }
  if (!c) return;
  const n = await tx.notificacao.findUniqueOrThrow({ where: { id: notificacaoId }, include: { usuario: { include: { preferenciasNotificacao: true } } } });
  const p = n.usuario.preferenciasNotificacao;
  if (n.usuario.perfil !== "MOTORISTA" || !n.alertaHabilitado || !["AVISO", "RESUMO_MOTORISTA"].includes(n.tipo) || !p?.whatsappAtivado || !p.whatsappNumero ||
    !p.whatsappAutorizadoEm || n.criadoEm < p.whatsappAutorizadoEm || !p.whatsappMensagemEm ||
    Date.now() - p.whatsappMensagemEm.getTime() >= 24 * 3600000 || !c.permitidos.includes(p.whatsappNumero)) return;
  await tx.entregaNotificacao.createMany({ skipDuplicates: true, data: [{ canal: "WHATSAPP", destino: p.whatsappNumero,
    notificacaoId, chaveDeduplicacao: `whatsapp:${notificacaoId}` }] });
}
const mensagemSchema = z.object({ from: z.string().optional(), timestamp: z.string(), type: z.string(), text: z.object({ body: z.string() }).optional() });
const statusSchema = z.object({ id: z.string(), status: z.enum(["sent", "delivered", "read", "failed"]), recipient_id: z.string(), biz_opaque_callback_data: z.string().optional() });
const eventoSchema = z.object({ object: z.literal("whatsapp_business_account"), entry: z.array(z.object({ id: z.string(), changes: z.array(z.object({ field: z.string(), value: z.object({
  metadata: z.object({ phone_number_id: z.string() }).optional(), messages: z.array(mensagemSchema).optional(), statuses: z.array(statusSchema).optional(),
}) })) })) });
export async function receberWhatsApp(corpo: Buffer, assinatura: string | undefined, agora = new Date()) {
  const c = configuracaoWhatsApp();
  if (!c) throw new HttpError(503, "WhatsApp desativado");
  if (!Buffer.isBuffer(corpo) || !/^sha256=[a-f0-9]{64}$/i.test(assinatura ?? "")) throw new HttpError(403, "Assinatura inválida");
  const hash = createHmac("sha256", c.segredo).update(corpo).digest();
  if (!timingSafeEqual(hash, Buffer.from(assinatura!.slice(7), "hex"))) throw new HttpError(403, "Assinatura inválida");
  let json: unknown;
  try { json = JSON.parse(corpo.toString("utf8")); } catch { throw new HttpError(400, "Evento inválido"); }
  const evento = eventoSchema.parse(json);
  for (const entrada of evento.entry) for (const mudanca of entrada.changes) {
    if (entrada.id !== c.conta || mudanca.field !== "messages" || mudanca.value.metadata?.phone_number_id !== c.remetente) continue;
    for (const m of mudanca.value.messages ?? []) {
      if (!m.from || !c.permitidos.includes(m.from) || !/^\d+$/.test(m.timestamp)) continue;
      const recebida = new Date(Number(m.timestamp) * 1000);
      if (!Number.isFinite(recebida.getTime()) || recebida > agora || agora.getTime() - recebida.getTime() >= 24 * 3600000) continue;
      await executarTransacao(prisma, async tx => {
        const p = await tx.preferenciasNotificacao.findUnique({ where: { whatsappNumero: m.from }, include: { usuario: true } });
        if (!p?.whatsappAtivado || !p.whatsappAutorizadoEm || recebida.getTime() + 999 < p.whatsappAutorizadoEm.getTime() ||
          (p.whatsappMensagemEm && recebida < p.whatsappMensagemEm) || numeroWhatsApp(p.usuario.telefone) !== m.from) return;
        const sair = m.type === "text" && ["SAIR", "PARAR", "STOP"].includes(m.text?.body.trim().toUpperCase() ?? "");
        await tx.preferenciasNotificacao.update({ where: { usuarioId: p.usuarioId }, data: { whatsappMensagemEm: recebida, ...(sair ? { whatsappAtivado: false } : {}) } });
        if (sair) await tx.entregaNotificacao.updateMany({ where: { canal: "WHATSAPP", notificacao: { usuarioId: p.usuarioId }, status: "PENDENTE" }, data: { status: "CANCELADA" } });
      });
    }
    for (const s of mudanca.value.statuses ?? []) {
      await executarTransacao(prisma, async tx => {
        const callback = z.uuid().safeParse(s.biz_opaque_callback_data);
        const entrega = await tx.entregaNotificacao.findFirst({ where: { canal: "WHATSAPP", destino: s.recipient_id,
          OR: [{ identificadorProvedor: s.id }, ...(callback.success ? [{ id: callback.data, tentativas: { gt: 0 } }] : [])] } });
        if (!entrega || (entrega.identificadorProvedor && entrega.identificadorProvedor !== s.id)) return;
        const ordem: Record<string, number> = { sent: 1, failed: 2, delivered: 3, read: 4 };
        if ((ordem[entrega.statusProvedor ?? ""] ?? 0) >= ordem[s.status]) return;
        await tx.entregaNotificacao.update({ where: { id: entrega.id }, data: { identificadorProvedor: s.id, statusProvedor: s.status,
          status: s.status === "failed" ? "FALHOU" : "ENVIADA", ...(s.status === "failed" ? { ultimoErro: "FALHA_META" } : { ultimoErro: null, enviadaEm: entrega.enviadaEm ?? agora }), processandoDesdeEm: null } });
      });
    }
  }
  return { recebido: true };
}
export async function enviarWhatsApp(destino: string, texto: string, entregaId: string) {
  const c = configuracaoWhatsApp();
  if (!c || !c.permitidos.includes(destino)) throw new Error("DESTINO_NAO_PERMITIDO");
  if (texto.length > 4096) throw new Error("MENSAGEM_EXCEDE_LIMITE");
  const resposta = await fetch(`https://graph.facebook.com/${c.versao}/${c.remetente}/messages`, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
    headers: { Authorization: `Bearer ${c.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: destino, type: "text",
      text: { preview_url: false, body: texto }, biz_opaque_callback_data: entregaId }),
  });
  if (!resposta.ok) throw new Error("FALHA_META");
  const resultado = z.object({ messages: z.array(z.object({ id: z.string().min(1) })).min(1) }).parse(await resposta.json());
  return resultado.messages[0].id;
}
