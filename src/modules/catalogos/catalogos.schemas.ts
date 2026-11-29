import { z } from "zod";
export { listarEnsinoSchema as listarCatalogosSchema, paginacaoEnsinoSchema as paginacaoCatalogosSchema, statusEnsinoSchema as statusCatalogoSchema } from "../ensino/ensino.schemas";
const nome = z.string().trim().min(2).max(150);
const motivo = z.string().trim().min(3).max(1000);
export const cidadeSchema = z.strictObject({ nome });
export const editarCidadeSchema = cidadeSchema.extend({ motivo });
const listaPontos = z.array(z.uuid()).min(2).max(100).refine(ids => new Set(ids).size === ids.length, "Não repita pontos na rota");
// pontoIdsVolta: paradas da volta, em ordem (do destino até Pedro Osório). Ausente ou null = volta é a ida invertida.
export const rotaSchema = z.strictObject({ nome, descricao: z.string().trim().min(2).max(1000).nullable().optional(),
  pontoIds: listaPontos, pontoIdsVolta: listaPontos.nullable().optional() });
export const editarRotaSchema = rotaSchema.partial().extend({ motivo })
  .refine(dados => Object.keys(dados).some(campo => campo !== "motivo"), "Informe um dado para alterar");
