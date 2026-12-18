// ============================================================
//  SESSÃO DO WHATSAPP GUARDADA NO BANCO (Supabase)
//  O Render grátis apaga os arquivos a cada reinício; guardando a
//  sessão no banco o robô não pede QR Code de novo.
//  Tabela: public.robo_sessao (id text primary key, dados text, atualizado timestamptz)
//  Acesso só com a chave SECRETA (fica só no servidor).
// ============================================================
const URL_BASE = process.env.SESSAO_SUPABASE_URL || process.env.ZAPCELL_SUPABASE_URL || '';
const CHAVE = process.env.SESSAO_SUPABASE_KEY || '';
const TABELA = process.env.SESSAO_TABELA || 'robo_sessao';

function sessaoNoBanco() { return Boolean(URL_BASE && CHAVE); }

const H = () => ({ apikey: CHAVE, Authorization: `Bearer ${CHAVE}`, 'Content-Type': 'application/json' });

async function carregarTudo() {
  const mapa = new Map();
  let ini = 0;
  for (;;) {
    const r = await fetch(`${URL_BASE}/rest/v1/${TABELA}?select=id,dados&order=id`, {
      headers: { ...H(), Range: `${ini}-${ini + 999}` },
    });
    if (!r.ok) throw new Error(`Sessão: leitura ${r.status} ${(await r.text()).slice(0, 200)}`);
    const linhas = await r.json();
    for (const l of linhas) mapa.set(l.id, l.dados);
    if (linhas.length < 1000) break;
    ini += 1000;
  }
  return mapa;
}

async function gravar(linhas) {
  for (let i = 0; i < linhas.length; i += 200) {
    const parte = linhas.slice(i, i + 200);
    const r = await fetch(`${URL_BASE}/rest/v1/${TABELA}`, {
      method: 'POST',
      headers: { ...H(), Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(parte.map(([id, dados]) => ({ id, dados, atualizado: new Date().toISOString() }))),
    });
    if (!r.ok) console.error('Sessão: gravação falhou', r.status, (await r.text()).slice(0, 200));
  }
}

async function apagar(ids) {
  for (let i = 0; i < ids.length; i += 100) {
    const lista = ids.slice(i, i + 100).map((x) => `"${String(x).replace(/"/g, '')}"`).join(',');
    const r = await fetch(`${URL_BASE}/rest/v1/${TABELA}?id=in.(${encodeURIComponent(lista)})`, { method: 'DELETE', headers: H() });
    if (!r.ok) console.error('Sessão: exclusão falhou', r.status, (await r.text()).slice(0, 200));
  }
}

async function apagarSessaoInteira() {
  const r = await fetch(`${URL_BASE}/rest/v1/${TABELA}?id=neq.__nada__`, { method: 'DELETE', headers: H() });
  if (!r.ok) console.error('Sessão: limpar falhou', r.status);
}

// Mesmo formato do useMultiFileAuthState do Baileys, mas no banco
async function useBancoAuthState({ initAuthCreds, BufferJSON, proto }) {
  const cache = await carregarTudo();
  const ler = (k) => (cache.has(k) ? JSON.parse(cache.get(k), BufferJSON.reviver) : null);

  // grava em lote a cada 1,5 s para não martelar o banco
  const pendGravar = new Map();
  const pendApagar = new Set();
  let timer = null;
  const agendar = () => {
    if (timer) return;
    timer = setTimeout(async () => {
      timer = null;
      const g = [...pendGravar.entries()]; pendGravar.clear();
      const a = [...pendApagar]; pendApagar.clear();
      try { if (g.length) await gravar(g); if (a.length) await apagar(a); } catch (e) { console.error('Sessão:', e.message); }
    }, 1500);
  };
  const escrever = (k, valor) => {
    if (valor === null || valor === undefined) {
      cache.delete(k); pendGravar.delete(k); pendApagar.add(k);
    } else {
      const txt = JSON.stringify(valor, BufferJSON.replacer);
      cache.set(k, txt); pendApagar.delete(k); pendGravar.set(k, txt);
    }
    agendar();
  };

  const creds = ler('creds') || initAuthCreds();
  return {
    novaSessao: !cache.has('creds'),
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const data = {};
          for (const id of ids) {
            let v = ler(`${type}-${id}`);
            if (type === 'app-state-sync-key' && v) v = proto.Message.AppStateSyncKeyData.fromObject(v);
            if (v !== null && v !== undefined) data[id] = v;
          }
          return data;
        },
        set: async (data) => {
          for (const type in data) for (const id in data[type]) escrever(`${type}-${id}`, data[type][id]);
        },
      },
    },
    saveCreds: async () => escrever('creds', creds),
  };
}

module.exports = { sessaoNoBanco, useBancoAuthState, apagarSessaoInteira };
