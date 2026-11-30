# Homologação das notificações do motorista

## Primeira verificação em 29/11/2026

Backend consultado: `https://unibus-back-end.onrender.com`.

| Verificação | Resultado observado |
| --- | --- |
| Login da conta de teste do operador | HTTP 200 |
| GET `/api/v1/notificacoes/whatsapp/inscricao`, autenticado | HTTP 404, rota não encontrada |
| GET `/api/v1/notificacoes/whatsapp/webhook`, sem autenticação | HTTP 401; a rota pública desta implementação não está disponível |
| GET `/api/v1/notificacoes/preferencias`, autenticado | HTTP 200, sem `resumoMotoristaEmail` |
| GET `/api/v1/notificacoes/push/configuracao`, autenticado | HTTP 200, `habilitado: false` |

O serviço responde, mas esses resultados não validam a publicação da integração nova. Não foi possível consultar commit, logs de deploy ou variáveis: o serviço UNIBUS não consta na conta Render conectada. Nenhuma variável remota ou dado operacional foi alterado por esta verificação.

Após atualizar as referências Git, `origin/main` estava em `f77df7e` e `origin/dev` em `0c37a08`. A integração Mailtrap está em dev; os complementos e WhatsApp estão na branch `notificacoes-motorista`. O commit exato publicado no Render deve ser conferido pelo responsável, sem inferi-lo apenas pelas respostas HTTP.

## Sequência para concluir

1. Incorporar a branch de notificações à branch definida pelo time, com revisão. Se o Render acompanha main, incorporar também as alterações de dev ainda ausentes de main.
2. Conferir no Render repositório, branch, commit publicado e sucesso do deploy. Aplicar as migrações pendentes com `npx prisma migrate deploy` e gerar o cliente com `npm run prisma:generate` no fluxo de deploy. Não usar `migrate dev` no ambiente publicado.
3. Completar as variáveis descritas em [WhatsApp de teste](whatsapp.md), mantendo credenciais fora do Git. Conferir validade do token temporário. Ativar o canal somente após código, banco e configuração estarem prontos.
4. Validar o GET de verificação do webhook na Meta e assinar `messages`. Confirmar que eventos reais do destinatário de teste chegam ao backend; eventos mostrados apenas no painel Meta não comprovam essa conexão.
5. Com a própria conta de motorista, autorizar a inscrição e enviar uma mensagem ao remetente de teste para abrir a janela de conversa.
6. Publicar um novo aviso de teste para motoristas e acompanhar entrega. Validar resumo após encerramento das confirmações, alocação correta, atualização do conteúdo, ausência de duplicações e revogação por SAIR.
7. Com o frontend disponível, validar link do resumo com trechoId/alocacao, login preservando destino e autorização do motorista atribuído.
8. Validar Web Push no navegador e Stripe em ambiente de teste separadamente. O sucesso do WhatsApp não comprova esses outros canais.

## Critérios de aceite

- Migrações aplicadas e logs sem falhas persistentes dos jobs.
- Webhook autenticado pela assinatura da Meta; payload inválido não altera o estado.
- Consentimento e janela da conversa reconhecidos na conta correta.
- Mensagem chega ao telefone autorizado e entrega tem estado correspondente no banco.
- Conteúdo e link correspondem ao motorista e ao veículo atribuídos.
- Revogação bloqueia novas entregas; repetição de ciclos não duplica o evento.
- Frontend, backend e provedor validados em conjunto antes de marcar homologação concluída no Linear.

Os testes locais simulam o provedor e usam PostgreSQL em memória. A suíte completa anterior passou em 297 testes; isso não substitui os critérios externos acima. Não marcar deploy, recebimento real, push ou pagamento de teste como concluídos sem evidência própria.

## Atualização do repositório em 29/11/2026

Nova consulta ao GitHub identificou `origin/dev` em `bebeb35` e `origin/main` em `884a7c0` (PR #33). Foram incorporados pelo time o cancelamento de Pix pendente após 35 minutos, pedidos de recarga em dinheiro pelo estudante e rotas com paradas próprias por sentido. Essas alterações foram integradas à branch `notificacoes-motorista`, preservando os recursos do PR #28, ainda pendente de merge.

A migração `20261130000100_rota_ida_volta` acrescenta o sentido às paradas do catálogo. O frontend deve considerar `sentido` na leitura das paradas e `pontoIdsVolta` no cadastro; sem lista própria, a volta permanece a ida invertida. A incorporação na main não comprova o deploy no Render: conferir o commit publicado separadamente.
