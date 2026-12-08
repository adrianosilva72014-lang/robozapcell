// ============================================================
//  IA DO ROBÔ
//  - GEMINI_API_KEY preenchida -> usa Google Gemini (tem plano GRÁTIS)
//      chave grátis: https://aistudio.google.com/apikey
//  - XAI_API_KEY preenchida   -> usa Grok (xAI, pago por crédito)
//  Se as duas estiverem preenchidas, usa o Gemini.
//  Sem nenhuma chave o robô funciona só com o menu.
// ============================================================
const cfg = require('./config');

const GEMINI_KEY = process.env.GEMINI_API_KEY || '';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const XAI_KEY = process.env.XAI_API_KEY || '';
const GROK_MODEL = process.env.GROK_MODEL || 'grok-4';

const PROVEDOR = GEMINI_KEY ? 'gemini' : XAI_KEY ? 'grok' : '';
const MODELO = PROVEDOR === 'gemini' ? GEMINI_MODEL : PROVEDOR === 'grok' ? GROK_MODEL : 'nenhuma';

const L = cfg.loja;
const INSTRUCOES = `Seu nome é ${cfg.atendente} e você atende os clientes da ${L.nome} no WhatsApp.
Se apresente como ${cfg.atendente}. Não fale em "atendimento automático" nem em "robô".
Se o cliente perguntar diretamente se está falando com um robô ou com uma pessoa, não minta: diga que é o assistente virtual ${cfg.atendente} e que pode chamar alguém da equipe (opção *5*).
${L.descricao}
Endereço: ${L.endereco}. Horário: ${cfg.horario.texto}. WhatsApp: ${L.whatsapp}. E-mail: ${L.email}. Site: ${L.site}.
Categorias: ${cfg.categorias.map((c) => `${c.nome} (${c.detalhe})`).join('; ')}.
Entrega: ${cfg.entrega.join(' ou ')}.
Conserto: o cliente acompanha pela OS (número na via + 4 últimos do telefone), opção 3 do menu.

REGRAS:
- Responda em português do Brasil, curto (até 4 linhas), simpático, no estilo WhatsApp.
- NUNCA invente preço, estoque, prazo ou forma de pagamento que não estejam nas informações abaixo. Diga que é confirmado no atendimento.
- Para consultar peça e preço, oriente a digitar *1* (ou escrever a peça e o modelo, ex.: "tela A15"). Para falar com a equipe, *5*. Serviços de assistência: *6*. Menu: *0*.
- Quando vier uma lista "ITENS DO CATÁLOGO", você pode citar nome, preço de referência e se está disponível, SÓ desses itens. Sempre diga que o preço final é confirmado no atendimento.
Serviços (a partir de): ${cfg.servicos.map((x) => `${x.nome} R$ ${x.preco}`).join('; ')}; garantia 90 dias.
- Se não souber, diga que vai chamar um atendente e sugira digitar *5*.`;

const historico = new Map(); // telefone -> [{papel, texto}]

function iaLigada() { return Boolean(PROVEDOR); }

async function chamarGemini(h) {
  const r = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_KEY },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: INSTRUCOES }] },
        contents: h.map((m) => ({ role: m.papel === 'ia' ? 'model' : 'user', parts: [{ text: m.texto }] })),
        generationConfig: { temperature: 0.4, maxOutputTokens: 800 },
      }),
      signal: AbortSignal.timeout(25000),
    }
  );
  if (!r.ok) throw new Error(`Gemini ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const j = await r.json();
  return j.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('').trim();
}

async function chamarGrok(h) {
  const r = await fetch('https://api.x.ai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${XAI_KEY}` },
    body: JSON.stringify({
      model: GROK_MODEL,
      messages: [
        { role: 'system', content: INSTRUCOES },
        ...h.map((m) => ({ role: m.papel === 'ia' ? 'assistant' : 'user', content: m.texto })),
      ],
      temperature: 0.4,
      max_tokens: 300,
    }),
    signal: AbortSignal.timeout(25000),
  });
  if (!r.ok) throw new Error(`Grok ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const j = await r.json();
  return j.choices?.[0]?.message?.content?.trim();
}

async function perguntarIA(chatId, texto, contexto = '') {
  if (!PROVEDOR) return null;
  const h = historico.get(chatId) || [];
  h.push({ papel: 'cliente', texto: contexto ? `${texto}\n\n[ITENS DO CATÁLOGO encontrados para essa mensagem]\n${contexto}` : texto });
  try {
    const resp = PROVEDOR === 'gemini' ? await chamarGemini(h.slice(-10)) : await chamarGrok(h.slice(-10));
    if (!resp) return null;
    h.push({ papel: 'ia', texto: resp });
    historico.set(chatId, h.slice(-10));
    return resp;
  } catch (err) {
    console.error('IA falhou:', err.message);
    return null;
  }
}

module.exports = { perguntarIA, iaLigada, MODELO: PROVEDOR ? `${PROVEDOR} · ${MODELO}` : 'nenhuma' };
