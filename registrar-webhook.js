// Cadastra o webhook deste robô na Kapso (rodar uma vez).
// Uso: KAPSO_API_KEY=... KAPSO_PHONE_NUMBER_ID=... KAPSO_WEBHOOK_SECRET=... node registrar-webhook.js https://SEU-APP.onrender.com
const url = process.argv[2];
const { KAPSO_API_KEY, KAPSO_PHONE_NUMBER_ID, KAPSO_WEBHOOK_SECRET } = process.env;
if (!url || !KAPSO_API_KEY || !KAPSO_PHONE_NUMBER_ID || !KAPSO_WEBHOOK_SECRET) {
  console.error('Faltam dados. Veja o comentário no topo do arquivo.'); process.exit(1);
}
(async () => {
  const r = await fetch(`https://api.kapso.ai/platform/v1/whatsapp/phone_numbers/${KAPSO_PHONE_NUMBER_ID}/webhooks`, {
    method: 'POST',
    headers: { 'X-API-Key': KAPSO_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      whatsapp_webhook: {
        kind: 'kapso',
        url: url.replace(/\/$/, '') + '/webhook',
        events: ['whatsapp.message.received', 'whatsapp.message.sent'],
        secret_key: KAPSO_WEBHOOK_SECRET,
      },
    }),
  });
  console.log(r.status, await r.text());
})();
