# 🤖 Robô de WhatsApp – ZapCell (Kapso + Grok)

Atendimento automático no WhatsApp da ZapCell – (31) 98111-6688.
WhatsApp oficial pela **Kapso** e IA **Grok** (xAI) para as perguntas fora do menu.

## Integração com o sistema da loja
- **Consultar peça**: busca no catálogo do sistema (função `site_produtos`) e mostra preço de referência e disponibilidade
- **Pedido**: o cliente escolhe o item e o pedido cai no sistema em *Pedidos do site* (função `site_pedido`)
- **Conserto**: mostra a situação real da OS (função `site_os`, nº da OS + 4 últimos do telefone)
- **Serviços**: lista de serviços com preço e garantia (em `config.js`)
- Ao finalizar pedido ou pedir atendimento, avisa Lucas e Jefferson no WhatsApp (`NUMERO_AVISOS`)

## O que ele faz
- Menu: 1 Categorias · 2 Pedir peça · 3 Acompanhar conserto · 4 Endereço e horário · 5 Atendente
- Pedido de peça guiado (peça → modelo → quantidade → loja → retirar/envio) e aviso para a loja
- Entende frases soltas ("tem tela do A15?", "onde fica?")
- Fora do horário (09h–18h) avisa o cliente
- Quando alguém da loja responde pelo WhatsApp Business ou pela caixa da Kapso, o robô fica quieto 2h naquela conversa
- Nunca inventa preço/estoque
- Painel em `/?senha=...` com os últimos pedidos

## Instalação
1. **Kapso** (app.kapso.ai): crie a conta, conecte o número 31 98111-6688 e copie a **API key** e o **Phone number ID**
2. **Grok** (console.x.ai): crie uma **API key**
3. **Render**: Web Service com este repositório · Build `npm install` · Start `npm start` · preencha as variáveis do `.env.example`
4. Cadastre o webhook na Kapso:
   `node registrar-webhook.js https://SEU-APP.onrender.com` (com as variáveis da Kapso preenchidas)
   ou pelo painel da Kapso: URL `https://SEU-APP.onrender.com/webhook`, eventos *message received* e *message sent*, mesmo segredo de `KAPSO_WEBHOOK_SECRET`

⚠️ No plano grátis do Render o servidor "dorme" após 15 min sem uso e a primeira mensagem demora ~1 min. Para responder na hora, use o plano Starter.

Testar as conversas sem WhatsApp: `npm run teste`
Textos, horário e dias de funcionamento: `config.js`
