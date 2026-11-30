# WhatsApp de teste: avisos e resumos do motorista

Integração com a API de mensagens da Meta, desativada por padrão. Somente motoristas podem aderir. Envia avisos do operador destinados a esse perfil e resumos do veículo atribuído; não confirma/cancela viagens nem movimenta a carteira. Os resumos trazem contagens, horários, paradas e link protegido, sem nomes dos passageiros. O texto dos avisos é o publicado pelo operador: não publicar dados pessoais desnecessários.

## Preparação

1. Criar o aplicativo e habilitar WhatsApp no painel Meta. Usar exclusivamente o **número de teste fornecido pela Meta** e cadastrar/verificar os destinatários de teste no painel.
2. Conferir esse remetente antes de definir `WHATSAPP_NUMERO_TESTE_CONFIRMADO=true`. A variável é uma confirmação administrativa: o código não consegue comprovar que um ID pertence a um número de teste e não garante gratuidade de uma conta real.
3. Configurar as variáveis abaixo no ambiente de teste, sem colocá-las no Git. Aplicar as migrações pendentes com `npx prisma migrate deploy`, gerar com `npm run prisma:generate` e reiniciar. A migração nova é `20261129000100_whatsapp_teste`; depende das anteriores, inclusive a de resumos. Não executar essas etapas no banco real sem conferir ambiente e migrações pendentes.
4. Configurar callback HTTPS `https://SEU_BACKEND/api/v1/notificacoes/whatsapp/webhook`, token de verificação igual ao configurado e inscrição no campo `messages` da conta WhatsApp. O GET devolve o desafio; o POST exige assinatura `X-Hub-Signature-256` calculada com o segredo do aplicativo sobre os bytes originais.
5. O motorista autentica no UNIBUS, autoriza a inscrição e **envia uma mensagem ao número de teste** a partir do telefone cadastrado. Isso abre a janela de conversa. Autorizar no UNIBUS, sozinho, não abre a janela.

| Variável | Conteúdo |
| --- | --- |
| `WHATSAPP_ENABLED` | `true` apenas após configuração; padrão desativado |
| `WHATSAPP_AMBIENTE` | `teste` |
| `WHATSAPP_NUMERO_TESTE_CONFIRMADO` | `true` após conferência do remetente no painel |
| `WHATSAPP_NUMERO_ID` | ID do número remetente, não o telefone |
| `WHATSAPP_CONTA_ID` | ID da conta WhatsApp Business |
| `WHATSAPP_VERSAO` | Versão da Graph API; exemplo `v27.0` |
| `WHATSAPP_TOKEN` | Token com permissão de envio; observar a validade do token temporário |
| `WHATSAPP_SEGREDO` | Segredo do aplicativo usado na assinatura do webhook |
| `WHATSAPP_VERIFICACAO` | Segredo escolhido para a verificação inicial do callback |
| `WHATSAPP_DESTINATARIOS` | Até cinco telefones internacionais, somente dígitos, separados por vírgula e autorizados também no painel Meta |
| `MOTORISTA_PAINEL_URL` | URL HTTPS da futura página do motorista, que aceita `trechoId` e `alocacao` |

A configuração SMTP existente continua necessária para os módulos que usam Mailtrap. Ativar WhatsApp não ativa o e-mail: `RESUMO_MOTORISTA_EMAIL_ENABLED` controla esse outro canal.

## Contrato para o front e teste manual

Com `Authorization: Bearer TOKEN_DO_MOTORISTA`:

- `POST /api/v1/notificacoes/whatsapp/inscricao`, corpo `{"aceitar":true}`: consente usando o telefone da própria conta, normalizado com DDI 55 quando nacional. Não aceita destinatário arbitrário. Exige perfil MOTORISTA e número permitido.
- Mesmo POST com `{"aceitar":false}`: revoga consentimento e cancela entregas pendentes. Funciona mesmo com a integração desligada.
- `GET /api/v1/notificacoes/whatsapp/inscricao`: retorna `ativado`, `autorizadoEm`, `janelaAberta`. A janela não garante que o canal externo esteja configurado ou funcionando.

Após receber uma mensagem do motorista, criar um novo aviso destinado a MOTORISTA ou aguardar encerramento das confirmações de um trecho atribuído. Conferir a entrega no telefone de teste e os estados no banco. Repetir o ciclo não deve repetir o mesmo evento. Enviar `SAIR`, `PARAR` ou `STOP` desativa o canal. A reativação exige novo consentimento no UNIBUS e nova mensagem recebida; mensagens antigas não reabrem consentimento revogado.

## Regras e limites implementados

- Texto livre somente dentro de 24 horas da última mensagem recebida e autenticada pelo webhook; margem de 30 segundos antes do vencimento. Não há envio de modelos aprovados fora dessa janela. Sem conversa iniciada pelo participante, não haverá envio automático.
- Conta e remetente do webhook são conferidos; mensagens fora da lista, antigas ou anteriores ao consentimento são ignoradas. Este fluxo de teste usa telefones; eventos sem telefone não abrem a janela.
- Consentimento vinculado ao telefone. Alterar o telefone invalida a entrega e exige inscrição novamente. Um telefone só pode ficar vinculado a uma preferência; corrigir conflitos de cadastro antes de inscrever outra conta.
- Respeita preferências gerais e dos temas, conta ativa, bloqueio disciplinar, validade e público do aviso, atribuição e prazo do resumo. Não reenvia histórico na adesão. Entregas com mais de quinze minutos ou notificações já lidas são descartadas.
- Até 20 tentativas por dia UTC no conjunto da aplicação, persistidas no banco. Uma tentativa por entrega; erro ou resultado incerto não é reenviado automaticamente. Reserva interrompida há mais de um minuto é encerrada como falha. Isso evita duplicações automáticas, mas pode deixar uma mensagem sem entrega.
- Worker a cada 30 segundos, enquanto o servidor estiver ativo; serviços suspensos não cumprem o horário. O ciclo manual de resumos agenda os resumos; o worker WhatsApp envia em seu próximo ciclo.
- `ENVIADA` significa aceitação pela API. Webhook atualiza `statusProvedor` (`sent`, `delivered`, `read`, `failed`) sem marcar como lida a notificação interna. Eventos repetidos/fora de ordem não rebaixam `read` ou `delivered`.
- Revogar preferências ou alterar dados não recolhe mensagem já aceita pelo provedor. Existe intervalo entre validação local e chamada externa; não há bloqueio da operação da viagem durante o envio.
- Logs e erros persistidos não contêm token nem resposta bruta da Meta. Configuração inválida do WhatsApp não impede criação de notificações internas; o worker registra falha genérica.

## Pendências para homologação

Ainda é necessário criar/configurar a conta Meta e verificar remetente, token, destinatários, callback e recebimento real. Os testes locais simulam a chamada externa e exercitam o banco PostgreSQL em memória. Nenhuma mensagem real é enviada por esses testes.

A página do motorista, abertura do trecho pelo link e retorno ao destino após login permanecem tarefas do frontend. Para operação fora da janela, uma etapa futura deverá cadastrar modelos aprovados e revisar regras e custos do provedor. Esta entrega não habilita uso comercial nem promete envio gratuito por número real.

Referências: [mensagens de texto](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/text-messages), [envio de mensagens](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages), [webhook](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/create-webhook-endpoint).
