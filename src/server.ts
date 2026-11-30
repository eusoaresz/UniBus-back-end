import { iniciarWhatsApp } from "./modules/notificacoes/whatsapp.fila";
import app from "./app";
import { iniciarOperacaoJob } from "./jobs/operacao.job";
import { iniciarGeracaoViagensJob } from "./jobs/geracao-viagens.job";
import { iniciarWebPushJob } from "./modules/notificacoes/fila";
import { iniciarPagamentos } from "./modules/carteira/pix";
import { iniciarResumosMotoristaJob } from "./jobs/resumo-motorista.job";

const PORT = Number(process.env.PORT) || 3000;

app.listen(PORT, () => {
  console.log(`Servidor executando em http://localhost:${PORT}`);
});
iniciarOperacaoJob();
iniciarGeracaoViagensJob();
iniciarWebPushJob();
iniciarPagamentos();
iniciarResumosMotoristaJob();

iniciarWhatsApp();
