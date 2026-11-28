import { agendarResumosMotorista, processarEmailsMotorista } from "../modules/notificacoes/resumo-motorista.fila";

let executando = false;
export async function executarResumosMotorista() {
  if (executando) return;
  executando = true;
  try { await agendarResumosMotorista(); await processarEmailsMotorista(); }
  catch { console.error("Falha ao processar resumos por e-mail dos motoristas"); }
  finally { executando = false; }
}
export function iniciarResumosMotoristaJob() {
  void executarResumosMotorista();
  const timer = setInterval(() => void executarResumosMotorista(), 30000);
  timer.unref();
  return () => clearInterval(timer);
}
