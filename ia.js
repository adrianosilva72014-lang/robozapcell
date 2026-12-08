// ============================================================
//  IA – GROK (xAI)
//  Liga quando a variável XAI_API_KEY estiver preenchida.
//  Chave: https://console.x.ai  →  API Keys
// ============================================================
const cfg = require('./config');

const CHAVE = process.env.XAI_API_KEY || '';
const MODELO = process.env.GROK_MODEL || 'grok-4';

const L = cfg.loja;
const INSTRUCOES = `Você é o atendente virtual da ${L.nome}, no WhatsApp.
${L.descricao}
Endereço: ${L.endereco}. Horário: ${cfg.horario.texto}. WhatsApp: ${L.whatsapp}. E-mail: ${L.email}. Site: ${L.site}.
Categorias: ${cfg.categorias.map((c) => `${c.nome} (${c.detalhe})`).join('; ')}.
Entrega: ${cfg.entrega.join(' ou ')}.
Conserto: o cliente acompanha pela OS (número na via + 4 últimos do telefone), opção 3 do menu.

REGRAS:
- Responda em português do Brasil, curto (até 4 linhas), simpático, no estilo WhatsApp.
- NUNCA invente preço, estoque, prazo, garantia ou forma de pagamento. Diga que é confirmado no atendimento.
- Para pedir/consultar peça, oriente a digitar *2*. Para falar com pessoa, *5*. Menu: *0*.
- Se não souber, diga que vai chamar um atendente e sugira digitar *5*.`;

const historico = new Map(); // telefone -> últimas mensagens

function iaLigada() { return Boolean(CHAVE); }

async function perguntarIA(chatId, texto) {
  if (!CHAVE) return null;
  const h = historico.get(chatId) || [];
  h.push({ role: 'user', content: texto });
  try {
    const r = await fetch('https://api.x.ai/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${CHAVE}` },
      body: JSON.stringify({
        model: MODELO,
        messages: [{ role: 'system', content: INSTRUCOES }, ...h.slice(-10)],
        temperature: 0.4,
        max_tokens: 300,
      }),
      signal: AbortSignal.timeout(25000),
    });
    if (!r.ok) { console.error('Grok erro', r.status, (await r.text()).slice(0, 300)); return null; }
    const j = await r.json();
    const resp = j.choices?.[0]?.message?.content?.trim();
    if (!resp) return null;
    h.push({ role: 'assistant', content: resp });
    historico.set(chatId, h.slice(-10));
    return resp;
  } catch (err) {
    console.error('Grok falhou:', err.message);
    return null;
  }
}

module.exports = { perguntarIA, iaLigada, MODELO };
