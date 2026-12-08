// ============================================================
//  INTEGRAÇÃO COM O SISTEMA DA ZAPCELL (Supabase)
//  Usa as MESMAS funções públicas que o site zapcell.netlify.app usa:
//    site_produtos()  -> catálogo (nome, preço, categoria, modelo, disponível)
//    site_os()        -> situação do conserto (nº OS + 4 últimos do telefone)
//    site_pedido()    -> lança o pedido/consulta no sistema ("Pedidos do site")
//  A chave é a pública (publishable), a mesma do site.
// ============================================================
const cfg = require('./config');

const URL_BASE = process.env.ZAPCELL_SUPABASE_URL || 'https://ppepmxlzxotjydfnyyhp.supabase.co';
const CHAVE = process.env.ZAPCELL_SUPABASE_KEY || '';

let catalogo = [];
let catalogoEm = 0;
const CACHE_MS = 10 * 60 * 1000;

function ligado() { return Boolean(CHAVE); }

async function rpc(fn, args = {}) {
  const r = await fetch(`${URL_BASE}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { apikey: CHAVE, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error(`${fn} ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

const norm = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const brl = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

async function carregarCatalogo(forcar = false) {
  if (!ligado()) return [];
  if (!forcar && catalogo.length && Date.now() - catalogoEm < CACHE_MS) return catalogo;
  try {
    const lista = await rpc('site_produtos');
    if (Array.isArray(lista)) {
      catalogo = lista.map((p) => ({ ...p, _busca: norm(`${p.nome} ${p.modelo} ${p.categoria}`) }));
      catalogoEm = Date.now();
    }
  } catch (e) {
    console.error('Catálogo falhou:', e.message);
  }
  return catalogo;
}

// Palavras que não ajudam na busca
const IGNORAR = new Set(['tem', 'voce', 'voces', 'vcs', 'vc', 'do', 'da', 'de', 'para', 'pra', 'o', 'a', 'um', 'uma',
  'quanto', 'custa', 'preco', 'valor', 'qual', 'quero', 'queria', 'gostaria', 'preciso', 'e', 'no', 'na', 'com', 'celular',
  'peca', 'pecas', 'ai', 'ola', 'oi', 'bom', 'dia', 'tarde', 'noite', 'por', 'favor', 'se', 'que', 'ja', 'estoque', 'disponivel']);

const SINONIMOS = {
  display: 'tela', frontal: 'tela', lcd: 'tela', touch: 'tela',
  carga: 'conector', dock: 'conector',
  lente: 'camera', cam: 'camera',
};

function termos(texto) {
  return norm(texto)
    .replace(/[^a-z0-9+ ]/g, ' ')
    .split(/\s+/)
    .filter((t) => t && !IGNORAR.has(t))
    .map((t) => SINONIMOS[t] || t);
}

// Busca no catálogo: retorna os itens que mais combinam
async function buscarPecas(texto, limite = 5) {
  const lista = await module.exports.carregarCatalogo();
  const ts = termos(texto);
  if (!ts.length || !lista.length) return [];
  const pontuados = [];
  for (const p of lista) {
    let pontos = 0;
    let numerosOk = true;
    for (const t of ts) {
      if (p._busca.includes(t)) pontos += /\d/.test(t) ? 3 : 1;
      else if (/\d/.test(t)) numerosOk = false; // "a15" tem que bater
    }
    if (pontos > 0 && numerosOk) pontuados.push({ p, pontos: pontos + (p.disponivel ? 0.5 : 0) });
  }
  pontuados.sort((a, b) => b.pontos - a.pontos);
  const melhor = pontuados[0]?.pontos || 0;
  return pontuados.filter((x) => x.pontos >= melhor - 1).slice(0, limite).map((x) => x.p);
}

function linhaPeca(p, i) {
  const preco = cfg.sistema.mostrarPreco && p.preco > 0 ? ` – ${brl(p.preco)}` : '';
  const disp = p.disponivel ? '✅ disponível' : '⏳ sob consulta';
  return `*${i}.* ${p.nome}${preco}\n    ${disp}`;
}

// Consulta de conserto
const STATUS = {
  analise: '🔍 Em análise',
  orcamento: '📝 Orçamento enviado',
  aprovado: '👍 Aprovado, em conserto',
  conserto: '🔧 Em conserto',
  manutencao: '🔧 Em conserto',
  aguardando_peca: '📦 Aguardando peça',
  aguardando: '⏳ Aguardando',
  pronto: '✅ Pronto para retirada',
  entregue: '📤 Entregue',
  cancelado: '❌ Cancelado',
};

function dataBR(v) {
  if (!v) return '';
  const iso = String(v).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;
  const d = /^\d+$/.test(String(v)) ? new Date(Number(v)) : new Date(v);
  if (isNaN(d)) return String(v);
  return d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}

async function consultarOS(numero, fim) {
  if (!ligado()) return { ok: false, motivo: 'desligado' };
  try {
    return await rpc('site_os', { p_numero: Number(numero), p_fim: String(fim) });
  } catch (e) {
    console.error('OS falhou:', e.message);
    return { ok: false, motivo: 'erro' };
  }
}

function textoOS(r) {
  if (!r.ok) {
    const m = {
      nao_encontrada: '😕 Não encontrei essa OS com esse final de telefone. Confere o número na sua via e os 4 últimos do telefone que você deixou na loja.',
      invalido: 'O número da OS ou o final do telefone parece incorreto. Confere e me manda de novo.',
      bloqueado: 'Muitas tentativas para essa OS. Já chamei a equipe para te ajudar por aqui. 🙏',
    };
    return m[r.motivo] || 'Não consegui consultar o sistema agora. Já avisei a equipe, eles te respondem por aqui. 🙏';
  }
  const st = STATUS[norm(r.status).replace(/\s+/g, '_')] || (r.status ? `• ${r.status}` : '• Em andamento');
  return (
    `🔧 *OS ${r.numero}*${r.nome ? ` – ${r.nome}` : ''}\n` +
    (r.aparelho ? `📱 Aparelho: *${r.aparelho}*\n` : '') +
    `📌 Situação: *${st}*\n` +
    (r.previsao ? `🗓️ Previsão: *${dataBR(r.previsao)}*\n` : '') +
    (r.garantia_ate ? `🛡️ Garantia até: *${dataBR(r.garantia_ate)}*\n` : '')
  ).trim();
}

// Lança no sistema (aparece em "Pedidos do site")
async function lancarPedido({ nome, telefone, itens, obs, tipo }) {
  if (!ligado()) return { ok: false, motivo: 'desligado' };
  let tel = String(telefone || '').replace(/\D/g, '');
  if (tel.length > 13) tel = tel.slice(-13);
  try {
    return await rpc('site_pedido', {
      p_nome: nome || '',
      p_telefone: tel.length >= 10 ? tel : '',
      p_itens: itens,
      p_obs: obs || '',
      p_tipo: tipo === 'pedido' ? 'pedido' : 'consulta',
    });
  } catch (e) {
    console.error('Pedido falhou:', e.message);
    return { ok: false, motivo: 'erro' };
  }
}

function textoServicos() {
  const s = cfg.servicos.map((x) =>
    `• *${x.nome}*` + (cfg.sistema.mostrarPreco && x.preco ? ` – a partir de ${brl(x.preco)}` : '') +
    (x.garantia ? ` _(garantia ${x.garantia} dias)_` : '')
  ).join('\n');
  return `🔧 *Assistência técnica – serviços*\n\n${s}\n\n💬 O valor final depende do modelo do aparelho e é confirmado no orçamento.\n\nPara agendar ou tirar dúvida, digite *5* que alguém da equipe te atende.`;
}

module.exports = { ligado, carregarCatalogo, buscarPecas, linhaPeca, consultarOS, textoOS, lancarPedido, textoServicos, brl };
