// ============================================================
//  LÓGICA DA CONVERSA
//  processar(...) devolve { respostas: [texto], aviso: texto|null, perguntarIA: bool }
// ============================================================
const cfg = require('./config');
const sis = require('./sistema');

const estados = new Map(); // chatId -> estado da conversa
const INATIVO_MS = 30 * 60 * 1000; // 30 min sem falar = volta pro começo

// ---------- utilidades ----------
function normalizar(t) {
  return (t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
}

function horaBrasilia(agora) {
  const p = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo', hour: 'numeric', hour12: false, weekday: 'short',
  }).formatToParts(agora);
  const hora = Number(p.find((x) => x.type === 'hour').value) % 24;
  const dias = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return { hora, dia: dias[p.find((x) => x.type === 'weekday').value] };
}

function lojaAberta(agora = new Date()) {
  const { hora, dia } = horaBrasilia(agora);
  return cfg.horario.dias.includes(dia) && hora >= cfg.horario.abre && hora < cfg.horario.fecha;
}

function saudacao(agora) {
  const { hora } = horaBrasilia(agora);
  if (hora < 12) return 'Bom dia';
  if (hora < 18) return 'Boa tarde';
  return 'Boa noite';
}

const L = cfg.loja;

// ---------- textos ----------
function textoMenu(agora, comSaudacao = true) {
  const topo = comSaudacao
    ? `${saudacao(agora)}! 👋 Aqui é o *${cfg.atendente}*, da *${L.nome}*.\n_${L.slogan}_\n\n`
    : '';
  const fechado = lojaAberta(agora)
    ? ''
    : `🌙 _Estamos fora do horário (${cfg.horario.texto}). Pode deixar seu pedido que respondemos assim que abrirmos._\n\n`;
  return (
    topo + fechado +
    'Como posso ajudar? Responda com o *número*:\n\n' +
    '*1* – 🔎 Consultar peça e preço\n' +
    '*2* – 🛒 Fazer um pedido\n' +
    '*3* – 🔧 Acompanhar meu conserto\n' +
    '*4* – 📍 Endereço e horário\n' +
    '*5* – 🙋 Falar com a equipe\n' +
    '*6* – 🛠️ Serviços de assistência técnica\n\n' +
    '_Ou escreva direto o que procura, ex.: *tela A15*. Digite *0* para voltar ao menu._'
  );
}

function textoCategorias() {
  const linhas = cfg.categorias.map((c) => `${c.emoji} *${c.nome}*\n    ${c.detalhe}`).join('\n\n');
  return `📦 *Nossas peças*\n\n${linhas}\n\nMe diga a peça e o modelo (ex.: *bateria Moto G54*) que eu procuro pra você.`;
}

function textoEndereco() {
  return (
    `📍 *${L.nome}*\n${L.endereco}\n🗺️ ${L.mapa}\n\n` +
    `🕘 Horário: *${cfg.horario.texto}*\n📧 ${L.email}\n🌐 ${L.site}\n\n` +
    'Venha até a loja! 😉  Digite *0* para o menu.'
  );
}

const PERGUNTA_BUSCA = '🔎 Me diga *a peça e o modelo* do aparelho.\nEx.: *tela A15*, *bateria Moto G54*, *conector Redmi Note 13*';

// ---------- estado ----------
function pegarEstado(chatId, agora) {
  let e = estados.get(chatId);
  if (!e || agora - e.ultima > INATIVO_MS) {
    e = { etapa: 'novo', pedido: {}, os: {}, resultados: [], pausadoAte: e ? e.pausadoAte : 0, ultima: agora };
    estados.set(chatId, e);
  }
  e.ultima = agora;
  return e;
}

function pausarPorAtendente(chatId, agora = Date.now()) {
  const e = pegarEstado(chatId, agora);
  e.pausadoAte = agora + cfg.pausaAtendenteMin * 60 * 1000;
  e.etapa = 'menu';
}

function pareceBuscaDePeca(n) {
  return /\b(tela|display|frontal|lcd|oled|amoled|incell|bateria|conector|placa de carga|dock|camera|lente|tampa|aro|flex|alto ?falante|microfone|botao|vidro|carcaca|ferramenta|multimetro|chave|manta)\b/.test(n);
}

function resumoPedido(p) {
  return (
    `• Item: *${p.item}*\n` +
    (p.preco ? `• Preço de referência: *${sis.brl(p.preco)}* (un.)\n` : '') +
    `• Quantidade: *${p.qtd}*\n` +
    `• Nome/loja: *${p.nome || '—'}*\n` +
    `• Entrega: *${p.entrega}*`
  );
}

// ============================================================
//  FUNÇÃO PRINCIPAL (assíncrona: consulta o sistema da loja)
// ============================================================
async function processar(chatId, textoOriginal, agora = Date.now(), contato = '', telefone = '') {
  const out = { respostas: [], aviso: null, perguntarIA: false };
  const e = pegarEstado(chatId, agora);
  const n = normalizar(textoOriginal);

  // Equipe assumiu a conversa: fica quieto
  if (e.pausadoAte > agora) {
    if (n === 'menu' || n === '0') e.pausadoAte = 0; else return out;
  }

  if (['0', 'menu', 'inicio', 'voltar', 'cancelar'].includes(n)) {
    e.etapa = 'menu'; e.pedido = {}; e.os = {}; e.resultados = [];
    out.respostas.push(textoMenu(agora, false));
    return out;
  }

  if (e.etapa === 'novo') {
    e.etapa = 'menu';
    if (await tentarAtalho(e, n, textoOriginal, agora, contato, out)) return out;
    out.respostas.push(textoMenu(agora, true));
    return out;
  }

  switch (e.etapa) {
    // ----------------- BUSCA NO CATÁLOGO -----------------
    case 'busca':
      await buscar(e, textoOriginal, out);
      return out;

    case 'escolha': {
      const num = /^\d{1,2}$/.test(n) ? Number(n) : null;
      if (num && num >= 1 && num <= e.resultados.length) {
        const p = e.resultados[num - 1];
        e.pedido = { item: p.nome, preco: p.preco || 0, disponivel: p.disponivel };
        e.etapa = 'pedido_qtd';
        out.respostas.push(`👍 *${p.nome}*\n\n🔢 Quantas unidades?`);
        return out;
      }
      if (num === e.resultados.length + 1) { // "não é nenhum desses"
        e.pedido = { item: e.ultimaBusca, preco: 0 };
        e.etapa = 'pedido_qtd';
        out.respostas.push(`Sem problema! Vou passar como *consulta* para a equipe: "${e.ultimaBusca}".\n\n🔢 Quantas unidades?`);
        return out;
      }
      // Qualquer outro texto = nova busca
      await buscar(e, textoOriginal, out);
      return out;
    }

    // ----------------- PEDIDO -----------------
    case 'pedido_qtd': {
      const num = (n.match(/\d+/) || [])[0];
      if (!num || Number(num) < 1) { out.respostas.push('Me diga só o número, por favor (ex.: *1*, *5*, *10*).'); return out; }
      e.pedido.qtd = Math.min(Number(num), 999);
      e.etapa = 'pedido_nome';
      out.respostas.push('🏪 Qual o *seu nome ou o nome da sua loja*? (se preferir, digite *pular*)');
      return out;
    }

    case 'pedido_nome':
      e.pedido.nome = n === 'pular' ? '' : textoOriginal.trim().slice(0, 80);
      e.etapa = 'pedido_entrega';
      out.respostas.push('🚚 Como prefere receber?\n\n*1* – Retirar na loja\n*2* – Receber por envio');
      return out;

    case 'pedido_entrega': {
      if (n === '1' || n.includes('retir')) e.pedido.entrega = cfg.entrega[0];
      else if (n === '2' || n.includes('envi') || n.includes('entreg')) e.pedido.entrega = cfg.entrega[1];
      else { out.respostas.push('Responda *1* (retirar na loja) ou *2* (receber por envio).'); return out; }
      await finalizarPedido(e, agora, contato, telefone, out);
      return out;
    }

    // ----------------- CONSERTO / OS -----------------
    case 'os_numero': {
      const num = (textoOriginal.match(/\d+/) || [])[0];
      if (!num) { out.respostas.push('Digite o *número da OS* (está na sua via).'); return out; }
      e.os.numero = num;
      e.etapa = 'os_tel';
      out.respostas.push('📞 Agora os *4 últimos números* do telefone que você deixou na loja.');
      return out;
    }

    case 'os_tel': {
      const dig = n.replace(/\D/g, '');
      if (dig.length < 4) { out.respostas.push('Preciso dos *4 últimos números* do telefone (ex.: 7112).'); return out; }
      e.os.tel = dig.slice(-4);
      e.etapa = 'menu';
      if (sis.ligado()) {
        const r = await sis.consultarOS(e.os.numero, e.os.tel);
        out.respostas.push(sis.textoOS(r) + '\n\nPrecisa de mais alguma coisa? *5* fala com a equipe · *0* menu');
        if (!r.ok && r.motivo !== 'nao_encontrada' && r.motivo !== 'invalido') {
          out.aviso = `🔧 *Cliente consultando conserto*\nCliente: ${contato || chatId}\nOS: ${e.os.numero} | Final tel.: ${e.os.tel}\n(o sistema não respondeu — confira no WhatsApp da loja)`;
        }
      } else {
        out.respostas.push(`🔧 Certo! OS *${e.os.numero}* (final *${e.os.tel}*). Já avisei a equipe técnica, eles te respondem por aqui.`);
        out.aviso = `🔧 *Consulta de conserto*\nCliente: ${contato || chatId}\nOS: ${e.os.numero} | Final tel.: ${e.os.tel}`;
      }
      e.os = {};
      return out;
    }

    // ----------------- MENU -----------------
    case 'menu':
    default: {
      if (n === '1' || n === '2') { e.etapa = 'busca'; out.respostas.push(PERGUNTA_BUSCA); return out; }
      if (n === '3') { iniciarOS(e, out); return out; }
      if (n === '4') { out.respostas.push(textoEndereco()); return out; }
      if (n === '5') { chamarAtendente(e, agora, contato, chatId, textoOriginal, out); return out; }
      if (n === '6') { out.respostas.push(sis.textoServicos()); return out; }
      if (await tentarAtalho(e, n, textoOriginal, agora, contato, out)) return out;
      out.perguntarIA = true;
      return out;
    }
  }
}

async function buscar(e, texto, out) {
  e.ultimaBusca = texto.trim().slice(0, 140);
  if (!sis.ligado()) {
    e.pedido = { item: e.ultimaBusca, preco: 0 };
    e.etapa = 'pedido_qtd';
    out.respostas.push(`🛒 Anotado: *${e.ultimaBusca}*.\n\n🔢 Quantas unidades?`);
    return;
  }
  const achados = await sis.buscarPecas(texto, 5);
  e.resultados = achados;
  if (!achados.length) {
    e.pedido = { item: e.ultimaBusca, preco: 0 };
    e.etapa = 'pedido_qtd';
    out.respostas.push(
      `🔎 Não achei *"${e.ultimaBusca}"* no catálogo online, mas pode ser *peça sob consulta*.\n` +
      'Vou passar para a equipe verificar.\n\n🔢 Quantas unidades?\n\n_(ou digite *0* para voltar)_'
    );
    return;
  }
  e.etapa = 'escolha';
  const linhas = achados.map((p, i) => sis.linhaPeca(p, i + 1)).join('\n\n');
  out.respostas.push(
    `🔎 Encontrei isto:\n\n${linhas}\n\n*${achados.length + 1}.* Não é nenhum desses\n\n` +
    '👉 Responda o *número* para pedir, ou escreva outra busca.\n' +
    `_${cfg.avisoPreco}_`
  );
}

async function finalizarPedido(e, agora, contato, telefone, out) {
  const p = e.pedido;
  const tipo = p.preco ? 'pedido' : 'consulta';
  let lancado = false;
  if (sis.ligado()) {
    const r = await sis.lancarPedido({
      nome: p.nome,
      telefone,
      itens: [{ nome: p.item, qtd: p.qtd, preco: p.preco || 0 }],
      obs: `Via WhatsApp (${cfg.atendente}) · ${p.entrega}`,
      tipo,
    });
    lancado = Boolean(r && r.ok);
  }
  out.respostas.push(
    `✅ *${tipo === 'pedido' ? 'Pedido recebido' : 'Consulta recebida'}!*\n\n` + resumoPedido(p) + '\n\n' +
    (lojaAberta(agora)
      ? 'A equipe já foi avisada e te confirma aqui preço final, estoque e pagamento. 🙌'
      : `Estamos fora do horário (${cfg.horario.texto}). Assim que abrirmos a equipe te confirma tudo por aqui. 🙌`) +
    '\n\nQuer mais alguma peça? Digite *1*. Menu: *0*.'
  );
  out.aviso =
    `🛒 *NOVO ${tipo === 'pedido' ? 'PEDIDO' : 'PEDIDO DE CONSULTA'} – WhatsApp da ZapCell*\n` +
    `Cliente: ${contato || '—'}\n` + resumoPedido(p) +
    (lancado ? '\n\n📋 Já está no sistema em *Pedidos do site*.' : '') +
    '\n\n👉 Abre o WhatsApp da loja para atender o cliente.';
  e.pedido = {}; e.resultados = []; e.etapa = 'menu';
}

function iniciarOS(e, out) {
  e.os = {};
  e.etapa = 'os_numero';
  out.respostas.push('🔧 *Acompanhe o seu conserto*\n\nDigite o *número da OS* (está na sua via).');
}

function chamarAtendente(e, agora, contato, chatId, texto, out) {
  e.pausadoAte = agora + cfg.pausaAtendenteMin * 60 * 1000;
  e.etapa = 'menu';
  out.respostas.push(
    lojaAberta(agora)
      ? '🙋 Certo! Já chamei alguém da equipe, te respondem aqui em instantes.\n\n_(Se quiser voltar ao menu, digite *menu*.)_'
      : `🙋 Anotado! Estamos fora do horário (${cfg.horario.texto}), mas a equipe te responde assim que abrirmos.\n\n_(Para voltar ao menu, digite *menu*.)_`
  );
  out.aviso = `🙋 *CLIENTE PEDIU ATENDIMENTO*\nCliente: ${contato || chatId}\nÚltima msg: "${texto}"\n\n👉 Abre o WhatsApp da loja para atender.`;
}

// Entende frases soltas ("tem tela do A15?", "onde fica?", "minha OS")
async function tentarAtalho(e, n, texto, agora, contato, out) {
  if (/(atendente|humano|pessoa|falar com alguem|vendedor|tecnico)/.test(n)) {
    chamarAtendente(e, agora, contato, '', texto, out); return true;
  }
  if (/(conserto|minha os|numero da os|\bos \d|ordem de servico|meu aparelho|ficou pronto|esta pronto)/.test(n)) {
    iniciarOS(e, out); return true;
  }
  if (/(endereco|onde fica|localizacao|horario|que horas|aberto|abre|fecha|como chego)/.test(n)) {
    out.respostas.push(textoEndereco()); return true;
  }
  if (/(servico|assistencia|trocar a tela|troca de tela|troca de bateria|pelicula|reparo)/.test(n) && !/\d/.test(n)) {
    out.respostas.push(sis.textoServicos()); return true;
  }
  if (pareceBuscaDePeca(n)) { await buscar(e, texto, out); return true; }
  if (/(categoria|catalogo|o que voces vendem|produtos|pecas)/.test(n)) {
    out.respostas.push(textoCategorias()); return true;
  }
  if (/^(oi+|ola|opa|bom dia|boa tarde|boa noite|e ai|eai|hey|hello)\b/.test(n)) {
    out.respostas.push(textoMenu(agora, true)); return true;
  }
  return false;
}

module.exports = { processar, pausarPorAtendente, lojaAberta, textoMenu, normalizar };
