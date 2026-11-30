import { inscreverWhatsApp } from "./whatsapp";
import { Router } from "express";
import { verificarToken, exigirOperador } from "../../shared/middlewares/auth";
import * as controller from "./notificacoes.controller";
import type { ReqUsuario } from "../../shared/middlewares/auth";
import * as webPush from "./dispositivos";
import { inscricaoWebSchema } from "./envio";
import { idSchema } from "./notificacoes.schemas";
import { z } from "zod";
import { prisma } from "../../../lib/prisma";
import { consultarResumo, configuracaoResumo } from "./resumo-motorista.service";
import { HttpError } from "../../shared/errors/http-error";
import { executarResumosMotorista } from "../../jobs/resumo-motorista.job";
import { limitarTentativas } from "../../shared/middlewares/rate-limit";

const router = Router();
router.use(verificarToken);
router.get("/whatsapp/inscricao", async (req: ReqUsuario, res) => {
  const p = await prisma.preferenciasNotificacao.findUnique({ where: { usuarioId: req.usuarioId! },
    select: { whatsappAtivado: true, whatsappAutorizadoEm: true, whatsappMensagemEm: true } });
  res.json({ ativado: p?.whatsappAtivado ?? false, autorizadoEm: p?.whatsappAutorizadoEm ?? null,
    janelaAberta: Boolean(p?.whatsappAtivado && p.whatsappMensagemEm && Date.now() - p.whatsappMensagemEm.getTime() < 24 * 3600000 - 30000) });
});
router.post("/whatsapp/inscricao", limitarTentativas(5), async (req: ReqUsuario, res) => {
  const { aceitar } = z.strictObject({ aceitar: z.boolean() }).parse(req.body);
  res.json(await inscreverWhatsApp(req.usuarioId!, aceitar));
});
router.get("/resumos-motorista/:id", async (req: ReqUsuario, res) => {
  const { alocacao } = z.strictObject({ alocacao: z.enum(["VEICULO", "EXTRA"]).default("VEICULO") }).parse(req.query);
  res.json(await consultarResumo(prisma, idSchema.parse(req.params.id), alocacao, { id: req.usuarioId!, perfil: req.usuarioPerfil! }));
});
router.post("/resumos-motorista/processar", exigirOperador, limitarTentativas(5), async (_req, res) => {
  if (!configuracaoResumo()) throw new HttpError(503, "Resumo por e-mail ainda não habilitado");
  await executarResumosMotorista();
  res.status(202).json({ mensagem: "Ciclo solicitado; consulte o histórico de entregas e o Mailtrap" });
});
router.get("/push/configuracao", (_req, res) => res.json(webPush.configuracaoPublica()));
router.get("/push/inscricoes", async (req: ReqUsuario, res) => res.json(await webPush.listarNavegadores(req.usuarioId!)));
router.post("/push/inscricoes", async (req: ReqUsuario, res) => res.status(200).json(
  await webPush.registrarNavegador(req.usuarioId!, req.tokenHash!, inscricaoWebSchema.parse(req.body))));
router.delete("/push/inscricoes/:id", async (req: ReqUsuario, res) => res.json(
  await webPush.removerNavegador(req.usuarioId!, idSchema.parse(req.params.id))));
router.get("/preferencias", controller.preferencias);
router.patch("/preferencias", controller.atualizarPreferencias);
router.get("/alertas", controller.alertas);
router.get("/nao-lidas", controller.naoLidas);
router.get("/", controller.historico);
router.patch("/:id/lida", controller.ler);
export default router;
