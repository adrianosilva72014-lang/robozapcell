// ============================================================
//  ROBÔ DE WHATSAPP – ZAPCELL
//  Dois modos de conexão (variável MODO_WHATSAPP):
//    qr    -> aparelho conectado pelo QR Code (grátis, sem limite) [padrão]
//    kapso -> API oficial pela Kapso (webhook)
// ============================================================
const express = require('express');
const crypto = require('crypto');

const cfg = require('./config');
const { processar, pausarPorAtendente } = require('./fluxo');
const { perguntarIA, iaLigada, MODELO } = require('./ia');
const sis = require('./sistema');
const wa = require('./whatsapp-qr');
const QRCode = require('qrcode');

const MODO = (process.env.MODO_WHATSAPP || 'qr').toLowerCase();

const PORTA = process.env.PORT || 3000;
const KAPSO_API_KEY = process.env.KAPSO_API_KEY || '';
const PHONE_NUMBER_ID = process.env.KAPSO_PHONE_NUMBER_ID || '';
const WEBHOOK_SECRET = process.env.KAPSO_WEBHOOK_SECRET || '';
const KAPSO_BASE = process.env.KAPSO_BASE_URL || 'https://api.kapso.ai/meta/whatsapp/v24.0';
const SENHA_PAINEL = process.env.PAINEL_SENHA || '';
// Números que recebem os avisos (55 + DDD + número), separados por vírgula.
// Regra do WhatsApp oficial: cada um precisa ter mandado mensagem para o
// número da loja nas últimas 24h para receber texto livre.
const NUMEROS_AVISOS = (process.env.NUMERO_AVISOS || cfg.equipe.map((x) => x.numero).join(','))
  .split(',').map((x) => x.replace(/\D/g, '')).filter((x) => x.length >= 12);
// Liga/desliga o robô pelo painel
let roboLigado = process.env.ROBO_LIGADO !== 'false';
let roboAlteradoEm = null;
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
  if (MODO === 'qr') return wa.enviar(para, texto);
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
  await atenderMensagem({ telefone, texto, nome: conversa.contact_name || 'sem nome' });
}

// Mensagem que chegou de alguém (cliente ou equipe) — usado pelos dois modos
async function atenderMensagem({ telefone, texto, nome }) {
  // Mensagem de alguém da EQUIPE (números de aviso): não é cliente.
  // Serve para abrir a janela de 24h do WhatsApp e liberar os avisos.
  if (ehEquipe(telefone)) {
    if (MODO === 'qr') return; // no modo QR não existe janela de 24h: conversa da equipe é ignorada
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

  if (!roboLigado) return; // robô desligado no painel: a equipe atende tudo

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
  if (MODO !== 'kapso') return res.status(200).send('ignorado (modo QR)'); // evita responder em dobro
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

const senhaOk = (v) => !SENHA_PAINEL || v === SENHA_PAINEL;
const nomeEquipe = (n) => (cfg.equipe.find((x) => semNove(x.numero) === semNove(n)) || {}).nome || n;

app.get('/conexao.json', async (req, res) => {
  if (!senhaOk(req.query.senha)) return res.status(401).json({ erro: 'senha' });
  const qr = wa.estado.qr ? await QRCode.toDataURL(wa.estado.qr, { width: 280, margin: 1 }) : null;
  res.set('Cache-Control', 'no-store').json({ status: wa.estado.status, qr, codigo: wa.estado.codigo });
});

app.post('/novo-qr', express.urlencoded({ extended: false }), async (req, res) => {
  if (!senhaOk(req.body.senha)) return res.status(401).send('Acesso negado');
  await wa.novoQR();
  res.redirect(303, `/?senha=${encodeURIComponent(req.body.senha || '')}`);
});

app.post('/codigo', express.urlencoded({ extended: false }), async (req, res) => {
  if (!senhaOk(req.body.senha)) return res.status(401).send('Acesso negado');
  const numero = process.env.NUMERO_LOJA_WHATSAPP || '553181116688'; // como está cadastrado no WhatsApp (sem o 9)
  try { await wa.pedirCodigo(numero); } catch (e) { console.error('Código:', e.message); }
  res.redirect(303, `/?senha=${encodeURIComponent(req.body.senha || '')}`);
});

app.post('/alternar', express.urlencoded({ extended: false }), (req, res) => {
  if (!senhaOk(req.body.senha)) return res.status(401).send('Acesso negado');
  roboLigado = req.body.ligar === '1';
  roboAlteradoEm = new Date();
  console.log(`🔘 Robô ${roboLigado ? 'LIGADO' : 'DESLIGADO'} pelo painel`);
  res.redirect(303, `/?senha=${encodeURIComponent(req.body.senha || '')}`);
});

app.get('/', async (req, res) => {
  if (!senhaOk(req.query.senha)) {
    return res.status(401).send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<body style="font-family:system-ui;background:#0b1220;color:#e6edf7;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0">
<form method="get" style="background:#121b2e;padding:24px;border-radius:16px;text-align:center"><h2>ZapCell · Painel</h2>
<input name="senha" type="password" placeholder="Senha" style="padding:12px;border-radius:10px;border:1px solid #23314f;background:#0b1220;color:#fff;font-size:16px"><br><br>
<button style="padding:12px 24px;border-radius:10px;border:0;background:#2563eb;color:#fff;font-size:16px">Entrar</button></form></body>`);
  }
  const tudoOk = MODO === 'qr' ? wa.estado.status === 'conectado' : Boolean(KAPSO_API_KEY && PHONE_NUMBER_ID && WEBHOOK_SECRET);
  let conexaoHtml = '';
  if (MODO === 'qr' && wa.estado.status === 'conectado') {
    conexaoHtml = `<div class="linha"><span>📱 WhatsApp da loja</span><span class="tag ok">conectado</span></div>`;
  } else if (MODO === 'qr') {
    const sh = `<input type="hidden" name="senha" value="${esc(req.query.senha || '')}">`;
    conexaoHtml = `<b>📱 Conectar o WhatsApp da loja</b> <span id="stConn" class="tag at" style="float:right">${esc(wa.estado.status)}</span>
<div style="background:#fff;border-radius:14px;padding:10px;margin:14px auto;width:300px;height:300px;display:flex;align-items:center;justify-content:center">
  <img id="qrImg" width="280" height="280" alt="QR Code" style="display:none"><span id="qrMsg" style="color:#333">Gerando QR…</span></div>
<form method="post" action="/novo-qr" style="margin:0">${sh}<button class="bt" style="background:#2563eb;margin-top:0">🔄 Atualizar QR Code</button></form>
<ol class="s" style="line-height:1.7"><li>No celular da ZapCell, abra o <b>WhatsApp Business</b></li><li>Toque em <b>⋮ → Dispositivos conectados → Conectar dispositivo</b></li><li>Aponte a câmera para o QR Code</li></ol>
<hr style="border:0;border-top:1px solid #23314f;margin:16px 0">
<b>🔑 Ou conecte com código (sem câmera)</b>
<div id="codBox" style="font-size:34px;font-weight:800;letter-spacing:4px;text-align:center;margin:12px 0;color:#6ee7b7">${wa.estado.codigo ? esc(wa.estado.codigo) : ''}</div>
<form method="post" action="/codigo" style="margin:0">${sh}<button class="bt lig" style="margin-top:0">🔑 Gerar código para ${esc(cfg.loja.whatsapp)}</button></form>
<ol class="s" style="line-height:1.7"><li>No celular: <b>⋮ → Dispositivos conectados → Conectar dispositivo</b></li><li>Toque em <b>Conectar com número de telefone</b></li><li>Digite o código que aparecer aqui (vale ~2 minutos)</li></ol>
<script>
(function(){
  var senha = ${JSON.stringify(String(req.query.senha || ''))};
  function at(){
    fetch('/conexao.json?senha=' + encodeURIComponent(senha)).then(function(r){return r.json();}).then(function(d){
      if (d.status === 'conectado') { location.reload(); return; }
      document.getElementById('stConn').textContent = d.status;
      var img = document.getElementById('qrImg'), msg = document.getElementById('qrMsg');
      if (d.qr) { if (img.getAttribute('src') !== d.qr) img.src = d.qr; img.style.display = 'block'; msg.style.display = 'none'; }
      else { img.style.display = 'none'; msg.style.display = 'block'; msg.textContent = d.status === 'conectando' ? 'Conectando… aguarde' : 'Gerando QR…'; }
      document.getElementById('codBox').textContent = d.codigo || '';
    }).catch(function(){});
  }
  at(); setInterval(at, 3000);
})();
</script>`;
  }
  const lista = avisosRecentes.map((a) =>
    `<div class="a"><small>${new Date(a.quando).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}</small><pre>${esc(a.texto.replace(/\*/g, ''))}</pre></div>`
  ).join('') || '<p class="s">Nenhum pedido ainda.</p>';
  const equipeHtml = NUMEROS_AVISOS.map((n) => {
    const ativo = MODO === 'qr' ? wa.estado.status === 'conectado' : (equipeAtivaAte.get(semNove(n)) || 0) > Date.now();
    return `<div class="linha"><span>👤 ${esc(nomeEquipe(n))}</span>${ativo
      ? '<span class="tag ok">recebendo avisos</span>'
      : '<span class="tag at">mandar "oi" para a loja</span>'}</div>`;
  }).join('');
  const senhaCampo = `<input type="hidden" name="senha" value="${esc(req.query.senha || '')}">`;
  res.send(`<!doctype html><html lang="pt-br"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">${MODO === 'qr' && wa.estado.status !== 'conectado' ? '' : '<meta http-equiv="refresh" content="30">'}
<title>ZapCell · Atendimento</title><style>
body{font-family:system-ui,sans-serif;background:#0b1220;color:#e6edf7;margin:0;padding:20px}
.c{max-width:560px;margin:auto}h1{font-size:20px;margin:4px 0 2px}.s{color:#9fb0cc;font-size:14px}
.card{background:#121b2e;border:1px solid #23314f;border-radius:18px;padding:20px;margin:14px 0}
.func{display:flex;align-items:center;gap:14px}.av{width:56px;height:56px;border-radius:50%;background:#1e3a8a;display:flex;align-items:center;justify-content:center;font-size:28px}
.st{font-size:22px;font-weight:800}.on{color:#2ee59d}.off{color:#ff6b6b}
.bt{width:100%;margin-top:16px;padding:16px;border:0;border-radius:14px;font-size:18px;font-weight:700;color:#fff;cursor:pointer}
.bt.des{background:#dc2626}.bt.lig{background:#16a34a}
.linha{display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid #1d2a44;font-size:15px}.linha:last-child{border:0}
.tag{font-size:12px;padding:4px 10px;border-radius:99px}.tag.ok{background:#064e3b;color:#6ee7b7}.tag.at{background:#4a3410;color:#fcd34d}
.a{background:#121b2e;border:1px solid #23314f;border-radius:12px;padding:10px 14px;margin:8px 0}
pre{white-space:pre-wrap;font-family:inherit;margin:4px 0 0}small{color:#9fb0cc}</style></head><body><div class="c">
<h1>ZapCell · Atendimento no WhatsApp</h1><div class="s">${esc(cfg.loja.whatsapp)}</div>

<div class="card">
  <div class="func"><div class="av">🧑‍💼</div><div>
    <div class="s">Funcionário virtual</div>
    <div class="st">${esc(cfg.atendente)} · <span class="${roboLigado ? 'on' : 'off'}">${roboLigado ? 'LIGADO' : 'DESLIGADO'}</span></div>
    <div class="s">${roboLigado ? 'Respondendo os clientes automaticamente' : 'Desligado: a equipe atende todos os clientes'}${roboAlteradoEm ? ' · alterado às ' + roboAlteradoEm.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }) : ''}</div>
  </div></div>
  <form method="post" action="/alternar">${senhaCampo}<input type="hidden" name="ligar" value="${roboLigado ? '0' : '1'}">
    <button class="bt ${roboLigado ? 'des' : 'lig'}">${roboLigado ? '⏸️ Desligar funcionário' : '▶️ Ligar funcionário'}</button></form>
  ${tudoOk || MODO === 'qr' ? '' : '<p class="s" style="color:#fcd34d">⚠️ Conexão com o WhatsApp incompleta — fale com o suporte.</p>'}
</div>
${conexaoHtml ? `<div class="card">${conexaoHtml}</div>` : ''}

<div class="card"><b>📣 Equipe que recebe os avisos</b>${equipeHtml || '<p class="s">Nenhum número cadastrado.</p>'}
${MODO === 'qr' ? '' : '<p class="s">Cada um manda um "oi" para o WhatsApp da loja 1 vez por dia para continuar recebendo.</p>'}</div>

<h2 style="font-size:16px">🛒 Últimos pedidos e chamados</h2>${lista}
</div></body></html>`);
});

// Testa a IA pelo navegador: /teste-ia?senha=SUA_SENHA&p=pergunta
app.get('/teste-ia', async (req, res) => {
  if (SENHA_PAINEL && req.query.senha !== SENHA_PAINEL) return res.status(401).send('Acesso negado');
  const resp = await perguntarIA('teste-painel', String(req.query.p || 'Vocês vendem tela de Galaxy A15?'));
  res.json({ ia: MODELO, resposta: resp || '(sem resposta — veja os logs)' });
});

// Diagnóstico da conexão com o WhatsApp (Kapso/Meta): /diagnostico?senha=SUA_SENHA
app.get('/diagnostico', async (req, res) => {
  if (!senhaOk(req.query.senha)) return res.status(401).send('Acesso negado');
  const h = { 'X-API-Key': KAPSO_API_KEY };
  const pega = async (url) => {
    try {
      const r = await fetch(url, { headers: h, signal: AbortSignal.timeout(15000) });
      const t = await r.text();
      let j; try { j = JSON.parse(t); } catch { j = t.slice(0, 500); }
      return { status: r.status, dados: j };
    } catch (e) { return { erro: e.message }; }
  };
  const campos = 'display_phone_number,verified_name,status,quality_rating,name_status,code_verification_status,platform_type,throughput,messaging_limit_tier,health_status';
  res.json({
    agora: new Date().toISOString(),
    numero_meta: await pega(`${KAPSO_BASE}/${PHONE_NUMBER_ID}?fields=${campos}`),
    numero_kapso: await pega(`https://api.kapso.ai/platform/v1/whatsapp/phone_numbers/${PHONE_NUMBER_ID}`),
    webhooks_kapso: await pega(`https://api.kapso.ai/platform/v1/whatsapp/phone_numbers/${PHONE_NUMBER_ID}/webhooks`),
  });
});

app.get('/saude', (_req, res) => res.json({ ok: true, modo: MODO, whatsapp: MODO === 'qr' ? wa.estado.status : 'kapso', ia: iaLigada() }));

if (MODO === 'qr') {
  wa.iniciar({
    onMensagem: (m) => atenderMensagem(m),
    onSaidaHumana: ({ telefone }) => {
      pausarPorAtendente(telefone);
      console.log(`👤 Atendente assumiu ${telefone} por ${cfg.pausaAtendenteMin} min`);
    },
  }).catch((e) => console.error('Erro ao iniciar WhatsApp:', e));
  // Render grátis "dorme" sem acesso: o próprio robô se visita a cada 10 min para continuar acordado
  const URL_PUBLICA = process.env.RENDER_EXTERNAL_URL || process.env.URL_PUBLICA;
  if (URL_PUBLICA) setInterval(() => fetch(`${URL_PUBLICA}/saude`).catch(() => {}), 10 * 60 * 1000);
}

app.listen(PORTA, () => {
  sis.carregarCatalogo(true).then((c) => console.log(`📦 Catálogo do sistema: ${c.length} itens`));
  console.log(`🤖 Robô ZapCell no ar na porta ${PORTA}`);
  console.log(`   Modo WhatsApp: ${MODO} | IA: ${MODELO}`);
});
