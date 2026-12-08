// ============================================================
//  ROBÔ DE WHATSAPP – ZAPCELL  (Kapso + Grok)
//  A Kapso entrega as mensagens do WhatsApp neste servidor (webhook)
//  e o robô responde pela API da Kapso.
// ============================================================
const express = require('express');
const crypto = require('crypto');

const cfg = require('./config');
const { processar, pausarPorAtendente } = require('./fluxo');
const { perguntarIA, iaLigada, MODELO } = require('./ia');
const sis = require('./sistema');

const PORTA = process.env.PORT || 3000;
const KAPSO_API_KEY = process.env.KAPSO_API_KEY || '';
const PHONE_NUMBER_ID = process.env.KAPSO_PHONE_NUMBER_ID || '';
const WEBHOOK_SECRET = process.env.KAPSO_WEBHOOK_SECRET || '';
const KAPSO_BASE = process.env.KAPSO_BASE_URL || 'https://api.kapso.ai/meta/whatsapp/v24.0';
const SENHA_PAINEL = process.env.PAINEL_SENHA || '';
// Números que recebem os avisos (55 + DDD + número), separados por vírgula.
// Regra do WhatsApp oficial: cada um precisa ter mandado mensagem para o
// número da loja nas últimas 24h para receber texto livre.
const NUMEROS_AVISOS = (process.env.NUMERO_AVISOS || '')
  .split(',').map((x) => x.replace(/\D/g, '')).filter((x) => x.length >= 12);
// Celular do Brasil pode estar no WhatsApp com ou sem o 9 (ex.: 5531995407700 = 553195407700)
const semNove = (n) => (/^55\d{2}9\d{8}$/.test(n) ? n.slice(0, 4) + n.slice(5) : n);
const ehEquipe = (n) => NUMEROS_AVISOS.some((x) => semNove(x) === semNove(n));

const jaProcessadas = new Set();
const equipeAtivaAte = new Map(); // número da equipe -> até quando a janela de 24h está aberta
const avisosPendentes = [];
const avisosRecentes = []; // aparece no painel
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------- Kapso: enviar mensagem ----------------
async function enviar(para, texto) {
  if (!KAPSO_API_KEY || !PHONE_NUMBER_ID) { console.log(`[sem Kapso] -> ${para}: ${texto}`); return false; }
  try {
    const r = await fetch(`${KAPSO_BASE}/${PHONE_NUMBER_ID}/messages`, {
      method: 'POST',
      headers: { 'X-API-Key': KAPSO_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: para,
        type: 'text',
        text: { body: texto, preview_url: false },
      }),
    });
    if (!r.ok) { console.error('Kapso erro', r.status, (await r.text()).slice(0, 300)); return false; }
    return true;
  } catch (e) {
    console.error('Falha ao enviar:', e.message);
    return false;
  }
}

async function avisarLoja(texto) {
  avisosRecentes.unshift({ quando: new Date().toISOString(), texto });
  avisosRecentes.length = Math.min(avisosRecentes.length, 100);
  let entregue = false;
  for (const num of NUMEROS_AVISOS) {
    const ok = await enviar(num, texto);
    if (ok) entregue = true;
    else console.error(`Aviso NÃO entregue para ${num} (ele precisa mandar uma mensagem para o número da loja a cada 24h)`);
  }
  // Ninguém recebeu: guarda para entregar quando alguém da equipe mandar mensagem
  if (!entregue && NUMEROS_AVISOS.length) {
    avisosPendentes.push(texto);
    if (avisosPendentes.length > 20) avisosPendentes.shift();
  }
}

// ---------------- Webhook ----------------
function assinaturaValida(req) {
  if (!WEBHOOK_SECRET) return true; // sem segredo configurado = aceita (só para testes)
  const recebida = req.get('X-Webhook-Signature') || '';
  const esperada = crypto.createHmac('sha256', WEBHOOK_SECRET).update(req.rawBody || '').digest('hex');
  const a = Buffer.from(recebida);
  const b = Buffer.from(esperada);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function textoDaMensagem(msg) {
  return (
    msg.text?.body ||
    msg.interactive?.button_reply?.title ||
    msg.interactive?.list_reply?.title ||
    msg.button?.text ||
    msg.image?.caption ||
    msg.video?.caption ||
    msg.kapso?.content ||
    ''
  );
}

async function tratarEvento(evento, payload) {
  const msg = payload.message || {};
  const conversa = payload.conversation || {};
  if (!msg.id || jaProcessadas.has(msg.id)) return;
  jaProcessadas.add(msg.id);
  if (jaProcessadas.size > 5000) jaProcessadas.clear();

  const telefone = String(conversa.phone_number || msg.from || '').replace(/\D/g, '');
  if (!telefone) return;
  const direcao = msg.kapso?.direction;
  const origem = msg.kapso?.origin;

  // Mensagem que SAIU do número da loja
  if (direcao === 'outbound' || evento === 'whatsapp.message.sent') {
    console.log(`↗️ Saiu mensagem para ${telefone} (origem: ${origem || 'desconhecida'}, evento: ${evento})`);
    // Atendente respondeu pelo app WhatsApp Business ou pela caixa de entrada da Kapso -> robô fica quieto
    if (origem && origem !== 'cloud_api') {
      pausarPorAtendente(telefone);
      console.log(`👤 Atendente assumiu ${telefone} por ${cfg.pausaAtendenteMin} min`);
    }
    return;
  }
  if (evento && evento !== 'whatsapp.message.received') return;

  const texto = textoDaMensagem(msg);

  // Mensagem de alguém da EQUIPE (números de aviso): não é cliente.
  // Serve para abrir a janela de 24h do WhatsApp e liberar os avisos.
  if (ehEquipe(telefone)) {
    equipeAtivaAte.set(semNove(telefone), Date.now() + 24 * 60 * 60 * 1000);
    const pend = avisosPendentes.splice(0);
    await enviar(telefone,
      '✅ Avisos da ZapCell *ativados por 24h* neste número.\n' +
      'Quando um cliente finalizar pedido ou pedir atendimento, eu te aviso aqui.\n\n' +
      '_Mande qualquer mensagem aqui 1 vez por dia para manter os avisos ligados._' +
      (pend.length ? `\n\n📬 Avisos que ficaram parados: *${pend.length}*` : ''));
    for (const a of pend.slice(-5)) { await esperar(400); await enviar(telefone, a); }
    return;
  }

  const nome = conversa.contact_name || 'sem nome';
  const contato = `${nome} – wa.me/${telefone}`;

  const r = await processar(telefone, texto || '[mídia]', Date.now(), contato, telefone);

  if (r.perguntarIA) {
    let contexto = '';
    if (texto && sis.ligado()) {
      const achados = await sis.buscarPecas(texto, 5);
      if (achados.length) contexto = achados.map((p) => `${p.nome} | ${p.preco ? sis.brl(p.preco) : 'sem preço'} | ${p.disponivel ? 'disponível' : 'sob consulta'}`).join('\n');
    }
    const resp = texto ? await perguntarIA(telefone, texto, contexto) : null;
    r.respostas.push(resp || 'Desculpe, não entendi 😅\n\nDigite *0* para ver o menu ou *5* para falar com um atendente.');
  }

  for (const t of r.respostas) {
    await enviar(telefone, t);
    await esperar(400); // mantém a ordem das mensagens
  }
  if (r.aviso) await avisarLoja(r.aviso);
}

const app = express();
app.use(express.json({ limit: '2mb', verify: (req, _res, buf) => { req.rawBody = buf; } }));

app.post('/webhook', (req, res) => {
  if (!assinaturaValida(req)) return res.status(401).send('assinatura inválida');
  const evento = req.get('X-Webhook-Event') || '';
  const corpo = req.body || {};
  const itens = corpo.batch && Array.isArray(corpo.data) ? corpo.data : [corpo];
  res.status(200).send('OK'); // responde rápido; processa depois
  (async () => {
    for (const p of itens) {
      try { await tratarEvento(evento, p); } catch (e) { console.error('Erro no evento:', e); }
    }
  })();
});

// ---------------- Painel ----------------
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

app.get('/', (req, res) => {
  if (SENHA_PAINEL && req.query.senha !== SENHA_PAINEL) {
    return res.status(401).send('<p style="font-family:sans-serif">Acesso negado. Use <code>/?senha=SUA_SENHA</code></p>');
  }
  const ok = (v) => (v ? '<b style="color:#2ee59d">OK</b>' : '<b style="color:#ff6b6b">falta</b>');
  const lista = avisosRecentes.map((a) =>
    `<div class="a"><small>${new Date(a.quando).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}</small><pre>${esc(a.texto)}</pre></div>`
  ).join('') || '<p class="s">Nenhum pedido ainda.</p>';
  res.send(`<!doctype html><html lang="pt-br"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="30">
<title>Robô ZapCell</title><style>
body{font-family:system-ui,sans-serif;background:#0b1220;color:#e6edf7;margin:0;padding:20px}
.c{max-width:560px;margin:auto}h1{font-size:20px}.s{color:#9fb0cc;font-size:14px}
.box{background:#121b2e;border:1px solid #23314f;border-radius:14px;padding:14px 16px;margin:12px 0;font-size:14px;line-height:1.8}
.a{background:#121b2e;border:1px solid #23314f;border-radius:12px;padding:10px 14px;margin:8px 0}
pre{white-space:pre-wrap;font-family:inherit;margin:4px 0 0}small{color:#9fb0cc}</style></head><body><div class="c">
<h1>🤖 Robô ZapCell – ${esc(cfg.loja.whatsapp)}</h1>
<div class="box">Kapso (API key): ${ok(KAPSO_API_KEY)}<br>Kapso (phone number id): ${ok(PHONE_NUMBER_ID)}<br>
Segredo do webhook: ${ok(WEBHOOK_SECRET)}<br>IA: ${ok(iaLigada())} <span class="s">${esc(MODELO)}</span><br>
Sistema da loja (catálogo/OS/pedidos): ${ok(sis.ligado())}<br>
Avisos para: ${NUMEROS_AVISOS.length ? NUMEROS_AVISOS.map((n) => esc(n) + ((equipeAtivaAte.get(semNove(n)) || 0) > Date.now() ? ' <b style="color:#2ee59d">ativo</b>' : ' <b style="color:#ffb020">precisa mandar "oi" para a loja</b>')).join('<br>') : '<span class="s">só neste painel</span>'}</div>
<h2 style="font-size:16px">📣 Últimos pedidos / avisos</h2>${lista}
</div></body></html>`);
});

// Testa a IA pelo navegador: /teste-ia?senha=SUA_SENHA&p=pergunta
app.get('/teste-ia', async (req, res) => {
  if (SENHA_PAINEL && req.query.senha !== SENHA_PAINEL) return res.status(401).send('Acesso negado');
  const resp = await perguntarIA('teste-painel', String(req.query.p || 'Vocês vendem tela de Galaxy A15?'));
  res.json({ ia: MODELO, resposta: resp || '(sem resposta — veja os logs)' });
});

app.get('/saude', (_req, res) => res.json({ ok: true, kapso: Boolean(KAPSO_API_KEY && PHONE_NUMBER_ID), ia: iaLigada() }));

app.listen(PORTA, () => {
  sis.carregarCatalogo(true).then((c) => console.log(`📦 Catálogo do sistema: ${c.length} itens`));
  console.log(`🤖 Robô ZapCell no ar na porta ${PORTA}`);
  console.log(`   Kapso: ${KAPSO_API_KEY && PHONE_NUMBER_ID ? 'configurada' : 'FALTA configurar'} | IA: ${MODELO}`);
});
