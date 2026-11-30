# Resumo de viagem por e-mail (Mailtrap)

O backend reutiliza `lib/mailer.ts`, com SMTP fixo em `sandbox.smtp.mailtrap.io:2525`. Os resumos são capturados no Mailtrap, não entregues ao e-mail real do motorista. A recuperação de senha continua usando o mesmo transportador. O canal WhatsApp de teste é independente e está descrito em [whatsapp.md](whatsapp.md).

## Ativação

Aplicar a migração `20261128000100_resumos_motorista_email` no banco correto, gerar o cliente Prisma e reiniciar o servidor. Nenhuma migração foi aplicada automaticamente no Neon.

```powershell
npx prisma migrate status
npx prisma migrate deploy
npm run prisma:generate
```

`migrate deploy` aplica todas as migrações pendentes. Configure localmente e no Render:

```dotenv
RESUMO_MOTORISTA_EMAIL_ENABLED=true
MOTORISTA_PAINEL_URL=https://SEU-PAINEL-DO-MOTORISTA/viagens
```

Usa também `MAILTRAP_USER`, `MAILTRAP_PASS` e `SMTP_FROM`. A nova chave de ativação vem desligada no `.env.example`. O endereço deve ser a página real e protegida de viagens do motorista; não é a URL de uma API nem do Mailtrap. O backend acrescenta `trechoId` e `alocacao` como parâmetros de consulta. O front precisa interpretar esses parâmetros para abrir a viagem específica e exigir login/autorização. Isso não foi implementado no outro repositório por esta entrega. Não há tokens ou dados de passageiros no link. HTTPS é obrigatório, exceto em localhost para desenvolvimento.

## Regras

- Um ciclo roda aproximadamente a cada 30 segundos enquanto `src/server.ts` estiver executando.
- O resumo inicial é gerado após `limiteConfirmacaoEm` (estritamente depois), quando as inscrições estão suspensas ou o trecho está FECHADO. O prazo persistido contempla também a volta noturna com antecedência de duas horas. A saída ainda deve estar no futuro; reabrir confirmações invalida entregas pendentes.
- Mudanças posteriores são agrupadas por cinco minutos contados da primeira alteração observada. A mensagem contém o estado completo e atualizado, não apenas as diferenças.
- Mudanças de passageiros, nomes, origem/destino, registros de embarque, ordem das paradas, rota, motorista, e-mail, veículo, capacidade e horário alteram a assinatura do resumo.
- Cancelamento de atendimento já acompanhado gera aviso sem lista de passageiros, sem esperar cinco minutos. Uma viagem cancelada antes de começar a ser acompanhada não produz resumo inicial.
- O processamento para após início ou saída prevista. Não envia resumos de trechos concluídos ou vencidos.
- Cada alocação tem seu próprio resumo: `VEICULO` para o ônibus principal, `EXTRA` para o veículo adicional. Só inclui participações confirmadas daquela alocação. Espera não consome vaga nem aparece como confirmação.
- A capacidade usada é a cadastrada na alocação; se for reduzida além dos confirmados, as vagas são mostradas como zero e há um aviso para revisão, sem apresentar número negativo.
- O assunto, data, saída e atualização usam o fuso `America/Sao_Paulo`. HTML é escapado; o e-mail também tem versão texto.
- Seleção de dados não consulta CPF, hash de senha, telefone, saldo ou detalhes financeiros dos alunos.

O resumo é uma fotografia do instante anterior ao envio. Confirmações feitas após esse instante só aparecem em uma atualização futura. O painel continua sendo a fonte atualizada. Uma lista pode ser alterada durante o transporte SMTP; não existe bloqueio da operação da viagem durante o envio externo.

## Preferências

O motorista precisa estar ativo, sem bloqueio disciplinar vigente e continuar atribuído ao veículo. Precisa ter `ativadas`, `operacao` e a nova opção `resumoMotoristaEmail` ligadas (padrão verdadeiro). A ativação geral do recurso continua desligada até configurada.

```text
PATCH /api/v1/notificacoes/preferencias
Authorization: Bearer TOKEN_DO_MOTORISTA
```

```json
{"resumoMotoristaEmail":false}
```

Essa opção cancela e-mails pendentes/com falha de resumo sem desligar os outros temas. Antes de cada envio, conta, preferências, destinatário, atribuição, assinatura do conteúdo e prazo são revalidados. O motorista antigo não recebe a lista após ser substituído. A notificação interna tem texto genérico, sem a lista dos passageiros. Reativar preferências não reenvia o mesmo evento antigo já processado.

## Fila e limites

`ResumoMotorista` guarda assinaturas e estado de agrupamento por trecho/alocação. O registro da notificação, da entrega e da assinatura agendada é feito na mesma transação serializável. Chamadas repetidas sem mudanças não produzem novas entregas.

`EntregaNotificacao` usa canal `EMAIL`, até cinco tentativas com espera exponencial e reserva de cinco minutos para coordenar consumidores. Reservas antigas são recuperadas; resumos com mais de quinze minutos, modificados ou vencidos são cancelados em vez de enviados. Lotes de envio têm até 50 itens. Em falha, logs e último erro não armazenam o erro bruto SMTP nem suas credenciais.

`ENVIADA` significa aceita pelo SMTP, não leitura do motorista. Um `Message-ID` estável é usado por entrega. SMTP não oferece garantia de envio exatamente uma vez: uma interrupção após a aceitação e antes de gravar o sucesso pode causar repetição na retomada. A assinatura evita repetição em ciclos normais, mas não elimina essa incerteza externa.

O Render gratuito pode suspender o serviço. O agendamento não roda quando o processo está suspenso; para cumprimento de horário é necessário serviço contínuo ou agendamento externo autenticado. Não há exigência de a interface ficar aberta.

## Teste pelo Bruno e Mailtrap

Com um trecho publicado, motorista ativo, veículo e participações confirmadas, aguarde o encerramento das confirmações, com saída ainda futura, respeitando as regras operacionais existentes. Não altere datas no banco para contornar validações.

1. Consultar prévia (não envia e-mail):

```text
GET {{baseUrl}}/notificacoes/resumos-motorista/UUID_DO_TRECHO?alocacao=VEICULO
Authorization: Bearer TOKEN_DO_OPERADOR_OU_MOTORISTA_ATRIBUIDO
```

Retorna 200 com `assunto` e `texto`. Para a van, `alocacao=EXTRA` e token do respectivo motorista ou operador. Estudante/motorista de outra alocação: 403. Atendimento sem recursos: 404. Integração desativada: 503.

2. Aguardar o job ou pedir um ciclo manual (somente operador; limite de cinco solicitações por quinze minutos):

```text
POST {{baseUrl}}/notificacoes/resumos-motorista/processar
Authorization: Bearer TOKEN_DO_OPERADOR
```

Sem corpo. Retorna 202 indicando que o ciclo foi solicitado, não garantindo recebimento. Falhas da rotina são registradas de forma genérica nos logs; resultados ficam nas tabelas de entrega. O endpoint não força envio fora da janela, não ignora preferências e não acelera os cinco minutos de agrupamento. Não permite fornecer destinatário arbitrário.

3. Abrir a caixa Email Sandbox correspondente às credenciais SMTP e conferir destinatário, texto, HTML, vagas e grupos.
4. Confirmar/cancelar uma participação pelo fluxo normal, aguardar cinco minutos e conferir a atualização. Repetir um ciclo sem mudanças não gera outro resumo.
5. Desligar preferências ou trocar o motorista antes do envio e confirmar que a entrega antiga foi cancelada.

Os testes em `tests/resumo-motorista.test.ts` usam PostgreSQL em memória e SMTP simulado. Não enviam mensagens externas nem alteram o Neon.

## Conteúdo complementar

O resumo inclui chegada prevista, confirmados, embarcados e contagens de embarque/desembarque por parada. Somente paradas intermediárias sem demanda de passageiros confirmados da alocação, após encerradas as confirmações, são indicadas como dispensáveis naquele instante. A indicação não dispensa a parada automaticamente: o motorista deve consultar a situação atual no painel antes de agir.
