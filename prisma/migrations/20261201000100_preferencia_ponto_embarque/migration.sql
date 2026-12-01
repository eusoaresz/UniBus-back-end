-- Ponto de embarque do estudante em Pedro Osório (embarque na ida, desembarque na volta).
ALTER TABLE "Preferencias" ADD COLUMN "pontoEmbarqueId" UUID;

CREATE INDEX "Preferencias_pontoEmbarqueId_idx" ON "Preferencias"("pontoEmbarqueId");

ALTER TABLE "Preferencias" ADD CONSTRAINT "Preferencias_pontoEmbarqueId_fkey" FOREIGN KEY ("pontoEmbarqueId") REFERENCES "PontoParada"("id") ON DELETE SET NULL ON UPDATE CASCADE;
