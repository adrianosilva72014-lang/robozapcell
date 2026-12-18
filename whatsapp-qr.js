// ============================================================
//  CONEXÃO COM O WHATSAPP PELO QR CODE (aparelho conectado)
//  Grátis e sem limite de mensagens. O celular da loja continua
//  funcionando normal; o robô entra como "aparelho conectado".
// ============================================================
const pino = require('pino');
const fs = require('fs');
const PASTA = process.env.PASTA_SESSAO || './sessao';
const { sessaoNoBanco, useBancoAuthState, apagarSessaoInteira } = require('./sessao-db');

const estado = { status: 'iniciando', qr: null, numero: null, desde: null, ultimoErro: null, codigo: null };
const enviadasPeloRobo = new Set();
const jidPorTelefone = new Map(); // telefone -> jid que o cliente usou (pode ser @lid)
const cacheOnWhatsApp = new Map();
let sock = null;
let B = null; // módulo baileys
let handlers = {};
let tentativas = 0;
let auth = null; // mesma sessão entre reconexões (só recria após logout)

const digitos = (jid) => String(jid || '').split('@')[0].split(':')[0].replace(/\D/g, '');
const ehPn = (jid) => /@s\.whatsapp\.net$/.test(jid || '');

function textoDe(m) {
  const msg = m.message || {};
  const inner = msg.ephemeralMessage?.message || msg.viewOnceMessage?.message || msg;
  return (
    inner.conversation ||
    inner.extendedTextMessage?.text ||
    inner.imageMessage?.caption ||
    inner.videoMessage?.caption ||
    inner.buttonsResponseMessage?.selectedDisplayText ||
    inner.listResponseMessage?.title ||
    ''
  );
}

function ignorar(jid) {
  return !jid || jid.endsWith('@g.us') || jid.endsWith('@broadcast') || jid.endsWith('@newsletter') || jid === 'status@broadcast';
}

async function iniciar(h) {
  handlers = h || handlers;
  if (!B) B = await import('@whiskeysockets/baileys');
  const makeWASocket = B.makeWASocket || B.default;
  const { DisconnectReason, fetchLatestBaileysVersion, Browsers, initAuthCreds, BufferJSON, proto } = B;

  if (!auth && sessaoNoBanco()) {
    auth = await useBancoAuthState({ initAuthCreds, BufferJSON, proto });
  } else if (!auth) {
    console.warn('⚠️ Sessão SEM banco: vai pedir QR de novo a cada reinício do servidor.');
    auth = await B.useMultiFileAuthState(PASTA);
  }

  let version;
  try { ({ version } = await fetchLatestBaileysVersion()); } catch { /* usa a padrão */ }

  sock = makeWASocket({
    auth: { creds: auth.state.creds, keys: B.makeCacheableSignalKeyStore(auth.state.keys, pino({ level: 'silent' })) },
    version,
    logger: pino({ level: 'warn' }),
    browser: Browsers.macOS('Google Chrome'),
    markOnlineOnConnect: false,
    syncFullHistory: false,
    generateHighQualityLinkPreview: false,
  });

  sock.ev.on('creds.update', auth.saveCreds);

  sock.ev.on('connection.update', async (u) => {
    if (u.qr) { estado.qr = u.qr; estado.status = 'aguardando QR'; }
    if (u.connection === 'open') {
      tentativas = 0;
      estado.qr = null; estado.codigo = null; estado.status = 'conectado'; estado.desde = new Date();
      estado.numero = digitos(sock.user?.id);
      console.log(`✅ WhatsApp conectado pelo QR: ${estado.numero}`);
    }
    if (u.connection === 'close') {
      const codigo = u.lastDisconnect?.error?.output?.statusCode;
      estado.ultimoErro = `${codigo || ''} ${u.lastDisconnect?.error?.message || ''}`.trim();
      estado.codigo = null;
      // "account" só existe depois que o celular aprovou a conexão (QR ou código)
      const pareado = Boolean(auth?.state?.creds?.account);
      const reiniciar = codigo === DisconnectReason.restartRequired; // normal logo após ler o QR
      if (codigo === DisconnectReason.loggedOut || (!pareado && !reiniciar)) {
        // sessão inválida ou que nunca terminou de conectar: começa do zero
        if (codigo === DisconnectReason.loggedOut) console.log('⚠️ Sessão recusada/desconectada. Gerando QR novo.');
        await resetarSessao();
        estado.status = 'aguardando QR';
        setTimeout(() => iniciar(), codigo === DisconnectReason.loggedOut ? 3000 : 1000);
      } else if (reiniciar) {
        estado.status = 'conectando';
        console.log('🔗 Celular aprovou a conexão, finalizando...');
        setTimeout(() => iniciar(), 500);
      } else {
        estado.status = 'reconectando';
        tentativas++;
        const espera = Math.min(3000 * tentativas, 60000);
        console.log(`🔄 Conexão caiu (${estado.ultimoErro}). Tentando de novo em ${espera / 1000}s`);
        setTimeout(() => iniciar(), espera);
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    for (const m of messages) {
      try { await tratar(m, type); } catch (e) { console.error('Erro na mensagem:', e); }
    }
  });
}

async function tratar(m, type) {
  const jid = m.key?.remoteJid;
  if (ignorar(jid)) return;
  const alt = m.key.remoteJidAlt || m.key.senderPn || '';
  const pnJid = ehPn(jid) ? jid : (ehPn(alt) ? alt : '');
  const telefone = digitos(pnJid || jid);
  if (!telefone) return;
  jidPorTelefone.set(telefone, jid);

  const quando = Number(m.messageTimestamp || 0) * 1000;
  const recente = !quando || Date.now() - quando < 5 * 60 * 1000;

  if (m.key.fromMe) {
    if (enviadasPeloRobo.has(m.key.id)) return; // foi o próprio robô
    if (!recente) return;                        // histórico antigo
    if (telefone === estado.numero) return;      // conversa consigo mesmo
    handlers.onSaidaHumana && (await handlers.onSaidaHumana({ telefone }));
    return;
  }
  if (type !== 'notify' || !recente) return;
  if (!m.message || m.message.protocolMessage || m.message.reactionMessage) return;

  const texto = textoDe(m);
  handlers.onMensagem && (await handlers.onMensagem({ telefone, texto, nome: m.pushName || 'sem nome', jid }));
}

async function resolverJid(para) {
  const num = String(para).replace(/\D/g, '');
  if (jidPorTelefone.has(num)) return jidPorTelefone.get(num);
  if (cacheOnWhatsApp.has(num)) return cacheOnWhatsApp.get(num);
  try {
    const [r] = await sock.onWhatsApp(num);
    if (r?.exists && r.jid) { cacheOnWhatsApp.set(num, r.jid); return r.jid; }
  } catch { /* segue */ }
  return `${num}@s.whatsapp.net`;
}

async function enviar(para, texto) {
  if (!sock || estado.status !== 'conectado') { console.log(`[WhatsApp desconectado] -> ${para}`); return false; }
  try {
    const jid = String(para).includes('@') ? para : await resolverJid(para);
    await sock.sendPresenceUpdate('composing', jid).catch(() => {});
    await new Promise((r) => setTimeout(r, Math.min(600 + texto.length * 6, 2000)));
    const r = await sock.sendMessage(jid, { text: texto });
    if (r?.key?.id) { enviadasPeloRobo.add(r.key.id); if (enviadasPeloRobo.size > 3000) enviadasPeloRobo.clear(); }
    return true;
  } catch (e) {
    console.error('Falha ao enviar:', e.message);
    return false;
  }
}

// Conectar com código (sem câmera): WhatsApp > Dispositivos conectados > Conectar com número de telefone
async function pedirCodigo(numero) {
  const num = String(numero || '').replace(/\D/g, '');
  if (!sock) throw new Error('WhatsApp ainda iniciando, tente em alguns segundos');
  if (estado.status === 'conectado') throw new Error('Já está conectado');
  const c = await sock.requestPairingCode(num);
  estado.codigo = c && c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : c;
  console.log('🔑 Código de conexão gerado');
  return estado.codigo;
}

async function resetarSessao() {
  try {
    if (sessaoNoBanco()) await apagarSessaoInteira();
    else fs.rmSync(PASTA, { recursive: true, force: true });
  } catch (e) { console.error('Reset sessão:', e.message); }
  auth = null;
}

// Força um QR novo (botão "Atualizar" do painel)
async function novoQR() {
  if (estado.status === 'conectado') return;
  try { sock?.end(new Error('novo QR pedido no painel')); } catch { /* ignora */ }
}

async function desconectar() {
  try { await sock?.logout(); } catch { /* ignora */ }
}

module.exports = { iniciar, enviar, estado, desconectar, pedirCodigo, novoQR };
