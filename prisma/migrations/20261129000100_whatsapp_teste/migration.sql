ALTER TABLE "PreferenciasNotificacao" ADD COLUMN "whatsappAtivado" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "whatsappNumero" TEXT, ADD COLUMN "whatsappAutorizadoEm" TIMESTAMPTZ(3), ADD COLUMN "whatsappMensagemEm" TIMESTAMPTZ(3);
CREATE UNIQUE INDEX "PreferenciasNotificacao_whatsappNumero_key" ON "PreferenciasNotificacao"("whatsappNumero");
ALTER TABLE "EntregaNotificacao" ADD COLUMN "statusProvedor" TEXT;
CREATE TABLE "LimiteWhatsApp" ("dia" TEXT NOT NULL PRIMARY KEY, "quantidade" INTEGER NOT NULL DEFAULT 0);
