BEGIN;
ALTER TABLE "PreferenciasNotificacao" ADD COLUMN "resumoMotoristaEmail" BOOLEAN NOT NULL DEFAULT true;
CREATE TABLE "ResumoMotorista" (
  "id" UUID NOT NULL PRIMARY KEY,
  "trechoId" UUID NOT NULL,
  "alocacao" "AlocacaoVeiculo" NOT NULL,
  "hashObservado" VARCHAR(64) NOT NULL,
  "hashAgendado" VARCHAR(64),
  "alteradoEm" TIMESTAMPTZ(3) NOT NULL,
  "sequencia" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "ResumoMotorista_trechoId_fkey" FOREIGN KEY ("trechoId") REFERENCES "TrechoViagem"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ResumoMotorista_trechoId_alocacao_key" ON "ResumoMotorista"("trechoId", "alocacao");
COMMIT;
