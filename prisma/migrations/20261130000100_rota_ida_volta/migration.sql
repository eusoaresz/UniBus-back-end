BEGIN;
-- Paradas por sentido: as existentes viram a ida; sem paradas de volta, a volta continua sendo a ida invertida.
ALTER TABLE "RotaParada" ADD COLUMN "sentido" "SentidoTrecho" NOT NULL DEFAULT 'IDA';
DROP INDEX "RotaParada_rotaId_pontoParadaId_key";
DROP INDEX "RotaParada_rotaId_ordem_key";
CREATE UNIQUE INDEX "RotaParada_rotaId_sentido_pontoParadaId_key" ON "RotaParada"("rotaId", "sentido", "pontoParadaId");
CREATE UNIQUE INDEX "RotaParada_rotaId_sentido_ordem_key" ON "RotaParada"("rotaId", "sentido", "ordem");
COMMIT;
