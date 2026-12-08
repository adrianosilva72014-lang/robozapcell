// ============================================================
//  LÓGICA DA CONVERSA (não depende do WhatsApp — dá pra testar)
// ============================================================
const cfg = require('./config');

const estados = new Map(); // chatId -> estado da conversa
const INATIVO_MS = 30 * 60 * 1000; // 30 min sem falar = volta pro começo

// ---------- utilidades ----------
function normalizar(t) {
  return (t || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim();
}

function horaBrasilia(agora) {
  const p = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo', hour: 'numeric', hour12: false, weekday: 'short',
  }).formatToParts(agora);
  const hora = Number(p.find((x) => x.type === 'hour').value) % 24;
  const dias = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const dia = dias[p.find((x) => x.type === 'weekday').value];
  return { hora, dia };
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

// ---------- textos ----------
const L = cfg.loja;

function textoMenu(agora, comSaudacao = true) {
  const topo = comSaudacao
    ? `${saudacao(agora)}! 👋 Aqui é o atendimento automático da *${L.nome}*.\n_${L.slogan}_\n\n`
    : '';
  const fechado = lojaAberta(agora)
    ? ''
    : `🌙 _Estamos fora do horário (${cfg.horario.texto}). Pode deixar seu pedido que respondemos assim que abrirmos._\n\n`;
  return (
    topo + fechado +
    'Como posso ajudar? Responda com o *número*:\n\n' +
    '*1* – 📦 Ver categorias de peças\n' +
    '*2* – 🛒 Pedir / consultar uma peça\n' +
    '*3* – 🔧 Acompanhar meu conserto\n' +
    '*4* – 📍 Endereço e horário\n' +
    '*5* – 🙋 Falar com um atendente\n\n' +
    '_A qualquer momento digite *0* para voltar a este menu._'
  );
}

function textoCategorias() {
  const linhas = cfg.categorias.map((c) => `${c.emoji} *${c.nome}*\n    ${c.detalhe}`).join('\n\n');
  return (
    `📦 *Nossas peças*\n\n${linhas}\n\n` +
    `💬 ${cfg.avisoPreco}\n\n` +
    'Quer consultar alguma? Digite *2*.'
  );
}

function textoEndereco() {
  return (
    `📍 *${L.nome}*\n${L.endereco}\n🗺️ ${L.mapa}\n\n` +
    `🕘 Horário: *${cfg.horario.texto}*\n` +
    `📧 ${L.email}\n🌐 ${L.site}\n\n` +
    'Venha até a loja! 😉  Digite *0* para o menu.'
  );
}

// ---------- estado ----------
function pegarEstado(chatId, agora) {
  let e = estados.get(chatId);
  if (!e || agora - e.ultima > INATIVO_MS) {
    e = { etapa: 'novo', pedido: {}, os: {}, pausadoAte: e ? e.pausadoAte : 0, ultima: agora };
    estados.set(chatId, e);
  }
  e.ultima = agora;
  return e;
}

// Chamado quando o ATENDENTE (o próprio número da loja) manda mensagem num chat
function pausarPorAtendente(chatId, agora = Date.now()) {
  const e = pegarEstado(chatId, agora);
  e.pausadoAte = agora + cfg.pausaAtendenteMin * 60 * 1000;
  e.etapa = 'menu';
}

function detectarPeca(n) {
  if (/\b(tela|display|frontal|lcd|oled|amoled|incell)/.test(n)) return 'Tela / display';
  if (/\bbateria/.test(n)) return 'Bateria';
  if (/\b(conector|placa de carga|carga|dock)/.test(n)) return 'Conector / placa de carga';
  if (/\b(camera|lente)/.test(n)) return 'Câmera / lente';
  if (/\b(ferramenta|multimetro|chave|manta)/.test(n)) return 'Ferramenta';
  return null;
}

function resumoPedido(p) {
  return (
    `• Peça: *${p.peca}*\n` +
    `• Modelo: *${p.modelo}*\n` +
    `• Quantidade: *${p.qtd}*\n` +
    `• Nome/loja: *${p.nome || '—'}*\n` +
    `• Entrega: *${p.entrega}*`
  );
}

// ============================================================
//  FUNÇÃO PRINCIPAL
//  Retorna { respostas: [texto], aviso: texto|null, perguntarIA: bool }
// ============================================================
function processar(chatId, textoOriginal, agora = Date.now(), contato = '') {
  const out = { respostas: [], aviso: null, perguntarIA: false };
  const e = pegarEstado(chatId, agora);
  const n = normalizar(textoOriginal);

  // Atendente humano assumiu a conversa: robô fica quieto
  if (e.pausadoAte > agora) {
    if (n === 'menu' || n === '0') { e.pausadoAte = 0; } else return out;
  }

  // Comandos globais
  if (['0', 'menu', 'inicio', 'voltar', 'cancelar'].includes(n)) {
    e.etapa = 'menu'; e.pedido = {}; e.os = {};
    out.respostas.push(textoMenu(agora, false));
    return out;
  }

  // Primeira mensagem da conversa
  if (e.etapa === 'novo') {
    e.etapa = 'menu';
    // Se a pessoa já chegou perguntando algo específico, tenta atender direto
    const direto = tentarAtalho(e, n, textoOriginal, agora, contato, out);
    if (direto) return out;
    out.respostas.push(textoMenu(agora, true));
    return out;
  }

  switch (e.etapa) {
    // ----------------- PEDIDO -----------------
    case 'pedido_peca':
      e.pedido.peca = textoOriginal.trim();
      e.etapa = 'pedido_modelo';
      out.respostas.push('📱 Qual o *modelo do aparelho*? (ex.: Galaxy A15, Moto G54, Redmi Note 13, iPhone 13)');
      return out;

    case 'pedido_modelo':
      e.pedido.modelo = textoOriginal.trim();
      e.etapa = 'pedido_qtd';
      out.respostas.push('🔢 Qual a *quantidade*?');
      return out;

    case 'pedido_qtd': {
      const num = (n.match(/\d+/) || [])[0];
      if (!num || Number(num) < 1) {
        out.respostas.push('Me diga só o número, por favor (ex.: *1*, *5*, *10*).');
        return out;
      }
      e.pedido.qtd = Number(num);
      e.etapa = 'pedido_nome';
      out.respostas.push('🏪 Qual o *seu nome ou o nome da sua loja*? (se preferir não dizer, digite *pular*)');
      return out;
    }

    case 'pedido_nome':
      e.pedido.nome = n === 'pular' ? '' : textoOriginal.trim();
      e.etapa = 'pedido_entrega';
      out.respostas.push('🚚 Como prefere receber?\n\n*1* – Retirar na loja\n*2* – Receber por envio');
      return out;

    case 'pedido_entrega': {
      if (n === '1' || n.includes('retir')) e.pedido.entrega = cfg.entrega[0];
      else if (n === '2' || n.includes('envi') || n.includes('entreg')) e.pedido.entrega = cfg.entrega[1];
      else { out.respostas.push('Responda *1* (retirar na loja) ou *2* (receber por envio).'); return out; }

      const p = e.pedido;
      out.respostas.push(
        '✅ *Pedido recebido!*\n\n' + resumoPedido(p) + '\n\n' +
        `💬 ${cfg.avisoPreco}\n\n` +
        (lojaAberta(agora)
          ? 'Um atendente vai te responder aqui em instantes com preço e disponibilidade. 🙌'
          : `Estamos fora do horário (${cfg.horario.texto}). Assim que abrirmos, um atendente te responde com preço e disponibilidade. 🙌`) +
        '\n\nQuer consultar outra peça? Digite *2*. Menu: *0*.'
      );
      out.aviso = `🛒 *NOVO PEDIDO/CONSULTA – robô*\nCliente: ${contato || chatId}\n` + resumoPedido(p);
      e.pedido = {}; e.etapa = 'menu';
      return out;
    }

    // ----------------- CONSERTO / OS -----------------
    case 'os_numero': {
      const num = (textoOriginal.match(/\d+/) || [])[0];
      if (!num) { out.respostas.push('Digite o *número da OS* (está na sua via de entrega do aparelho).'); return out; }
      e.os.numero = num;
      e.etapa = 'os_tel';
      out.respostas.push('📞 Agora os *4 últimos números* do telefone que você deixou na loja.');
      return out;
    }

    case 'os_tel': {
      const dig = n.replace(/\D/g, '');
      if (dig.length < 4) { out.respostas.push('Preciso dos *4 últimos números* do telefone (ex.: 7112).'); return out; }
      e.os.tel = dig.slice(-4);
      out.respostas.push(
        `🔧 Certo! OS *${e.os.numero}* (final do telefone *${e.os.tel}*).\n\n` +
        `Você também pode ver a situação na hora pelo site, em "Acompanhe o seu conserto": ${L.acompanharConserto}\n\n` +
        'Já avisei a equipe técnica — se precisar de mais detalhes, um atendente te responde por aqui. Menu: *0*.'
      );
      out.aviso = `🔧 *CONSULTA DE CONSERTO – robô*\nCliente: ${contato || chatId}\nOS: ${e.os.numero} | Final tel.: ${e.os.tel}`;
      e.os = {}; e.etapa = 'menu';
      return out;
    }

    // ----------------- MENU -----------------
    case 'menu':
    default: {
      if (n === '1') { out.respostas.push(textoCategorias()); return out; }
      if (n === '2') { iniciarPedido(e, null, out); return out; }
      if (n === '3') { iniciarOS(e, out); return out; }
      if (n === '4') { out.respostas.push(textoEndereco()); return out; }
      if (n === '5') { chamarAtendente(e, agora, contato, chatId, textoOriginal, out); return out; }

      if (tentarAtalho(e, n, textoOriginal, agora, contato, out)) return out;

      // Não entendeu: deixa a IA responder (se estiver ligada)
      out.perguntarIA = true;
      return out;
    }
  }
}

function iniciarPedido(e, pecaDetectada, out) {
  e.pedido = {};
  if (pecaDetectada) {
    e.pedido.peca = pecaDetectada;
    e.etapa = 'pedido_modelo';
    out.respostas.push(`🛒 Beleza, vamos consultar *${pecaDetectada}*!\n\n📱 Qual o *modelo do aparelho*? (ex.: Galaxy A15, Moto G54, Redmi Note 13)`);
  } else {
    e.etapa = 'pedido_peca';
    out.respostas.push('🛒 Vamos lá! *Qual peça* você procura? (ex.: tela, bateria, conector de carga, lente de câmera, ferramenta)');
  }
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
      ? '🙋 Certo! Já chamei um atendente, ele te responde aqui em instantes.\n\n_(Se quiser voltar ao atendimento automático, digite *menu*.)_'
      : `🙋 Anotado! Estamos fora do horário (${cfg.horario.texto}), mas um atendente te responde assim que abrirmos.\n\n_(Para voltar ao automático, digite *menu*.)_`
  );
  out.aviso = `🙋 *CLIENTE PEDIU ATENDENTE*\nCliente: ${contato || chatId}\nÚltima msg: "${texto}"`;
}

// Entende frases soltas ("tem tela do A15?", "onde fica?", "meu conserto")
function tentarAtalho(e, n, texto, agora, contato, out) {
  if (/(atendente|humano|pessoa|falar com alguem|vendedor)/.test(n)) {
    chamarAtendente(e, agora, contato, '', texto, out); return true;
  }
  if (/(conserto|minha os|numero da os|\bos \d|ordem de servico|assistencia|meu aparelho|ficou pronto)/.test(n)) {
    iniciarOS(e, out); return true;
  }
  if (/(endereco|onde fica|localizacao|horario|que horas|aberto|abre|fecha|como chego)/.test(n)) {
    out.respostas.push(textoEndereco()); return true;
  }
  const peca = detectarPeca(n);
  if (peca) { iniciarPedido(e, peca, out); return true; }
  if (/(categoria|catalogo|o que voces vendem|produtos|pecas)/.test(n)) {
    out.respostas.push(textoCategorias()); return true;
  }
  if (/^(oi+|ola|opa|bom dia|boa tarde|boa noite|e ai|eai|hey|hello)\b/.test(n)) {
    out.respostas.push(textoMenu(agora, true)); return true;
  }
  return false;
}

module.exports = { processar, pausarPorAtendente, lojaAberta, textoMenu, normalizar };
